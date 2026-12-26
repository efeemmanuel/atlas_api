/**
 * What goes into day_totals. A new feature adds its own source here, and its figures are in every report from then on, its past included.
 *
 * Each `rows` selects tenant_id, day, kind, changed_at (when that record last changed) and what it has of: branch_id, location_id, product_id,
 * partner_id, driver_id, vehicle_id, reason, count, quantity, amount. Rows of one day are added up. When a record changes, the whole day is worked out again, so
 * something voided or cancelled just stops counting: keep its row, with no kind, so the change is noticed. `z` gives the business's timezone.
 */
export interface FactSource { key: string; rows: string }

const DAY = (at: string) => `(${at} AT TIME ZONE z.timezone)::date`;
const ZONE = (table: string) => `JOIN organisation_settings z ON z.tenant_id = ${table}.tenant_id`;

export const DIMENSIONS = { branch_id: 'uuid', location_id: 'uuid', product_id: 'uuid', partner_id: 'uuid', driver_id: 'uuid', vehicle_id: 'uuid', reason: 'varchar' } as const;

export const FACT_SOURCES: FactSource[] = [
  {
    // Orders that count: confirmed or further. One per order; the products are in 'sales'.
    key: 'orders',
    rows: `SELECT o.tenant_id, o.order_date AS day, CASE WHEN o.status = 'cancelled' THEN 'orders.cancelled' ELSE 'orders' END AS kind, o.updated_at AS changed_at,
                  o.branch_id, o.customer_partner_id AS partner_id, 1 AS count, 0 AS quantity, o.total AS amount
             FROM orders o WHERE o.status <> 'draft'`,
  },
  {
    key: 'sales',
    rows: `SELECT o.tenant_id, o.order_date AS day, CASE WHEN o.status <> 'cancelled' THEN 'sales' END AS kind, greatest(o.updated_at, l.updated_at) AS changed_at,
                  o.branch_id, l.ship_from_location_id AS location_id, l.product_id, o.customer_partner_id AS partner_id, 1 AS count, l.quantity, l.line_total AS amount
             FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.status <> 'draft'`,
  },
  {
    // The stock ledger never changes: a correction is a movement of its own.
    key: 'stock',
    rows: `SELECT m.tenant_id, ${DAY('m.occurred_at')} AS day, 'stock.' || m.type::text AS kind, m.created_at AS changed_at,
                  m.branch_id, m.location_id, m.product_id, m.reason_code AS reason, 1 AS count, m.quantity, 0 AS amount
             FROM stock_movements m ${ZONE('m')}`,
  },
  {
    // What came in and what was lost inside the business, sorted the way goods matching does it (matching.sql.ts). A voided record takes its goods off again.
    key: 'flow',
    rows: `SELECT m.tenant_id, ${DAY('m.occurred_at')} AS day, 'flow.' || k.kind AS kind, m.created_at AS changed_at,
                  m.branch_id, m.location_id, m.product_id, CASE WHEN m.type::text = 'transit_loss' THEN 'Lost on a transfer' WHEN m.type::text = 'adjustment' THEN coalesce(m.reason_code, 'No reason written') END AS reason, 1 AS count,
                  CASE WHEN k.kind IN ('missing', 'damaged') THEN -m.quantity ELSE m.quantity END AS quantity, 0 AS amount
             FROM stock_movements m ${ZONE('m')} LEFT JOIN stock_adjustments a ON a.id = m.source_id AND m.type::text = 'adjustment'
             CROSS JOIN LATERAL (SELECT CASE
               WHEN m.type::text = 'production' OR (m.type::text = 'reversal' AND m.source_type = 'production_receipt' AND m.quantity < 0) THEN 'made'
               WHEN m.type::text = 'receipt' OR (m.type::text = 'reversal' AND m.source_type = 'goods_receipt') THEN 'bought'
               WHEN m.type::text = 'transit_loss' THEN 'missing'
               WHEN m.type::text = 'adjustment' AND m.quantity > 0 THEN 'found'
               WHEN m.type::text = 'adjustment' AND (m.reason_code IN ('Damaged', 'Expired') OR (a.type::text = 'damage' AND m.reason_code IS DISTINCT FROM 'Theft or loss')) THEN 'damaged'
               WHEN m.type::text = 'adjustment' THEN 'missing' END AS kind) k`,
  },
  {
    // What reached the customer, what was short at the door, and what was written off after a failed delivery.
    key: 'goods',
    rows: `SELECT s.tenant_id, ${DAY("coalesce(s.delivered_at, (SELECT min(e.occurred_at) FROM shipment_events e WHERE e.tenant_id = s.tenant_id AND e.shipment_id = s.id AND e.to_status = 'returned'), s.updated_at)")} AS day, k.kind, s.updated_at AS changed_at,
                  s.branch_id, ol.ship_from_location_id AS location_id, l.product_id, o.customer_partner_id AS partner_id, s.driver_id, s.vehicle_id, 1 AS count, k.quantity, 0 AS amount
             FROM shipments s ${ZONE('s')} JOIN shipment_lines l ON l.shipment_id = s.id JOIN order_lines ol ON ol.id = l.order_line_id JOIN orders o ON o.id = ol.order_id
             CROSS JOIN LATERAL (VALUES
               ('goods.delivered', CASE WHEN s.status::text = 'delivered' THEN l.quantity_delivered END),
               ('goods.short', CASE WHEN s.status::text = 'delivered' THEN l.quantity_loaded - l.quantity_delivered END),
               ('goods.written_off', CASE WHEN s.status::text = 'returned' AND s.return_location_id IS NULL THEN l.quantity_loaded END)) k(kind, quantity)
            WHERE s.source_type::text = 'order' AND s.status::text IN ('delivered', 'returned') AND k.quantity > 0`,
  },
  {
    key: 'costs',
    rows: `SELECT c.tenant_id, c.cost_date AS day, 'cost' AS kind, c.recorded_at AS changed_at,
                  s.branch_id, s.driver_id, s.vehicle_id, t.name AS reason, CASE WHEN c.reverses_id IS NULL THEN 1 ELSE -1 END AS count, 0 AS quantity, c.amount
             FROM delivery_costs c JOIN shipments s ON s.id = c.shipment_id LEFT JOIN cost_types t ON t.id = c.cost_type_id`,
  },
  {
    // What customers pay for bringing it and for waiting, on the day it left. 'delivery.cost' is what the same deliveries cost, so profit never counts costs of one nobody wrote a price for.
    key: 'charges',
    rows: `SELECT s.tenant_id, ${DAY('s.dispatched_at')} AS day, CASE WHEN s.status::text <> 'cancelled' THEN k.kind END AS kind, greatest(s.updated_at, c.at) AS changed_at,
                  s.branch_id, coalesce(o.customer_partner_id, s.customer_partner_id) AS partner_id, s.driver_id, s.vehicle_id, 1 AS count, 0 AS quantity, k.amount
             FROM shipments s ${ZONE('s')} LEFT JOIN orders o ON o.id = s.order_id
             LEFT JOIN LATERAL (SELECT sum(amount) AS amount, max(recorded_at) AS at FROM delivery_costs WHERE tenant_id = s.tenant_id AND shipment_id = s.id) c ON true
             CROSS JOIN LATERAL (VALUES ('delivery.charge', s.charge), ('delivery.waiting', s.waiting_charge), ('delivery.cost', CASE WHEN s.charge IS NOT NULL THEN coalesce(c.amount, 0) END)) k(kind, amount)
            WHERE s.dispatched_at IS NOT NULL AND k.amount IS NOT NULL`,
  },
  {
    // Fuel by checked receipts, in litres.
    key: 'fuel',
    rows: `SELECT m.tenant_id, m.spent_on AS day, CASE WHEN m.status = 'counted' THEN 'fuel' END AS kind, m.updated_at AS changed_at, s.branch_id, s.driver_id, s.vehicle_id, 1 AS count, m.litres AS quantity, m.amount
             FROM trip_money m JOIN shipments s ON s.id = m.shipment_id WHERE m.kind = 'spent' AND m.litres > 0`,
  },
  {
    // Minutes vehicles stood at customers.
    key: 'waits',
    rows: `SELECT e.tenant_id, ${DAY('e.started_at')} AS day, 'wait' AS kind, e.updated_at AS changed_at, s.branch_id, coalesce(o.customer_partner_id, s.customer_partner_id) AS partner_id, s.driver_id, s.vehicle_id, 1 AS count, extract(epoch FROM e.ended_at - e.started_at) / 60 AS quantity, 0 AS amount
             FROM road_events e ${ZONE('e')} JOIN shipments s ON s.id = e.shipment_id LEFT JOIN orders o ON o.id = s.order_id WHERE e.kind = 'visit' AND e.place_kind = 'customer' AND e.ended_at IS NOT NULL`,
  },
  {
    key: 'service',
    rows: `SELECT r.tenant_id, r.serviced_at AS day, 'vehicle_service' AS kind, r.updated_at AS changed_at,
                  v.branch_id, r.vehicle_id, 1 AS count, 0 AS quantity, coalesce(r.cost, 0) AS amount
             FROM vehicle_service_records r JOIN vehicles v ON v.id = r.vehicle_id`,
  },
  {
    // Sold below the price, with what was given away.
    key: 'discounts',
    rows: `SELECT o.tenant_id, o.order_date AS day, CASE WHEN o.status <> 'cancelled' THEN 'discount' END AS kind, greatest(o.updated_at, l.updated_at) AS changed_at,
                  o.branch_id, l.product_id, o.customer_partner_id AS partner_id, 1 AS count, l.quantity, (l.list_price - l.unit_price) * l.quantity AS amount
             FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.status <> 'draft' AND l.unit_price < l.list_price`,
  },
  {
    // Materials that went into production: what was used, and (as its own kind) how far that was from the recipe. Above zero is too much.
    key: 'materials',
    rows: `SELECT r.tenant_id, r.produced_at AS day, CASE WHEN r.status::text = 'posted' THEN k.kind END AS kind, r.updated_at AS changed_at, r.branch_id, coalesce(r.materials_location_id, r.location_id) AS location_id, (x->>'productId')::uuid AS product_id, 1 AS count, k.quantity, 0 AS amount
             FROM production_receipts r CROSS JOIN LATERAL jsonb_array_elements(r.materials) x
             CROSS JOIN LATERAL (VALUES ('material.used', (x->>'used')::numeric), ('material.difference', (x->>'used')::numeric - (x->>'expected')::numeric)) k(kind, quantity)
            WHERE k.kind = 'material.used' OR k.quantity <> 0`,
  },
  {
    // What was charged, by product; a line without a product is a service. 'invoiced.cost' is what those goods had cost, where that is known, and 'invoiced.known' what the same goods were charged at: profit is the difference.
    key: 'invoices',
    rows: `SELECT i.tenant_id, i.issued_on AS day, CASE WHEN i.status <> 'void' THEN k.kind END AS kind, i.updated_at AS changed_at,
                  i.branch_id, l.product_id, i.customer_partner_id AS partner_id, 1 AS count, l.quantity, k.amount
             FROM sales_invoices i JOIN sales_invoice_lines l ON l.invoice_id = i.id
             CROSS JOIN LATERAL (VALUES ('invoiced', l.amount), ('invoiced.known', CASE WHEN l.unit_cost IS NOT NULL THEN l.amount END), ('invoiced.cost', round(l.unit_cost * l.quantity, 2))) k(kind, amount)
            WHERE k.amount IS NOT NULL`,
  },
  {
    key: 'payments',
    rows: `SELECT p.tenant_id, p.paid_on AS day, CASE WHEN p.reversed_at IS NULL THEN 'paid' END AS kind, p.updated_at AS changed_at,
                  p.branch_id, p.customer_partner_id AS partner_id, p.method AS reason, 1 AS count, 0 AS quantity, p.amount
             FROM sales_payments p`,
  },
  {
    // Vehicles given out: what each payment day asked for (of a day that was let off only what had been paid)...
    key: 'hires',
    rows: `SELECT c.tenant_id, c.due_on AS day, CASE WHEN c.status <> 'let_off' OR c.paid > 0 THEN 'hire.charged' END AS kind, greatest(c.updated_at, h.updated_at) AS changed_at,
                  h.branch_id, h.customer_partner_id AS partner_id, h.driver_id, h.vehicle_id, 1 AS count, 0 AS quantity, CASE WHEN c.status = 'let_off' THEN c.paid ELSE c.amount END AS amount
             FROM hire_charges c JOIN vehicle_hires h ON h.id = c.hire_id`,
  },
  {
    // ... and what came in for them.
    key: 'hire_payments',
    rows: `SELECT p.tenant_id, p.paid_on AS day, CASE WHEN p.reversed_at IS NULL THEN 'hire.paid' END AS kind, p.updated_at AS changed_at,
                  h.branch_id, h.customer_partner_id AS partner_id, h.driver_id, h.vehicle_id, p.method AS reason, 1 AS count, 0 AS quantity, p.amount
             FROM hire_payments p JOIN vehicle_hires h ON h.id = p.hire_id`,
  },
  {
    // Tickets, on the day they were paid...
    key: 'tickets',
    rows: `SELECT k.tenant_id, ${DAY('k.paid_at')} AS day, 'ticket.paid' AS kind, greatest(k.updated_at, t.updated_at) AS changed_at, t.branch_id, k.paid_by AS reason, 1 AS count, 0 AS quantity, k.fare AS amount
             FROM bus_tickets k JOIN bus_trips t ON t.id = k.trip_id ${ZONE('k')} WHERE k.paid_at IS NOT NULL`,
  },
  {
    // ... and on the day the money went back.
    key: 'ticket_refunds',
    rows: `SELECT k.tenant_id, ${DAY('k.refunded_at')} AS day, 'ticket.refunded' AS kind, greatest(k.updated_at, t.updated_at) AS changed_at, t.branch_id, k.paid_by AS reason, 1 AS count, 0 AS quantity, k.fare AS amount
             FROM bus_tickets k JOIN bus_trips t ON t.id = k.trip_id ${ZONE('k')} WHERE k.refunded_at IS NOT NULL`,
  },
  {
    // Buses that left: who was on them, and the seats nobody sat on.
    key: 'bus_trips',
    rows: `SELECT t.tenant_id, ${DAY('t.departed_at')} AS day, 'bus.trip' AS kind, t.updated_at AS changed_at, t.branch_id, t.driver_id, t.vehicle_id, n.on_it AS count, t.seats - n.on_it AS quantity, 0 AS amount
             FROM bus_trips t CROSS JOIN LATERAL (SELECT count(*)::int AS on_it FROM bus_tickets k WHERE k.trip_id = t.id AND k.status = 'boarded') n ${ZONE('t')} WHERE t.departed_at IS NOT NULL`,
  },
  {
    // Cash on delivery, on the day of the delivery. Only once it is in the office: whoever still has to count it must not find the amount here.
    key: 'cash',
    rows: `SELECT c.tenant_id, ${DAY('c.created_at')} AS day, CASE WHEN c.status = 'office' THEN k.kind END AS kind, c.updated_at AS changed_at,
                  c.branch_id, c.customer_partner_id AS partner_id, c.driver_id, c.method AS reason, 1 AS count, 0 AS quantity, k.amount
             FROM cash_collections c ${ZONE('c')} CROSS JOIN LATERAL (VALUES ('cash.collected', c.collected), ('cash.for_client', c.for_client)) k(kind, amount)
            WHERE k.amount > 0`,
  },
  {
    // What was missing when cash was counted, and nobody brought yet.
    key: 'cash_short',
    rows: `SELECT h.tenant_id, ${DAY('h.confirmed_at')} AS day, CASE WHEN h.status = 'confirmed' AND h.short > 0 THEN 'cash.short' END AS kind, h.updated_at AS changed_at,
                  h.branch_id, h.driver_id, 1 AS count, 0 AS quantity, h.short AS amount
             FROM cash_handovers h ${ZONE('h')} WHERE h.confirmed_at IS NOT NULL`,
  },
  {
    // Finished trips; the details of each are in trip_facts.
    key: 'trips',
    rows: `SELECT t.tenant_id, t.day, CASE WHEN t.outcome = 'failed' THEN 'trips.failed' WHEN t.on_time = false THEN 'trips.late' ELSE 'trips' END AS kind, t.worked_out_at AS changed_at,
                  t.branch_id, t.origin_location_id AS location_id, t.partner_id, t.driver_id, t.vehicle_id, 1 AS count, t.units AS quantity, 0 AS amount
             FROM trip_facts t`,
  },
];
