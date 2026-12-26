/**
 * BillingService: what each business owes Atlas, and the money that came in. Payments are recorded by hand.
 *
 * Rules:
 *  - The price is the business's own, or else its plan's, plus its extras and tax, as they are on the day the invoice is made.
 *    Changing a plan never changes an invoice that exists.
 *  - An invoice can be changed or cancelled only while nothing was paid on it. Payments are reversed, never deleted.
 *  - When billing itself locked a business out, it lets it back in once those invoices are paid, cancelled or given more time.
 *    A lock someone on the team put on stays until they take it off.
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { Tenant, TenantStatus } from '../auth/entities/tenant.entity';
import { MessagingService } from '../integrations/senders.service';
import { AccountDto, BillingSettingsDto, CreateInvoiceDto, InvoiceFieldsDto, ListAccountsQuery, ListInvoicesQuery, PaidNoticeDto, RecordPaymentDto } from './billing.dto';
import { BillingAccount, BillingInvoice, BillingPayment, BillingSettings, BillLine, InvoiceStatus } from './billing.entity';
import { BillingErrors } from './billing.errors';
import { addDays, minus, plus, todayIn, totals } from './days';
import { extraName } from '../settings/extras';
import { kindsNow } from '../settings/kinds';
import { invoiceValues, MailKind } from './invoice-email';
import { mail } from '../templates/mail';

/** Invoice numbers run across all of Atlas, not per business. */
const ATLAS = '00000000-0000-0000-0000-000000000000';
const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** What a business has on top of its plan, at its own kept price or the plan's. Nothing is asked for what its plan and packs give by now. */
const BOUGHT = `coalesce((SELECT json_agg(json_build_object('key', x.k, 'amount', x.amount) ORDER BY x.k) FROM (
    SELECT e.k, coalesce((s.limits->'prices'->>e.k)::float, (l.add_ons->>e.k)::float) AS amount
      FROM (SELECT k, split_part(k, ':', 1) AS kind, split_part(k, ':', 2) AS what FROM jsonb_array_elements_text(coalesce(s.limits->'extras', '[]')) k) e
     WHERE l.id IS NOT NULL AND NOT CASE e.kind
       WHEN 'pack' THEN NOT EXISTS (SELECT 1 FROM sector_packs p WHERE p.id = ANY(s.pack_ids) AND p.key = e.what)
       WHEN 'kind' THEN NOT coalesce(e.what = ANY(s.models), false)
       WHEN 'theme' THEN CASE WHEN s.limits ? 'themes' THEN s.limits->'themes' = 'null' OR s.limits->'themes' ? e.what ELSE l.themes IS NULL OR e.what = ANY(l.themes) END
       WHEN 'scene' THEN CASE WHEN s.limits ? 'scenePacks' THEN s.limits->'scenePacks' = 'null' OR s.limits->'scenePacks' ? e.what ELSE l.scene_packs IS NULL OR e.what = ANY(l.scene_packs) END
       ELSE coalesce(s.features->>e.what, '') = 'true' OR ((l.features IS NULL OR e.what = ANY(l.features)) AND EXISTS (SELECT 1 FROM sector_packs p WHERE p.id = ANY(s.pack_ids) AND e.what = ANY(p.features))) END
  ) x WHERE x.amount > 0), '[]')`;
/** What each business pays. Yearly and monthly prices stay as they are here. */
const TERMS = `
  SELECT t.id AS "tenantId", t.name AS tenant, t.status AS "tenantStatus", t.created_at AS joined, o.logo_url AS "logoUrl",
         l.name AS plan, l.period, coalesce(l.currency, b.currency) AS currency,
         CASE WHEN l.id IS NULL THEN 0 WHEN s.limits ? 'price' THEN (s.limits->>'price')::float ELSE l.price::float END AS price,
         a.next_invoice_on::text AS "nextInvoiceOn", coalesce(a.extras, '[]') AS extras, ${BOUGHT} AS bought, a.email, coalesce(a.never_suspend, false) AS "neverSuspend",
         (SELECT u.email FROM users u WHERE u.tenant_id = t.id AND u.is_owner AND u.status = 'active' ORDER BY u.created_at LIMIT 1) AS "ownerEmail",
         coalesce((SELECT json_agg(x) FROM (SELECT i.currency, sum(i.total - i.paid)::float AS amount, min(i.due_on)::text AS "oldestDue" FROM billing_invoices i WHERE i.tenant_id = t.id AND i.status = 'open' GROUP BY i.currency) x), '[]') AS owing
    FROM tenants t CROSS JOIN billing_settings b
    LEFT JOIN organisation_settings o ON o.tenant_id = t.id
    LEFT JOIN tenant_setups s ON s.tenant_id = t.id
    LEFT JOIN plans l ON l.id = s.plan_id
    LEFT JOIN billing_accounts a ON a.tenant_id = t.id`;

export interface Terms {
  tenantId: string; tenant: string; tenantStatus: string; joined: Date; logoUrl: string | null; plan: string | null; period: 'monthly' | 'yearly' | null; currency: string; price: number;
  nextInvoiceOn: string | null; extras: BillLine[]; bought: { key: string; amount: number; name?: string }[]; email: string | null; neverSuspend: boolean; ownerEmail: string | null; owing: { currency: string; amount: number; oldestDue: string }[];
}

/** The job that sends a billing email again. */
export const MAIL_AGAIN = 'billing.email';

@Injectable()
export class BillingService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly sequences: SequencesService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  // ================================================================ settings

  async settings(m: EntityManager = this.db.manager): Promise<BillingSettings> {
    const found = await m.findOneBy(BillingSettings, { id: 1 });
    if (found) return found;
    await m.createQueryBuilder().insert().into(BillingSettings).values({ id: 1 }).orIgnore().execute();
    return m.findOneByOrFail(BillingSettings, { id: 1 });
  }

  async saveSettings(user: AuthUser, dto: BillingSettingsDto) {
    try {
      todayIn(dto.timezone);
    } catch {
      throw BillingErrors.invalidTimezone(dto.timezone);
    }
    const before = await this.settings();
    const saved = await this.db.manager.save(BillingSettings, { ...before, ...sent(dto) });
    const changed = Object.keys(dto).filter((k) => dto[k as keyof BillingSettingsDto] !== undefined && dto[k as keyof BillingSettingsDto] !== before[k as keyof BillingSettings]);
    await this.audit.record({ actorUserId: user.userId, action: 'billing.settings_changed', entityType: 'platform', details: { changed, bankBefore: before.accountNumber, bankAfter: saved.accountNumber } });
    return saved;
  }

  async today(m?: EntityManager) {
    return todayIn((await this.settings(m)).timezone);
  }

  // ================================================================ invoices

  async list(q: ListInvoicesQuery) {
    const params: unknown[] = [await this.today()];
    const where = ['$1::date IS NOT NULL'];
    if (q.tenantId) where.push(`i.tenant_id = $${params.push(q.tenantId)}`);
    if (q.q) where.push(`(i.number ILIKE $${params.push(like(q.q))} OR t.name ILIKE $${params.length} OR i.bill_to ILIKE $${params.length})`);
    const state = { open: `i.status = 'open'`, overdue: OVERDUE, notice: `i.status = 'open' AND i.notice IS NOT NULL`, paid: `i.status = 'paid'`, void: `i.status = 'void'` };
    if (q.status) where.push(state[q.status]);
    const from = `FROM billing_invoices i JOIN tenants t ON t.id = i.tenant_id WHERE ${where.join(' AND ')}`;
    // What needs someone first: money said to be sent, then the oldest debts, then the rest newest first.
    const order = `(i.status = 'open' AND i.notice IS NOT NULL) DESC, (i.status = 'open') DESC, CASE WHEN i.status = 'open' THEN i.due_on END, i.issued_on DESC, i.number DESC`;
    const data = await this.db.query(`SELECT ${ROW}, t.name AS tenant ${from} ORDER BY ${order} LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, params);
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${from}`, params);
    return { data, total, page: q.page, limit: q.limit };
  }

  /** One invoice with everything to print it. For the business itself, pass its id. */
  async get(id: string, tenantId?: string) {
    const [row] = await this.db.query(
      `SELECT ${ROW}, t.name AS tenant, i.lines, i.tax_name AS "taxName", i.tax_rate::float AS "taxRate", i.subtotal::float, i.tax::float, i.note, i.void_reason AS "voidReason", i.emailed_at AS "emailedAt",
              i.created_at AS "createdAt", p.full_name AS "createdBy", (SELECT u.full_name FROM users u WHERE u.id = (i.notice->>'by')::uuid) AS "noticeBy"
         FROM billing_invoices i JOIN tenants t ON t.id = i.tenant_id LEFT JOIN platform_admins p ON p.id = i.created_by WHERE i.id = $2 AND ($3::uuid IS NULL OR i.tenant_id = $3)`,
      [await this.today(), id, tenantId ?? null],
    );
    if (!row) throw BillingErrors.invoiceNotFound();
    const payments = await this.db.query(
      `SELECT y.id, y.amount::float, y.method, y.reference, y.paid_on::text AS "paidOn", y.reversed_at AS "reversedAt"${tenantId ? '' : `, y.note, y.reverse_reason AS "reverseReason", y.created_at AS "createdAt", p.full_name AS "recordedBy", r.full_name AS "reversedBy"`}
         FROM billing_payments y LEFT JOIN platform_admins p ON p.id = y.recorded_by LEFT JOIN platform_admins r ON r.id = y.reversed_by
        WHERE y.invoice_id = $1 ${tenantId ? 'AND y.reversed_at IS NULL' : ''} ORDER BY y.paid_on, y.created_at`,
      [id],
    );
    const { createdBy, ...rest } = row;
    return { ...rest, ...(!tenantId && { createdBy }), payments, seller: seller(await this.settings()) };
  }

  async create(user: AuthUser, dto: CreateInvoiceDto) {
    const id = await this.db.transaction(async (m) => {
      const terms = await this.terms(dto.tenantId, m);
      const s = await this.settings(m);
      const invoice = await this.make(m, s, terms, { lines: dto.lines, dueOn: dto.dueOn, note: dto.note, createdBy: user.userId });
      await this.record(user, invoice, 'billing.invoice_created', { total: invoice.total, currency: invoice.currency }, m);
      return invoice.id;
    });
    const emailed = dto.send ? await this.email(id, 'invoice') : null;
    return { ...(await this.get(id)), emailed };
  }

  /** Writes an invoice. The runner uses it too, with a period and no person. */
  async make(m: EntityManager, s: BillingSettings, terms: Terms, f: { lines: BillLine[]; dueOn: string; note?: string; createdBy?: string; issuedOn?: string; periodFrom?: string; periodTo?: string }) {
    const issuedOn = f.issuedOn ?? todayIn(s.timezone);
    const sums = this.sums(f.lines, s.taxRate, issuedOn, f.dueOn);
    return m.save(BillingInvoice, m.create(BillingInvoice, {
      tenantId: terms.tenantId, number: await this.sequences.next(ATLAS, s.prefix, m), billTo: terms.tenant, currency: terms.currency, lines: f.lines.map(({ text, amount }) => ({ text, amount })),
      taxName: s.taxName, taxRate: s.taxRate, ...sums, issuedOn, dueOn: f.dueOn, periodFrom: f.periodFrom ?? null, periodTo: f.periodTo ?? null, note: f.note ?? '', createdBy: f.createdBy ?? null,
    }));
  }

  /** Its lines, due date and note, while nothing was paid. More time can also be given to one that is part paid. */
  async change(user: AuthUser, id: string, dto: InvoiceFieldsDto) {
    await this.db.transaction(async (m) => {
      const i = await this.open(m, id);
      const lines = dto.lines.map(({ text, amount }) => ({ text, amount }));
      const same = JSON.stringify(lines) === JSON.stringify(i.lines.map(({ text, amount }) => ({ text, amount })));
      if (i.paid && !same) throw BillingErrors.hasPayments(i.number);
      const before = { total: i.total, dueOn: i.dueOn };
      const sums = this.sums(lines, i.taxRate, i.issuedOn, dto.dueOn);
      const moreTime = dto.dueOn > i.dueOn && dto.dueOn >= (await this.today(m));
      await m.update(BillingInvoice, id, { lines, ...sums, dueOn: dto.dueOn, note: dto.note ?? '', ...(moreTime && { actedOn: false }) });
      await this.record(user, i, 'billing.invoice_changed', { before, after: { total: sums.total, dueOn: dto.dueOn } }, m);
      await this.letBackIn(m, i.tenantId, user.userId);
    });
    return this.get(id);
  }

  async void(user: AuthUser, id: string, reason: string) {
    await this.db.transaction(async (m) => {
      const i = await this.open(m, id);
      if (i.paid) throw BillingErrors.hasPayments(i.number);
      await m.update(BillingInvoice, id, { status: InvoiceStatus.VOID, voidReason: reason, notice: null });
      await this.record(user, i, 'billing.invoice_cancelled', { reason }, m);
      await this.letBackIn(m, i.tenantId, user.userId);
    });
    return this.get(id);
  }

  /** Emails it because someone asked; says so if it could not go. */
  async sendNow(user: AuthUser, id: string) {
    const i = await this.db.manager.findOneBy(BillingInvoice, { id });
    if (!i) throw BillingErrors.invoiceNotFound();
    if (i.status !== InvoiceStatus.OPEN) throw BillingErrors.notOpen(i.number, i.status);
    const to = await this.email(id, i.dueOn < (await this.today()) ? 'overdue' : 'invoice');
    if (to === null) throw BillingErrors.noEmail();
    if (!to) throw BillingErrors.notSent();
    await this.record(user, i, 'billing.invoice_sent', { to });
    return { message: `Sent to ${to}.` };
  }

  /** The address it went to, false when sending failed, null when there is nobody to send to. A failed email never stops billing. */
  async email(id: string, kind: MailKind): Promise<string | false | null> {
    const i = await this.db.manager.findOneByOrFail(BillingInvoice, { id });
    const terms = await this.terms(i.tenantId);
    const to = terms.email ?? terms.ownerEmail;
    if (!to) return null;
    const url = `${this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001'}/billing/${id}`;
    const { subject, html } = await mail(this.db, i.tenantId, `atlas.${kind}`, invoiceValues(i, await this.settings(), url));
    const result = await this.messaging.email(i.tenantId, to, subject, html).catch(() => ({ sent: false }));
    if (!result.sent) return false;
    await this.db.manager.update(BillingInvoice, id, { emailedAt: new Date() });
    return to;
  }

  /** Tried again after a failure (MAIL_AGAIN), unless it was paid or sent in the meantime. */
  async emailAgain(id: string, kind: MailKind) {
    const i = await this.db.manager.findOneBy(BillingInvoice, { id });
    if (i?.status !== InvoiceStatus.OPEN || (kind === 'invoice' && i.emailedAt)) return;
    if ((await this.email(id, kind)) === false) throw new Error(`The email for invoice ${i.number} didn't go.`);
  }

  // ================================================================ payments

  async pay(user: AuthUser, id: string, dto: RecordPaymentDto) {
    await this.db.transaction(async (m) => {
      const i = await this.open(m, id);
      await this.checkMoney(m, i, dto);
      const payment = await m.save(BillingPayment, m.create(BillingPayment, { tenantId: i.tenantId, invoiceId: id, amount: dto.amount, method: dto.method, reference: dto.reference ?? '', paidOn: dto.paidOn, note: dto.note ?? '', recordedBy: user.userId }));
      const paid = plus(i.paid, dto.amount);
      await m.update(BillingInvoice, id, { paid, status: paid >= i.total ? InvoiceStatus.PAID : InvoiceStatus.OPEN, notice: null });
      await this.record(user, i, 'billing.payment_recorded', { amount: dto.amount, currency: i.currency, method: dto.method, reference: dto.reference, paymentId: payment.id }, m);
      await this.letBackIn(m, i.tenantId, user.userId);
    });
    return this.get(id);
  }

  async reverse(user: AuthUser, paymentId: string, reason: string) {
    const found = await this.db.manager.findOneBy(BillingPayment, { id: paymentId });
    if (!found) throw BillingErrors.paymentNotFound();
    await this.db.transaction(async (m) => {
      const i = await this.locked(m, found.invoiceId);
      const done = await m.createQueryBuilder().update(BillingPayment).set({ reversedAt: new Date(), reversedBy: user.userId, reverseReason: reason }).where('id = :paymentId AND reversed_at IS NULL', { paymentId }).execute();
      if (!done.affected) throw BillingErrors.alreadyReversed();
      await m.update(BillingInvoice, i.id, { paid: minus(i.paid, found.amount), status: InvoiceStatus.OPEN });
      await this.record(user, i, 'billing.payment_reversed', { amount: found.amount, currency: i.currency, reason, paymentId }, m);
    });
    return this.get(found.invoiceId);
  }

  /** The business saying "we paid". Atlas still has to see the money and record it. */
  async notice(user: AuthUser, id: string, dto: PaidNoticeDto) {
    await this.db.transaction(async (m) => {
      const i = await this.open(m, id, user.tenantId);
      await this.checkMoney(m, i, dto);
      await m.update(BillingInvoice, id, { notice: { by: user.userId, at: new Date().toISOString(), amount: dto.amount, paidOn: dto.paidOn, reference: dto.reference ?? '', note: dto.note ?? '' } });
      await this.record(user, i, 'billing.payment_told', { amount: dto.amount, reference: dto.reference }, m);
    });
    return this.get(id, user.tenantId);
  }

  /** The money they told us about isn't there. */
  async clearNotice(user: AuthUser, id: string) {
    await this.db.transaction(async (m) => {
      const i = await this.open(m, id);
      await m.update(BillingInvoice, id, { notice: null });
      await this.record(user, i, 'billing.payment_not_found', { told: i.notice }, m);
    });
    return this.get(id);
  }

  // ================================================================ accounts

  async accounts(q: ListAccountsQuery) {
    await this.settings(); // TERMS reads the row, so it must exist
    const params: unknown[] = [];
    const where: string[] = [];
    if (q.q) where.push(`tenant ILIKE $${params.push(like(q.q))}`);
    if (q.state) where.push({ billed: `"nextInvoiceOn" IS NOT NULL`, not_billed: NOT_BILLED, owing: `json_array_length(owing) > 0` }[q.state]);
    const from = `FROM (${TERMS}) x ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
    const data = await this.db.query(`SELECT * ${from} ORDER BY lower(tenant), "tenantId" LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, params);
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${from}`, params);
    return { data, total, page: q.page, limit: q.limit };
  }

  /** One business: its terms, what the next invoice will say, and the first date to suggest. */
  async account(tenantId: string) {
    const [t, s] = [await this.terms(tenantId), await this.settings()];
    const today = todayIn(s.timezone);
    const received: { currency: string; amount: number; last: string }[] = await this.db.query(
      `SELECT i.currency, sum(y.amount)::float AS amount, max(y.paid_on)::text AS last FROM billing_payments y JOIN billing_invoices i ON i.id = y.invoice_id WHERE y.tenant_id = $1 AND y.reversed_at IS NULL GROUP BY 1 ORDER BY 2 DESC`,
      [tenantId],
    );
    const afterTrial = addDays(todayIn(s.timezone, new Date(t.joined)), s.trialDays);
    return { ...t, received, next: nextLines(t, s), suggestedOn: afterTrial > today ? afterTrial : today, daysToPay: s.daysToPay };
  }

  async saveAccount(user: AuthUser, tenantId: string, dto: AccountDto) {
    await this.db.transaction(async (m) => {
      const before = await this.terms(tenantId, m);
      const moved = dto.nextInvoiceOn !== before.nextInvoiceOn;
      if (moved && dto.nextInvoiceOn && dto.nextInvoiceOn < (await this.today(m))) throw BillingErrors.past();
      const extras = dto.extras.map(({ text, amount }) => ({ text, amount }));
      await m.upsert(BillingAccount, { tenantId, nextInvoiceOn: dto.nextInvoiceOn, extras, email: dto.email || null, neverSuspend: dto.neverSuspend, ...(moved && dto.nextInvoiceOn && { anchorDay: Number(dto.nextInvoiceOn.slice(8)) }) }, ['tenantId']);
      const pick = ({ nextInvoiceOn, extras: x, email, neverSuspend }: Terms) => ({ nextInvoiceOn, extras: x, email, neverSuspend });
      await this.audit.record({ tenantId, actorUserId: user.userId, action: 'billing.account_changed', entityType: 'tenant', entityId: tenantId, details: { before: pick(before), after: { ...dto, extras } } }, m);
    });
    return this.account(tenantId);
  }

  async terms(tenantId: string, m: EntityManager = this.db.manager): Promise<Terms> {
    await this.settings(m);
    const [row] = await m.query(`${TERMS} WHERE t.id = $1`, [tenantId]);
    if (!row) throw BillingErrors.tenantNotFound();
    if (!row.bought.some((b: { key: string }) => b.key.startsWith('kind:'))) return row;
    const kinds = await kindsNow(m);
    return { ...row, bought: row.bought.map((b: { key: string }) => ({ ...b, name: extraName(b.key, kinds) })) };
  }

  // ================================================================= numbers

  /** Money is kept apart by currency: adding naira to dollars means nothing. */
  async summary() {
    const today = await this.today();
    const [counts] = await this.db.query(
      `SELECT count(*) FILTER (WHERE i.status = 'open')::int AS open, count(*) FILTER (WHERE ${OVERDUE})::int AS overdue, count(*) FILTER (WHERE i.status = 'open' AND i.notice IS NOT NULL)::int AS notice,
              count(*) FILTER (WHERE i.status = 'paid')::int AS paid, count(*) FILTER (WHERE i.status = 'void')::int AS void FROM billing_invoices i WHERE $1::date IS NOT NULL`,
      [today],
    );
    const [{ n: notBilled }] = await this.db.query(`SELECT count(*)::int AS n FROM (${TERMS}) x WHERE ${NOT_BILLED}`);
    const money: { currency: string }[] = await this.db.query(
      `WITH monthly AS (SELECT currency, sum((price + coalesce((SELECT sum((e->>'amount')::float) FROM jsonb_array_elements(extras) e), 0) + coalesce((SELECT sum((e->>'amount')::float) FROM json_array_elements(bought) e), 0)) / CASE WHEN period = 'yearly' THEN 12 ELSE 1 END) AS amount
                          FROM (${TERMS}) x WHERE "nextInvoiceOn" IS NOT NULL AND "tenantStatus" = 'active' GROUP BY currency),
            owed AS (SELECT currency, sum(total - paid) AS amount, sum(total - paid) FILTER (WHERE due_on < $1::date) AS late FROM billing_invoices WHERE status = 'open' GROUP BY currency),
            got AS (SELECT i.currency, sum(y.amount) AS amount FROM billing_payments y JOIN billing_invoices i ON i.id = y.invoice_id WHERE y.reversed_at IS NULL AND y.paid_on >= date_trunc('month', $1::date) GROUP BY i.currency)
       SELECT c.currency, coalesce(m.amount, 0)::float AS monthly, coalesce(o.amount, 0)::float AS owed, coalesce(o.late, 0)::float AS late, coalesce(g.amount, 0)::float AS received
         FROM (SELECT currency FROM monthly UNION SELECT currency FROM owed UNION SELECT currency FROM got UNION SELECT currency FROM billing_settings) c
         LEFT JOIN monthly m USING (currency) LEFT JOIN owed o USING (currency) LEFT JOIN got g USING (currency)
        ORDER BY (c.currency = (SELECT currency FROM billing_settings)) DESC, c.currency`,
      [today],
    );
    const months = await this.db.query(
      `SELECT c.currency, to_char(m, 'YYYY-MM') AS month,
              coalesce((SELECT sum(y.amount) FROM billing_payments y JOIN billing_invoices i ON i.id = y.invoice_id WHERE i.currency = c.currency AND y.reversed_at IS NULL AND y.paid_on >= m AND y.paid_on < m + interval '1 month'), 0)::float AS received
         FROM unnest($2::text[]) c(currency), generate_series(date_trunc('month', $1::date) - interval '5 months', date_trunc('month', $1::date), interval '1 month') m ORDER BY c.currency, m`,
      [today, money.map((x) => x.currency)],
    );
    const told = await this.db.query(
      `SELECT i.id, i.number, t.name AS tenant, i.notice->>'at' AS at, (i.notice->>'amount')::float AS amount, i.currency FROM billing_invoices i JOIN tenants t ON t.id = i.tenant_id
        WHERE i.status = 'open' AND i.notice IS NOT NULL ORDER BY i.notice->>'at' DESC LIMIT 8`,
    );
    return { counts: { ...counts, notBilled }, money, months, told };
  }

  // ============================================================ the business

  /** What a business sees about its own bills. */
  async mine(tenantId: string) {
    const [t, s] = [await this.terms(tenantId), await this.settings()];
    const next = t.nextInvoiceOn && nextLines(t, s).total > 0 ? { on: t.nextInvoiceOn, ...nextLines(t, s) } : null;
    return { plan: t.plan, price: t.price, period: t.period, currency: t.currency, owing: t.owing, next, seller: seller(s), today: todayIn(s.timezone) };
  }

  /** For the bell: unpaid bills that are due within a few days or late, unless they already said they paid. */
  async waiting(tenantId: string) {
    const today = await this.today();
    const rows: { id: string; number: string; currency: string; left: number; dueOn: string; overdue: boolean; createdAt: Date }[] = await this.db.query(
      `SELECT i.id, i.number, i.currency, (i.total - i.paid)::float AS left, i.due_on::text AS "dueOn", ${OVERDUE} AS overdue, i.created_at AS "createdAt"
         FROM billing_invoices i WHERE i.tenant_id = $2 AND i.status = 'open' AND i.notice IS NULL AND i.due_on <= $1::date + 7 ORDER BY i.due_on LIMIT 8`,
      [today, tenantId],
    );
    return rows;
  }

  // ================================================================= helpers

  /** Lets a business back in when it was billing that locked it out and nothing it was locked out for is left. */
  async letBackIn(m: EntityManager, tenantId: string, by: string | null) {
    const account = await m.findOneBy(BillingAccount, { tenantId });
    if (!account?.suspendedAt || (await m.existsBy(BillingInvoice, { tenantId, status: InvoiceStatus.OPEN, actedOn: true }))) return;
    const done = await m.update(Tenant, { id: tenantId, status: TenantStatus.SUSPENDED, suspendedAt: account.suspendedAt }, { status: TenantStatus.ACTIVE, suspendedReason: null, suspendedAt: null });
    await m.update(BillingAccount, tenantId, { suspendedAt: null });
    if (done.affected) await this.audit.record({ tenantId, actorUserId: by, action: 'platform.tenant_reactivated', entityType: 'tenant', entityId: tenantId, details: { why: 'Bills settled' } }, m);
  }

  private sums(lines: BillLine[], taxRate: number, issuedOn: string, dueOn: string) {
    if (dueOn < issuedOn) throw BillingErrors.dueBeforeIssue();
    const sums = totals(lines, taxRate);
    if (sums.total <= 0) throw BillingErrors.nothingToBill();
    return sums;
  }

  private async checkMoney(m: EntityManager, i: BillingInvoice, dto: PaidNoticeDto) {
    if (dto.paidOn > (await this.today(m))) throw BillingErrors.future();
    const left = minus(i.total, i.paid);
    if (dto.amount > left) throw BillingErrors.tooMuch(cash(left, i.currency));
  }

  private async locked(m: EntityManager, id: string, tenantId?: string) {
    const i = await m.findOne(BillingInvoice, { where: { id, ...(tenantId && { tenantId }) }, lock: { mode: 'pessimistic_write' } });
    if (!i) throw BillingErrors.invoiceNotFound();
    return i;
  }

  private async open(m: EntityManager, id: string, tenantId?: string) {
    const i = await this.locked(m, id, tenantId);
    if (i.status !== InvoiceStatus.OPEN) throw BillingErrors.notOpen(i.number, i.status);
    return i;
  }

  private record(user: AuthUser, i: BillingInvoice, action: string, details: Record<string, unknown>, m?: EntityManager) {
    return this.audit.record({ tenantId: i.tenantId, actorUserId: user.userId, action, entityType: 'billing_invoice', entityId: i.id, details: { number: i.number, ...details } }, m);
  }
}

const OVERDUE = `(i.status = 'open' AND i.due_on < $1::date)`;
const NOT_BILLED = `"nextInvoiceOn" IS NULL AND (price > 0 OR json_array_length(bought) > 0) AND "tenantStatus" = 'active'`;
const ROW = `i.id, i.number, i.tenant_id AS "tenantId", i.bill_to AS "billTo", i.status, ${OVERDUE} AS overdue, i.currency, i.total::float, i.paid::float, i.issued_on::text AS "issuedOn", i.due_on::text AS "dueOn",
  i.period_from::text AS "periodFrom", i.period_to::text AS "periodTo", i.notice`;

export const cash = (n: number, currency: string) => new Intl.NumberFormat('en-NG', { style: 'currency', currency, minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }).format(n);
/** What an automatic invoice made now would say. */
export function nextLines(t: Pick<Terms, 'plan' | 'price' | 'bought' | 'extras' | 'currency'>, s: Pick<BillingSettings, 'taxRate' | 'taxName'>) {
  const lines = [...(t.plan && t.price ? [{ text: `${t.plan} plan`, amount: t.price }] : []), ...t.bought.map((b) => ({ text: b.name ?? extraName(b.key), amount: b.amount })), ...t.extras];
  return { lines, ...totals(lines, s.taxRate), taxName: s.taxName, taxRate: s.taxRate, currency: t.currency };
}
const seller = ({ name, address, email, phone, bankName, accountName, accountNumber, instructions }: BillingSettings) => ({ name, address, email, phone, bankName, accountName, accountNumber, instructions });
const sent = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
