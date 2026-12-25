/**
 * Charging for deliveries. What one still has to be invoiced for is its price, plus waiting, less what is already on invoices that count:
 * so the same delivery is never charged twice, and waiting added later still is. A price the receiver paid at the door, or that was kept
 * from the money for the goods (modules/cash), is never invoiced.
 */
import { EntityManager } from 'typeorm';
import { minus, plus } from '../billing/days';
import { InvoiceErrors } from './invoices.errors';

type Terms = { charge: number | null; waitingCharge: number | null; feeFrom: string | null };
const atDoor = (s: Pick<Terms, 'feeFrom'>) => s.feeFrom === 'receiver' || s.feeFrom === 'goods';
const billable = (s: Terms) => plus(atDoor(s) ? 0 : (s.charge ?? 0), s.waitingCharge ?? 0);

/** On invoices that count, for shipment `s`. */
const ON_INVOICES = `(SELECT coalesce(sum(x.amount), 0) FROM sales_invoice_lines x JOIN sales_invoices v ON v.id = x.invoice_id AND v.status <> 'void' WHERE x.tenant_id = s.tenant_id AND x.shipment_id = s.id)`;

/** Every delivery with a customer ($1 is the tenant), and what is left to invoice (`left_over`). `day` is when it arrived. */
export const DELIVERIES = `SELECT s.id, s.tenant_id, s.number, s.status::text AS status, s.branch_id, s.order_id, coalesce(o.customer_partner_id, s.customer_partner_id) AS customer_partner_id, s.charge, s.waiting_charge, s.fee_from,
    coalesce(s.destination_address->>'city', s.destination_address->>'line1') AS place, (s.delivered_at AT TIME ZONE t.timezone)::date AS day, s.created_at, ${ON_INVOICES} AS invoiced,
    CASE WHEN s.fee_from IN ('receiver', 'goods') THEN 0 ELSE coalesce(s.charge, 0) END + coalesce(s.waiting_charge, 0) - ${ON_INVOICES} AS left_over
  FROM shipments s JOIN organisation_settings t ON t.tenant_id = s.tenant_id LEFT JOIN orders o ON o.id = s.order_id
 WHERE s.tenant_id = $1 AND s.source_type::text <> 'transfer' AND s.status::text <> 'cancelled'`;

export interface Billable { id: string; number: string; status: string; branchId: string; orderId: string | null; customerPartnerId: string | null; charge: number | null; waitingCharge: number | null; feeFrom: string | null; place: string | null; day: string | null; invoiced: number }
export const BILLABLE = `d.id, d.number, d.status, d.branch_id AS "branchId", d.order_id AS "orderId", d.customer_partner_id AS "customerPartnerId", d.charge::float8 AS charge, d.waiting_charge::float8 AS "waitingCharge", d.fee_from AS "feeFrom", d.place, d.day::text AS day, d.invoiced::float8 AS invoiced`;

/** What the form shows of one. `price` can be changed there until something of it is invoiced. */
export const forForm = (d: Billable) => ({ id: d.id, number: d.number, status: d.status, place: d.place, day: d.day, price: atDoor(d) ? null : d.charge, waiting: d.waitingCharge, left: Math.max(minus(billable(d), d.invoiced), 0), fixed: atDoor(d) || d.invoiced > 0 });

const short = (day: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));

/** The lines one delivery adds, and the price it gets when another was typed. */
export function linesOf(d: Billable, price?: number): { lines: { text: string; unitPrice: number }[]; charge?: number } {
  const name = `Delivery ${d.number}${d.place ? ` to ${d.place}` : ''}${d.day ? `, ${short(d.day)}` : ''}`.slice(0, 200);
  if (d.invoiced > 0) {
    const left = minus(billable(d), d.invoiced);
    if (left <= 0) throw InvoiceErrors.deliveryDone(d.number);
    return { lines: [{ text: `${name}, added later`, unitPrice: left }] };
  }
  const charge = atDoor(d) ? 0 : (price ?? d.charge ?? 0);
  const lines = [...(charge ? [{ text: name, unitPrice: charge }] : []), ...(d.waitingCharge ? [{ text: `Waiting, ${name[0].toLowerCase()}${name.slice(1)}`, unitPrice: d.waitingCharge }] : [])];
  if (!lines.length || (!charge && !atDoor(d))) throw InvoiceErrors.deliveryNoPrice(d.number);
  return { lines, ...(charge !== (d.charge ?? 0) && !atDoor(d) && { charge }) };
}

/** Before a delivery's price or customer changes: an invoice the customer already has must stay true. */
export async function assertInvoiceFits(m: Pick<EntityManager, 'query'>, tenantId: string, s: { id: string; number: string }, next: Terms, otherCustomer = false) {
  const [on] = await m.query(
    `SELECT sum(l.amount)::float8 AS amount, min(i.number) AS number FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.invoice_id AND i.status <> 'void' WHERE l.tenant_id = $1 AND l.shipment_id = $2`, [tenantId, s.id]);
  if (on?.number && (otherCustomer || billable(next) < on.amount)) throw InvoiceErrors.invoicedAlready(s.number, on.number);
}
