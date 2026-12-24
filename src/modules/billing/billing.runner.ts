/**
 * What billing does by itself, checked every hour: makes the invoices that are due, sends them and their reminders,
 * and (only if the settings say so) locks out a business that has not paid. Safe with several servers running: each step takes its own row.
 */
import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { Tenant, TenantStatus } from '../auth/entities/tenant.entity';
import { BillingAccount, BillingInvoice, BillingSettings, InvoiceStatus } from './billing.entity';
import { BillingService, nextLines } from './billing.service';
import { addDays, addMonths, daysBetween, todayIn } from './days';
import { MailKind } from './invoice-email';

const HOUR = 3_600_000;
/** After a long stop, no more than this many missed invoices for one business in one go. */
const CATCH_UP = 12;

@Injectable()
export class BillingRunner implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(BillingRunner.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly billing: BillingService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if (this.config.get('NODE_ENV') === 'test') return;
    this.timer = setInterval(() => void this.run().catch((e) => this.logger.error(`Billing run failed: ${e}`)), HOUR);
    this.timer.unref();
  }
  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  /** today is passed in only by tests. */
  async run(today?: string) {
    const s = await this.billing.settings();
    const now = today ?? todayIn(s.timezone);
    return { made: await this.makeInvoices(s, now), sent: await this.sendMail(s, now), lockedOut: await this.lockOut(s, now) };
  }

  private async makeInvoices(s: BillingSettings, today: string) {
    const due: { id: string }[] = await this.db.query('SELECT tenant_id AS id FROM billing_accounts WHERE next_invoice_on <= $1', [today]);
    let made = 0;
    for (const { id } of due) {
      // One business that fails must not stop the others.
      try {
        made += await this.invoiceOne(s, id, today);
      } catch (e) {
        this.logger.error(`Could not make the invoice for business ${id}: ${e}`);
      }
    }
    return made;
  }

  private invoiceOne(s: BillingSettings, tenantId: string, today: string) {
    return this.db.transaction(async (m) => {
      const account = await m.findOne(BillingAccount, { where: { tenantId }, lock: { mode: 'pessimistic_write' } });
      let on = account?.nextInvoiceOn;
      if (!account || !on || on > today) return 0; // another server did it
      const terms = await this.billing.terms(tenantId, m);
      // Nobody pays for time they are locked out: billing waits, and starts again the day after they are back.
      if (terms.tenantStatus === 'suspended') {
        const next = addDays(today, 1);
        await m.update(BillingAccount, tenantId, { nextInvoiceOn: next, anchorDay: Number(next.slice(8)) });
        return 0;
      }
      const { lines, total } = nextLines(terms, s);
      let made = 0;
      for (let i = 0; on <= today && i < CATCH_UP; i++) {
        const next = addMonths(on, terms.period === 'yearly' ? 12 : 1, account.anchorDay);
        if (total > 0) {
          const invoice = await this.billing.make(m, s, terms, { lines, issuedOn: on, dueOn: addDays(today, s.daysToPay), periodFrom: on, periodTo: addDays(next, -1) });
          await this.audit.record({ tenantId, action: 'billing.invoice_created', entityType: 'billing_invoice', entityId: invoice.id, details: { number: invoice.number, total: invoice.total, currency: invoice.currency } }, m);
          made++;
        }
        on = next;
      }
      await m.update(BillingAccount, tenantId, { nextInvoiceOn: on });
      return made;
    });
  }

  private async sendMail(s: BillingSettings, today: string) {
    const open = await this.db.getRepository(BillingInvoice).find({ where: { status: InvoiceStatus.OPEN }, order: { dueOn: 'ASC' } });
    let sent = 0;
    for (const i of open) {
      const kind = mailFor(i, s, today);
      if (!kind) continue;
      const mine = await this.db.createQueryBuilder().update(BillingInvoice).set({ remindedOn: today }).where('id = :id AND reminded_on IS DISTINCT FROM :today', { id: i.id, today }).execute();
      if (mine.affected && (await this.billing.email(i.id, kind))) sent++;
    }
    return sent;
  }

  private async lockOut(s: BillingSettings, today: string) {
    if (s.suspendAfter === null) return 0;
    const late: { tenantId: string; numbers: string[] }[] = await this.db.query(
      `SELECT i.tenant_id AS "tenantId", array_agg(i.number ORDER BY i.due_on) AS numbers
         FROM billing_invoices i JOIN tenants t ON t.id = i.tenant_id LEFT JOIN billing_accounts a ON a.tenant_id = i.tenant_id
        WHERE i.status = 'open' AND NOT i.acted_on AND i.notice IS NULL AND i.due_on + $2::int < $1::date AND t.status = 'active' AND NOT coalesce(a.never_suspend, false)
        GROUP BY i.tenant_id`,
      [today, s.suspendAfter],
    );
    let n = 0;
    for (const { tenantId, numbers } of late) {
      const done = await this.db.transaction(async (m) => {
        const suspendedAt = new Date();
        const { affected } = await m.update(Tenant, { id: tenantId, status: TenantStatus.ACTIVE }, { status: TenantStatus.SUSPENDED, suspendedReason: `Not paid: ${numbers.join(', ')}`.slice(0, 500), suspendedAt });
        if (!affected) return 0;
        await m.upsert(BillingAccount, { tenantId, suspendedAt }, ['tenantId']);
        await m.createQueryBuilder().update(BillingInvoice).set({ actedOn: true }).where('tenant_id = :tenantId AND number IN (:...numbers)', { tenantId, numbers }).execute();
        await this.audit.record({ tenantId, action: 'platform.tenant_suspended', entityType: 'tenant', entityId: tenantId, details: { reason: `Not paid: ${numbers.join(', ')}` } }, m);
        return 1;
      });
      n += done;
    }
    return n;
  }
}

/** The email an open invoice should get today, if any. One a day at most. */
export function mailFor(i: Pick<BillingInvoice, 'remindedOn' | 'emailedAt' | 'createdBy' | 'dueOn' | 'issuedOn' | 'notice'>, s: Pick<BillingSettings, 'emailInvoices' | 'remindBefore' | 'remindEvery'>, today: string): MailKind | null {
  if (i.remindedOn === today || i.notice) return null;
  const late = daysBetween(i.dueOn, today);
  if (late > 0) return s.remindEvery && (late - 1) % s.remindEvery === 0 ? 'overdue' : null;
  if (!i.emailedAt && !i.createdBy && s.emailInvoices) return 'invoice';
  return s.remindBefore && late === -s.remindBefore && i.issuedOn < today ? 'before' : null;
}
