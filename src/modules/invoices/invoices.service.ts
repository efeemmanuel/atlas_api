/**
 * InvoicesService: what customers owe, and the money that came in.
 *
 *  - An invoice for an order takes its prices from the order, never from whoever makes it, and no unit is ever invoiced twice (the order is locked meanwhile).
 *  - Deliveries are charged at their own price; one invoice can take many of them (`deliveries.ts`). Sending is in `sending.service.ts`.
 *  - Several invoices can be paid at once: the one asked for first, then the oldest. More than is owed is refused.
 *  - Nothing is deleted. A wrong invoice is cancelled, a wrong payment reversed, both with a reason; the owners hear about a reversal.
 *  - Goods delivered but not invoiced yet are money nobody asked for: `toInvoice` finds them.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { ownersOf } from '../access/holders';
import { addDays, minus, plus, todayIn, totals } from '../billing/days';
import { BranchesService } from '../branches/branches.service';
import { NoticesService } from '../notices/notices.service';
import { Order } from '../orders/order.entity';
import { PartnersService } from '../partners/partners.service';
import { InvoiceSettings, SalesInvoice, SalesInvoiceLine, SalesPayment } from './invoice.entity';
import { BILLABLE, Billable, DELIVERIES, forForm, linesOf } from './deliveries';
import { InvoiceErrors } from './invoices.errors';
import { DeliveriesQuery, InvoiceDeliveryDto, InvoiceSettingsDto, ListInvoicesQuery, ListPaymentsQuery, MakeInvoiceDto, RecordPaymentDto, ToInvoiceQuery } from './invoices.dto';

const FREE = ['draft', 'cancelled'];
const round3 = (n: number) => Math.round(n * 1000) / 1000;
/** Per line of an order: how much is on invoices that count. */
const INVOICED = `(SELECT coalesce(sum(x.quantity), 0) FROM sales_invoice_lines x JOIN sales_invoices v ON v.id = x.invoice_id AND v.status <> 'void' WHERE x.order_line_id = l.id)`;
const ROW = `i.id, i.number, i.status, i.branch_id AS "branchId", i.order_id AS "orderId", o.number AS "order", i.customer_partner_id AS "customerPartnerId", i.bill_to->>'name' AS customer, i.issued_on::text AS "issuedOn", i.due_on::text AS "dueOn",
  i.currency, i.subtotal::float8 AS subtotal, i.total::float8 AS total, i.paid::float8 AS paid, (CASE WHEN i.status = 'open' THEN i.total - i.paid ELSE 0 END)::float8 AS "left", (i.status = 'open' AND i.due_on < $2::date) AS overdue`;

@Injectable()
export class InvoicesService {
  constructor(
    private readonly db: DataSource,
    private readonly partners: PartnersService,
    private readonly branches: BranchesService,
    private readonly sequences: SequencesService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================ reading

  private async business(tenantId: string): Promise<{ today: string; currency: string }> {
    const [b] = await this.db.query('SELECT timezone, currency FROM organisation_settings WHERE tenant_id = $1', [tenantId]);
    return { today: todayIn(b.timezone), currency: b.currency };
  }

  /** The conditions every list shares. */
  private where(t: string, params: unknown[], scope: BranchScope, q: { branchId?: string; customerPartnerId?: string; from?: string; to?: string }, day: string) {
    const add = (v: unknown) => `$${params.push(v)}`;
    return [
      ...(scope === 'all' ? [] : [`${t}.branch_id = ANY(${add(scope)}::uuid[])`]),
      ...(q.branchId ? [`${t}.branch_id = ${add(q.branchId)}`] : []),
      ...(q.customerPartnerId ? [`${t}.customer_partner_id = ${add(q.customerPartnerId)}`] : []),
      ...(q.from ? [`${t}.${day} >= ${add(q.from)}`] : []),
      ...(q.to ? [`${t}.${day} <= ${add(q.to)}`] : []),
    ].map((x) => ` AND ${x}`).join('');
  }
  private like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

  async list(tenantId: string, q: ListInvoicesQuery, scope: BranchScope) {
    const params: unknown[] = [tenantId, (await this.business(tenantId)).today];
    const add = (v: unknown) => `$${params.push(v)}`;
    let where = this.where('i', params, scope, q, 'issued_on');
    if (q.status === 'overdue') where += ` AND i.status = 'open' AND i.due_on < $2::date`;
    else if (q.status) where += ` AND i.status = ${add(q.status)}`;
    if (q.orderId) where += ` AND i.order_id = ${add(q.orderId)}`;
    if (q.shipmentId) where += ` AND EXISTS (SELECT 1 FROM sales_invoice_lines x WHERE x.invoice_id = i.id AND x.shipment_id = ${add(q.shipmentId)})`;
    if (q.search) { const s = add(this.like(q.search)); where += ` AND (i.number ILIKE ${s} OR i.bill_to->>'name' ILIKE ${s} OR o.number ILIKE ${s})`; }
    const rows: any[] = await this.db.query(
      `SELECT ${ROW}, count(*) OVER ()::int AS n FROM sales_invoices i LEFT JOIN orders o ON o.id = i.order_id WHERE i.tenant_id = $1 ${where}
        ORDER BY i.issued_on DESC, i.number DESC LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`, params);
    return { data: rows.map(({ n: _n, ...r }) => r), total: rows[0]?.n ?? 0, page: q.page, limit: q.limit };
  }

  /** The figures above the list: owed, late, came in this month, and delivered but never invoiced. */
  async summary(tenantId: string, scope: BranchScope, q: { branchId?: string; customerPartnerId?: string }) {
    const { today, currency } = await this.business(tenantId);
    const params: unknown[] = [tenantId, today];
    const where = this.where('i', params, scope, q, 'issued_on');
    const [a] = await this.db.query(
      `SELECT coalesce(sum(i.total - i.paid) FILTER (WHERE i.status = 'open'), 0)::float8 AS owed, count(*) FILTER (WHERE i.status = 'open')::int AS open,
              coalesce(sum(i.total - i.paid) FILTER (WHERE i.status = 'open' AND i.due_on < $2::date), 0)::float8 AS late, count(*) FILTER (WHERE i.status = 'open' AND i.due_on < $2::date)::int AS "lateCount"
         FROM sales_invoices i WHERE i.tenant_id = $1 ${where}`, params);
    const p2: unknown[] = [tenantId, `${today.slice(0, 7)}-01`];
    const [b] = await this.db.query(`SELECT coalesce(sum(p.amount), 0)::float8 AS received FROM sales_payments p WHERE p.tenant_id = $1 AND p.reversed_at IS NULL AND p.paid_on >= $2::date ${this.where('p', p2, scope, q, 'paid_on')}`, p2);
    const p3: unknown[] = [tenantId];
    const [c] = await this.db.query(`SELECT coalesce(sum(x.amount), 0)::float8 AS "toInvoice", coalesce(sum(x.count), 0)::int AS "toInvoiceCount" FROM (${this.uninvoiced(p3, scope, q)}) x`, p3);
    return { ...a, ...b, ...c, currency };
  }

  private uninvoiced(params: unknown[], scope: BranchScope, q: { branchId?: string; customerPartnerId?: string; from?: string; to?: string }) {
    return `SELECT o.id::text AS id, 'order' AS kind, 1 AS count, o.number, o.branch_id AS "branchId", o.customer_partner_id AS "customerPartnerId", c.name AS customer, o.order_date::text AS "orderDate", o.currency,
                   round(sum(greatest(l.quantity_delivered - ${INVOICED}, 0) * l.unit_price), 2)::float8 AS amount
              FROM orders o JOIN order_lines l ON l.order_id = o.id JOIN partners c ON c.id = o.customer_partner_id
             WHERE o.tenant_id = $1 AND o.status NOT IN ('draft', 'cancelled') AND l.quantity_delivered > 0 ${this.where('o', params, scope, q, 'order_date')}
             GROUP BY o.id, c.name HAVING sum(greatest(l.quantity_delivered - ${INVOICED}, 0) * l.unit_price) > 0
             UNION ALL
            SELECT min(d.id::text), 'deliveries', count(*)::int, CASE WHEN count(*) = 1 THEN min(d.number) END, d.branch_id, d.customer_partner_id, c.name, min(d.day)::text, s.currency, round(sum(d.left_over), 2)::float8
              FROM (${DELIVERIES} AND s.status::text = 'delivered') d JOIN partners c ON c.id = d.customer_partner_id JOIN organisation_settings s ON s.tenant_id = $1
             WHERE d.left_over > 0 ${this.where('d', params, scope, q, 'day')} GROUP BY d.branch_id, d.customer_partner_id, c.name, s.currency`;
  }

  /** Orders with goods the customer has and no invoice for them, and finished deliveries nobody charged for (together per customer). */
  async toInvoice(tenantId: string, q: ToInvoiceQuery, scope: BranchScope) {
    const params: unknown[] = [tenantId];
    const add = (v: unknown) => `$${params.push(v)}`;
    const inner = this.uninvoiced(params, scope, q);
    const search = q.search ? `WHERE x.number ILIKE ${add(this.like(q.search))} OR x.customer ILIKE $${params.length}` : '';
    const rows: any[] = await this.db.query(`SELECT x.*, count(*) OVER ()::int AS n FROM (${inner}) x ${search} ORDER BY x."orderDate", x.number LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`, params);
    return { data: rows.map(({ n: _n, ...r }) => r), total: rows[0]?.n ?? 0, page: q.page, limit: q.limit };
  }

  /** What the form starts with: each line of an order, and how much of it can still be invoiced. */
  async start(tenantId: string, orderId: string, scope: BranchScope) {
    const order = await this.order(this.db.manager, tenantId, orderId, scope);
    const lines = await this.orderLines(this.db.manager, tenantId, orderId);
    const delivered = lines.some((l) => l.delivered > 0);
    return {
      order: { id: order.id, number: order.number, branchId: order.branchId, customerPartnerId: order.customerPartnerId, currency: order.currency, status: order.status },
      lines: lines.map((l) => ({ ...l, left: round3(Math.max(l.quantity - l.invoiced, 0)), suggested: this.suggest(l, delivered) })),
      deliveries: (await this.deliveriesOf(this.db.manager, tenantId, `d.order_id = $2 AND d.left_over > 0`, [orderId])).map(forForm),
      settings: await this.settingsOf(tenantId),
    };
  }

  /** What the form starts with for a customer: every delivery that still has something to invoice. From one delivery: its customer, and itself even without a price. */
  async startDeliveries(tenantId: string, q: DeliveriesQuery, scope: BranchScope) {
    let { customerPartnerId, branchId } = q;
    if (q.shipmentId) {
      const [d] = await this.deliveriesOf(this.db.manager, tenantId, 'd.id = $2', [q.shipmentId]);
      if (!d || (scope !== 'all' && !scope.includes(d.branchId))) throw InvoiceErrors.deliveryNotFound();
      if (!d.customerPartnerId) throw InvoiceErrors.deliveryNoCustomer(d.number);
      ({ customerPartnerId, branchId } = d as { customerPartnerId: string; branchId: string });
    }
    if (!customerPartnerId) throw InvoiceErrors.customerRequired();
    if (branchId && scope !== 'all' && !scope.includes(branchId)) throw InvoiceErrors.branch();
    const [customer, deliveries, settings] = await Promise.all([
      this.partners.get(tenantId, customerPartnerId),
      this.deliveriesOf(this.db.manager, tenantId, `d.customer_partner_id = $2 AND (d.left_over > 0 OR d.id = $3) AND ($4::uuid IS NULL OR d.branch_id = $4) AND ($5::uuid[] IS NULL OR d.branch_id = ANY($5::uuid[]))`,
        [customerPartnerId, q.shipmentId ?? null, branchId ?? null, scope === 'all' ? null : scope]),
      this.settingsOf(tenantId),
    ]);
    return { customer: { id: customer.id, name: customer.name }, branchId: branchId ?? null, settings, deliveries: deliveries.map((d) => ({ ...forForm(d), branchId: d.branchId, picked: q.shipmentId ? d.id === q.shipmentId : d.status === 'delivered' })) };
  }

  /** Oldest first, so nothing old is forgotten when there are more than fit on one invoice. */
  private deliveriesOf(m: EntityManager, tenantId: string, where: string, params: unknown[]): Promise<Billable[]> {
    return m.query(`SELECT ${BILLABLE} FROM (${DELIVERIES}) d WHERE ${where} ORDER BY d.day NULLS LAST, d.created_at LIMIT 200`, [tenantId, ...params]);
  }

  /** The deliveries on a new invoice, held so nobody else charges for them at the same moment. All of one customer and one branch. */
  private async pickDeliveries(m: EntityManager, tenantId: string, wanted: InvoiceDeliveryDto[], scope: BranchScope) {
    const ids = wanted.map((w) => w.shipmentId);
    await m.query('SELECT id FROM shipments WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE', [tenantId, ids]);
    const found = await this.deliveriesOf(m, tenantId, 'd.id = ANY($2::uuid[])', [ids]);
    if (found.length !== ids.length || (scope !== 'all' && found.some((d) => !scope.includes(d.branchId)))) throw InvoiceErrors.deliveryNotFound();
    const orphan = found.find((d) => !d.customerPartnerId);
    if (orphan) throw InvoiceErrors.deliveryNoCustomer(orphan.number);
    if (new Set(found.map((d) => `${d.customerPartnerId}${d.branchId}`)).size > 1) throw InvoiceErrors.deliveriesDiffer();
    return found.map((d) => ({ d, ...linesOf(d, wanted.find((w) => w.shipmentId === d.id)?.price) }));
  }
  private suggest = (l: { quantity: number; delivered: number; invoiced: number }, delivered: boolean) => round3(Math.max((delivered ? l.delivered : l.quantity) - l.invoiced, 0));

  private orderLines(m: EntityManager, tenantId: string, orderId: string): Promise<{ id: string; productId: string; name: string; unitCode: string; quantity: number; delivered: number; invoiced: number; unitPrice: number; unitCost: number | null }[]> {
    return m.query(
      `SELECT l.id, l.product_id AS "productId", p.name, p.unit_code AS "unitCode", l.quantity::float8 AS quantity, l.quantity_delivered::float8 AS delivered, ${INVOICED}::float8 AS invoiced, l.unit_price::float8 AS "unitPrice", p.cost_price::float8 AS "unitCost"
         FROM order_lines l JOIN products p ON p.id = l.product_id WHERE l.tenant_id = $1 AND l.order_id = $2 ORDER BY l.line_number`, [tenantId, orderId]);
  }

  private async order(m: EntityManager, tenantId: string, id: string, scope: BranchScope, lock = false) {
    const o = await m.findOne(Order, { where: { id, tenantId }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!o || (scope !== 'all' && !scope.includes(o.branchId))) throw InvoiceErrors.notFound();
    return o;
  }

  async get(tenantId: string, id: string, scope: BranchScope) {
    const [i] = await this.db.query(
      `SELECT ${ROW}, i.bill_to AS "billTo", i.tax_name AS "taxName", i.tax_rate::float8 AS "taxRate", i.tax::float8 AS tax, i.note, i.sent, i.void_reason AS "voidReason", i.created_at AS "createdAt",
              coalesce(u.full_name, a.full_name) AS by, coalesce(vu.full_name, va.full_name) AS "voidedBy", i.voided_at AS "voidedAt"
         FROM sales_invoices i LEFT JOIN orders o ON o.id = i.order_id LEFT JOIN users u ON u.id = i.created_by LEFT JOIN platform_admins a ON a.id = i.created_by LEFT JOIN users vu ON vu.id = i.voided_by LEFT JOIN platform_admins va ON va.id = i.voided_by
        WHERE i.tenant_id = $1 AND i.id = $3`, [tenantId, (await this.business(tenantId)).today, id]);
    if (!i || (scope !== 'all' && !scope.includes(i.branchId))) throw InvoiceErrors.notFound();
    const lines = await this.db.getRepository(SalesInvoiceLine).find({ where: { tenantId, invoiceId: id }, order: { position: 'ASC' } });
    const payments = await this.db.query(
      `SELECT p.id, p.number, (x->>'amount')::float8 AS amount, p.amount::float8 AS whole, p.method, p.reference, p.paid_on::text AS "paidOn", p.note, p.reversed_at AS "reversedAt", p.reverse_reason AS "reverseReason",
              coalesce(u.full_name, a.full_name) AS "recordedBy", coalesce(ru.full_name, ra.full_name) AS "reversedBy"
         FROM sales_payments p CROSS JOIN LATERAL jsonb_array_elements(p.parts) x LEFT JOIN users u ON u.id = p.recorded_by LEFT JOIN platform_admins a ON a.id = p.recorded_by LEFT JOIN users ru ON ru.id = p.reversed_by LEFT JOIN platform_admins ra ON ra.id = p.reversed_by
        WHERE p.tenant_id = $1 AND p.customer_partner_id = $2 AND x->>'invoiceId' = $3 ORDER BY p.created_at`, [tenantId, i.customerPartnerId, id]);
    return { ...i, lines: lines.map((l) => ({ id: l.id, productId: l.productId, shipmentId: l.shipmentId, text: l.text, quantity: l.quantity, unitPrice: l.unitPrice, amount: l.amount, unitCost: l.unitCost })), payments, seller: await this.seller(tenantId) };
  }

  private async seller(tenantId: string) {
    const s = await this.settingsOf(tenantId);
    const [t] = await this.db.query('SELECT coalesce(legal_name, trading_name) AS name, logo_url AS "logoUrl", contact_email AS email, contact_phone AS phone, address FROM organisation_settings WHERE tenant_id = $1', [tenantId]);
    return { name: t.name, logoUrl: t.logoUrl, email: t.email ?? '', phone: t.phone ?? '', address: [t.address?.line1, t.address?.city, t.address?.state].filter(Boolean).join(', '), bankName: s.bankName, accountName: s.accountName, accountNumber: s.accountNumber, instructions: s.instructions };
  }

  // ================================================================ invoices

  async make(user: AuthUser, dto: MakeInvoiceDto, scope: BranchScope) {
    const { today, currency } = await this.business(user.tenantId);
    const rules = await this.settingsOf(user.tenantId);
    const issuedOn = dto.issuedOn ?? today, dueOn = dto.dueOn ?? addDays(issuedOn, rules.daysToPay);
    if (issuedOn > today) throw InvoiceErrors.inFuture();
    if (dueOn < issuedOn) throw InvoiceErrors.dueBeforeIssue();
    const services = !dto.orderId && !dto.deliveries?.length;
    if (services) dto.branchId ??= await this.onlyBranch(user.tenantId, scope);
    if (services && (!dto.customerPartnerId || !dto.branchId)) throw InvoiceErrors.customerRequired();

    const invoice = await this.db.transaction(async (m) => {
      const order = dto.orderId ? await this.order(m, user.tenantId, dto.orderId, scope, true) : null;
      if (order && FREE.includes(order.status)) throw InvoiceErrors.orderNotReady(order.number);
      const deliveries = dto.deliveries?.length ? await this.pickDeliveries(m, user.tenantId, dto.deliveries, scope) : [];
      const first = deliveries[0]?.d;
      if (first && (order ? first.customerPartnerId !== order.customerPartnerId || first.branchId !== order.branchId : (dto.customerPartnerId ?? first.customerPartnerId) !== first.customerPartnerId)) throw InvoiceErrors.deliveriesDiffer();
      const branchId = order?.branchId ?? first?.branchId ?? dto.branchId!;
      if (services) {
        if (scope !== 'all' && !scope.includes(branchId)) throw InvoiceErrors.branch();
        await this.branches.assertActiveBranch(user.tenantId, branchId);
      }
      const customer = order || first ? await this.partners.get(user.tenantId, (order ?? first).customerPartnerId!) : await this.partners.assertActiveCustomer(user.tenantId, dto.customerPartnerId!);
      const lines = [...(order ? await this.fromOrder(m, user.tenantId, order, dto) : []),
        ...deliveries.flatMap(({ d, lines: own }) => own.map((l) => ({ orderLineId: null, shipmentId: d.id, productId: null, quantity: 1, unitCost: null, ...l }))),
        ...(dto.extras ?? []).map((x) => ({ orderLineId: null, productId: null, text: x.text, quantity: x.quantity ?? 1, unitPrice: x.unitPrice, unitCost: null }))]
        .map((l) => ({ ...l, amount: Math.round(l.quantity * Math.round(l.unitPrice * 100)) / 100 }));
      if (!lines.length) throw InvoiceErrors.empty();
      for (const { d, charge } of deliveries.filter((x) => x.charge !== undefined)) {
        await m.query('UPDATE shipments SET charge = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [user.tenantId, d.id, charge]);
        await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'trip.priced', entityType: 'shipment', entityId: d.id, details: { charge, before: { charge: d.charge } } }, m);
      }
      const address = order?.deliveryAddress;
      const saved = await m.save(m.create(SalesInvoice, {
        tenantId: user.tenantId, number: await this.sequences.next(user.tenantId, 'INV', m), branchId, orderId: order?.id ?? null, customerPartnerId: customer.id,
        billTo: { name: customer.name, address: [address?.line1, address?.city, address?.state].filter(Boolean).join(', '), taxId: customer.taxId ?? null },
        issuedOn, dueOn, currency: order?.currency ?? currency, taxName: rules.taxName, taxRate: rules.taxRate, ...totals(lines.map((l) => ({ text: l.text, amount: l.amount })), rules.taxRate), paid: 0, status: 'open', note: dto.note || null, createdBy: user.userId,
      }));
      await m.save(lines.map((l, n) => m.create(SalesInvoiceLine, { ...l, tenantId: user.tenantId, invoiceId: saved.id, position: n + 1 })));
      return saved;
    });
    await this.record(user, 'invoice.made', invoice.id, { name: invoice.number, total: invoice.total, customer: invoice.billTo.name });
    return this.get(user.tenantId, invoice.id, scope);
  }

  /** Somebody with one branch needn't say which. */
  private async onlyBranch(tenantId: string, scope: BranchScope): Promise<string | undefined> {
    const mine: { id: string }[] = await this.db.query(`SELECT id FROM branches WHERE tenant_id = $1 AND status = 'active' AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))`, [tenantId, scope === 'all' ? null : scope]);
    return mine.length === 1 ? mine[0].id : undefined;
  }

  /** Prices and costs come from the records, quantities at most what is left. */
  private async fromOrder(m: EntityManager, tenantId: string, order: Order, dto: MakeInvoiceDto) {
    const lines = await this.orderLines(m, tenantId, order.id);
    const delivered = lines.some((l) => l.delivered > 0);
    if (dto.lines?.some((x) => !lines.find((l) => l.id === x.orderLineId))) throw InvoiceErrors.lineNotOnOrder();
    const wanted = lines.map((l) => ({ l, quantity: dto.lines ? (dto.lines.find((x) => x.orderLineId === l.id)?.quantity ?? 0) : this.suggest(l, delivered) })).filter((x) => x.quantity > 0);
    if (!wanted.length && !dto.extras?.length && !dto.deliveries?.length) throw InvoiceErrors.nothingLeft(order.number);
    return wanted.map(({ l, quantity }) => {
      const left = round3(l.quantity - l.invoiced);
      if (quantity > left) throw InvoiceErrors.tooMany(l.name, Math.max(left, 0));
      return { orderLineId: l.id, productId: l.productId, text: l.name, quantity, unitPrice: l.unitPrice, unitCost: l.unitCost };
    });
  }

  async void(user: AuthUser, id: string, reason: string, scope: BranchScope) {
    const i = await this.db.transaction(async (m) => {
      const x = await this.locked(m, user.tenantId, id, scope);
      if (x.status === 'void') throw InvoiceErrors.alreadyVoid(x.number);
      if (x.paid > 0) throw InvoiceErrors.hasPayments(x.number);
      return m.save(Object.assign(x, { status: 'void', voidedBy: user.userId, voidedAt: new Date(), voidReason: reason }));
    });
    await this.record(user, 'invoice.voided', id, { name: i.number, reason, total: i.total });
    return this.get(user.tenantId, id, scope);
  }

  private async locked(m: EntityManager, tenantId: string, id: string, scope: BranchScope) {
    const i = await m.findOne(SalesInvoice, { where: { id, tenantId }, lock: { mode: 'pessimistic_write' } });
    if (!i || (scope !== 'all' && !scope.includes(i.branchId))) throw InvoiceErrors.notFound();
    return i;
  }

  // ================================================================ payments

  async payments(tenantId: string, q: ListPaymentsQuery, scope: BranchScope) {
    const params: unknown[] = [tenantId];
    const add = (v: unknown) => `$${params.push(v)}`;
    let where = this.where('p', params, scope, q, 'paid_on');
    if (q.method) where += ` AND p.method = ${add(q.method)}`;
    if (q.search) { const s = add(this.like(q.search)); where += ` AND (p.number ILIKE ${s} OR p.reference ILIKE ${s} OR c.name ILIKE ${s})`; }
    const rows: any[] = await this.db.query(
      `SELECT p.id, p.number, p.branch_id AS "branchId", p.customer_partner_id AS "customerPartnerId", c.name AS customer, p.amount::float8 AS amount, p.currency, p.method, p.reference, p.paid_on::text AS "paidOn", p.note, p.reversed_at AS "reversedAt", p.reverse_reason AS "reverseReason",
              coalesce(u.full_name, a.full_name) AS "recordedBy", (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'number', i.number, 'amount', x->'amount') ORDER BY i.number) FROM jsonb_array_elements(p.parts) x JOIN sales_invoices i ON i.id = (x->>'invoiceId')::uuid) AS invoices, count(*) OVER ()::int AS n
         FROM sales_payments p JOIN partners c ON c.id = p.customer_partner_id LEFT JOIN users u ON u.id = p.recorded_by LEFT JOIN platform_admins a ON a.id = p.recorded_by
        WHERE p.tenant_id = $1 ${where} ORDER BY p.paid_on DESC, p.number DESC LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`, params);
    return { data: rows.map(({ n: _n, ...r }) => r), total: rows[0]?.n ?? 0, page: q.page, limit: q.limit };
  }

  async pay(user: AuthUser, dto: RecordPaymentDto, scope: BranchScope) {
    const { today, currency } = await this.business(user.tenantId);
    if (dto.paidOn > today) throw InvoiceErrors.inFuture();
    const payment = await this.db.transaction(async (m) => {
      // Always in the same order, so two payments at once wait for each other instead of paying the same invoice twice.
      const all = await m.find(SalesInvoice, { where: { tenantId: user.tenantId, customerPartnerId: dto.customerPartnerId, status: 'open', ...(scope !== 'all' && { branchId: In(scope) }) }, order: { dueOn: 'ASC', number: 'ASC' }, lock: { mode: 'pessimistic_write' } });
      const first = all.find((i) => i.id === dto.invoiceId);
      if (dto.invoiceId && !first) throw all.length ? InvoiceErrors.notFound() : InvoiceErrors.nothingOwed();
      const kind = first?.currency ?? all[0]?.currency ?? currency;
      const open = [...(first ? [first] : []), ...all.filter((i) => i !== first)].filter((i) => i.currency === kind);
      if (!open.length) throw InvoiceErrors.nothingOwed();
      const owed = open.reduce((s, i) => plus(s, minus(i.total, i.paid)), 0);
      if (dto.amount > owed) throw InvoiceErrors.tooMuchMoney(new Intl.NumberFormat('en-NG', { style: 'currency', currency: kind }).format(owed));
      if (dto.reference && !dto.confirmDuplicate) {
        const [same] = await m.query('SELECT number FROM sales_payments WHERE tenant_id = $1 AND lower(reference) = lower($2) AND reversed_at IS NULL LIMIT 1', [user.tenantId, dto.reference]);
        if (same) throw InvoiceErrors.sameReference(same.number);
      }
      let left = dto.amount;
      const parts: SalesPayment['parts'] = [];
      for (const i of open) {
        if (left <= 0) break;
        const amount = Math.min(left, minus(i.total, i.paid));
        parts.push({ invoiceId: i.id, amount });
        left = minus(left, amount);
        i.paid = plus(i.paid, amount);
        if (i.paid >= i.total) i.status = 'paid';
        await m.save(i);
      }
      return m.save(m.create(SalesPayment, {
        tenantId: user.tenantId, number: await this.sequences.next(user.tenantId, 'PAY', m), customerPartnerId: dto.customerPartnerId, branchId: open[0].branchId, amount: dto.amount, currency: kind, method: dto.method,
        reference: dto.reference || null, paidOn: dto.paidOn, note: dto.note || null, parts, recordedBy: user.userId,
      }));
    });
    await this.record(user, 'payment.recorded', payment.id, { name: payment.number, amount: payment.amount, method: payment.method, reference: payment.reference });
    return { id: payment.id, number: payment.number, amount: payment.amount, currency: payment.currency, parts: payment.parts };
  }

  async reverse(user: AuthUser, id: string, reason: string, scope: BranchScope) {
    const p = await this.db.transaction(async (m) => {
      const x = await m.findOne(SalesPayment, { where: { id, tenantId: user.tenantId } });
      if (!x || (scope !== 'all' && !scope.includes(x.branchId))) throw InvoiceErrors.paymentNotFound();
      const invoices = await m.find(SalesInvoice, { where: { tenantId: user.tenantId, id: In(x.parts.map((q) => q.invoiceId)) }, order: { dueOn: 'ASC', number: 'ASC' }, lock: { mode: 'pessimistic_write' } });
      const now = await m.findOneOrFail(SalesPayment, { where: { id }, lock: { mode: 'pessimistic_write' } });
      if (now.reversedAt) throw InvoiceErrors.alreadyReversed(x.number);
      for (const i of invoices) {
        i.paid = minus(i.paid, x.parts.find((q) => q.invoiceId === i.id)!.amount);
        i.status = 'open';
        await m.save(i);
      }
      return m.save(Object.assign(now, { reversedAt: new Date(), reversedBy: user.userId, reverseReason: reason }));
    });
    await this.record(user, 'payment.reversed', id, { name: p.number, amount: p.amount, reason });
    const cash = new Intl.NumberFormat('en-NG', { style: 'currency', currency: p.currency }).format(p.amount);
    await this.notices.tell(user.tenantId, (await ownersOf(this.db, user.tenantId)).filter((o) => o !== user.userId), { title: `Payment ${p.number} of ${cash} was taken back`, detail: reason, href: `/invoices/payments?q=${p.number}` });
    return { id: p.id, number: p.number };
  }

  // ================================================================ settings

  async settingsOf(tenantId: string): Promise<InvoiceSettings> {
    const r = this.db.getRepository(InvoiceSettings);
    return (await r.findOneBy({ tenantId })) ?? r.create({ tenantId, taxName: 'VAT', taxRate: 0, daysToPay: 14, bankName: '', accountName: '', accountNumber: '', instructions: '' });
  }

  /** Another bank account is a classic way to steal, so the other owners hear of it. */
  async saveSettings(user: AuthUser, dto: InvoiceSettingsDto) {
    const old = await this.settingsOf(user.tenantId);
    const next = { ...old, ...Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)) } as InvoiceSettings;
    const saved = await this.db.getRepository(InvoiceSettings).save(next);
    await this.record(user, 'invoice.settings_changed', user.tenantId, { fields: Object.keys(dto) });
    if (old.accountNumber !== saved.accountNumber || old.bankName !== saved.bankName || old.accountName !== saved.accountName)
      await this.notices.tell(user.tenantId, (await ownersOf(this.db, user.tenantId)).filter((o) => o !== user.userId), { title: 'The bank account on your invoices was changed', detail: `Now ${[saved.bankName, saved.accountName, saved.accountNumber].filter(Boolean).join(', ') || 'none'}. If you did not expect this, look into it at once.`, href: '/settings?tab=invoices', email: true });
    return saved;
  }

  private record(user: AuthUser, action: string, entityId: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: action.split('.')[0] === 'payment' ? 'sales_payment' : 'sales_invoice', entityId, details });
  }
}
