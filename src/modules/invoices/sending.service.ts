/**
 * InvoiceSendingService: brings an invoice to the customer, reminds them, and sends the receipt.
 *   share   the customer's own page, and the words to send from one's own WhatsApp
 *   send    by email, SMS and WhatsApp; says for each way if it went. Somebody waits for the answer, so nothing goes in the background
 *   page    what that page shows, no sign-in: the invoice as it is today, so a paid one is its own receipt
 */
import { linkHash, newLinkKey } from '../../common/link-key';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, IsNull } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { IntegrationKind } from '../integrations/integration.entity';
import { IntegrationsService } from '../integrations/integrations.service';
import { MessagingService, SendResult } from '../integrations/senders.service';
import { PartnersService } from '../partners/partners.service';
import { mail, text } from '../templates/mail';
import { SalesInvoice, SEND_WAYS, SendWay, SendWhat } from './invoice.entity';
import { InvoiceErrors } from './invoices.errors';
import { InvoicesService } from './invoices.service';
import { salesInvoiceValues, sentence } from './sales-invoice-email';

const KIND: Record<SendWay, IntegrationKind> = { email: IntegrationKind.EMAIL, sms: IntegrationKind.SMS, whatsapp: IntegrationKind.WHATSAPP };
const EMAIL = { invoice: 'invoice', reminder: 'invoice.reminder', receipt: 'invoice.receipt' } as const;
const SMS = { invoice: 'sms.invoice', reminder: 'sms.invoice_reminder', receipt: 'sms.receipt' } as const;

@Injectable()
export class InvoiceSendingService {
  constructor(
    private readonly db: DataSource,
    private readonly invoices: InvoicesService,
    private readonly partners: PartnersService,
    private readonly integrations: IntegrationsService,
    private readonly messaging: MessagingService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
  ) {}

  private async ready(tenantId: string, id: string, what: SendWhat, scope: BranchScope) {
    const i = await this.invoices.get(tenantId, id, scope);
    if (i.status === 'void') throw InvoiceErrors.alreadyVoid(i.number);
    if (what === 'receipt' && !i.paid) throw InvoiceErrors.notPaid(i.number);
    if (what === 'reminder' && i.status === 'paid') throw InvoiceErrors.allPaid(i.number);
    const customer = await this.partners.get(tenantId, i.customerPartnerId);
    return { i, customer, values: salesInvoiceValues({ ...i, link: await this.urlFor(tenantId, id) }) };
  }

  private async urlFor(tenantId: string, id: string) {
    // One page for each invoice, whoever asks first.
    const all = this.db.getRepository(SalesInvoice), key = newLinkKey(), made = { shareToken: key, shareHash: linkHash(key) };
    await all.update({ tenantId, id, shareHash: IsNull() }, made);
    let { shareToken } = await all.findOneByOrFail({ id, tenantId });
    if (!shareToken) { // INTEGRATIONS_KEY was changed since: a new address
      await all.update({ tenantId, id }, made);
      shareToken = key;
    }
    return `${(this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001').replace(/\/$/, '')}/i/${shareToken}`;
  }

  async share(user: AuthUser, id: string, what: SendWhat, scope: BranchScope) {
    const { customer, values } = await this.ready(user.tenantId, id, what, scope);
    const ways = await Promise.all(SEND_WAYS.map(async (by) => {
      const has = by === 'email' ? customer.email : customer.phone;
      return { by, problem: !has ? `This client has no ${by === 'email' ? 'email address' : 'phone number'} yet.` : (await this.integrations.resolve(user.tenantId, KIND[by])) ? null : 'Not connected yet.' };
    }));
    return { url: values.link, text: await text(this.db, user.tenantId, SMS[what], values), phone: customer.phone, ways };
  }

  async send(user: AuthUser, id: string, what: SendWhat, by: SendWay[], scope: BranchScope) {
    const { i, customer, values } = await this.ready(user.tenantId, id, what, scope);
    const one = async (way: SendWay): Promise<SendResult> => {
      const to = way === 'email' ? customer.email : customer.phone;
      if (!to) return { sent: false, error: `This client has no ${way === 'email' ? 'email address' : 'phone number'} yet.` };
      if (way === 'sms') return this.messaging.sms(user.tenantId, to, await text(this.db, user.tenantId, SMS[what], values));
      if (way === 'whatsapp') return this.messaging.whatsapp(user.tenantId, to, [values.customer, values.number, values.business, sentence(what, values), values.link]);
      const { subject, html } = await mail(this.db, user.tenantId, EMAIL[what], values);
      return this.messaging.email(user.tenantId, to, subject, html);
    };
    const results = await Promise.all(by.map(async (way) => {
      const r = await one(way).catch((): SendResult => ({ sent: false, error: "It couldn't be sent. Try again." }));
      return { by: way, sent: r.sent, problem: r.sent ? null : (r.error ?? 'The service refused it.') };
    }));
    const gone = results.filter((r) => r.sent).map((r) => r.by);
    if (gone.length) {
      const at = new Date().toISOString();
      await this.db.query('UPDATE sales_invoices SET sent = sent || $3::jsonb WHERE tenant_id = $1 AND id = $2', [user.tenantId, id, JSON.stringify(gone.map((way) => ({ what, by: way, at })))]);
      await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: `invoice.${what}_sent`, entityType: 'sales_invoice', entityId: id, details: { name: i.number, by: gone } });
    }
    return { results, invoice: await this.invoices.get(user.tenantId, id, scope) };
  }

  /** No names of staff, no costs, nothing about other invoices. */
  async page(token: string) {
    const row = /^[\w-]{32}$/.test(token) ? await this.db.getRepository(SalesInvoice).findOneBy({ shareHash: linkHash(token) }) : null;
    if (!row) throw InvoiceErrors.pageClosed();
    const [b] = await this.db.query(
      `SELECT o.trading_name AS name, o.logo_url AS "logoUrl", o.brand_color AS "brandColor", t.status FROM organisation_settings o JOIN tenants t ON t.id = o.tenant_id WHERE o.tenant_id = $1`, [row.tenantId]);
    if (!b || b.status === 'suspended') throw InvoiceErrors.pageClosed();
    const i = await this.invoices.get(row.tenantId, row.id, 'all');
    return {
      business: { name: b.name, logoUrl: b.logoUrl, brandColor: b.brandColor },
      invoice: {
        number: i.number, status: i.status, overdue: i.overdue, billTo: i.billTo, issuedOn: i.issuedOn, dueOn: i.dueOn, currency: i.currency, taxName: i.taxName, taxRate: i.taxRate, subtotal: i.subtotal, tax: i.tax, total: i.total, paid: i.paid, left: i.left, note: i.note, seller: i.seller,
        lines: i.lines.map((l: { text: string; quantity: number; unitPrice: number; amount: number }) => ({ text: l.text, quantity: l.quantity, unitPrice: l.unitPrice, amount: l.amount })),
      },
      payments: i.payments.filter((p: { reversedAt: Date | null }) => !p.reversedAt).map((p: { amount: number; method: string; paidOn: string }) => ({ amount: p.amount, method: p.method, paidOn: p.paidOn })),
    };
  }
}
