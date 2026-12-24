/**
 * Where every unit is, worked out from the records themselves:
 *
 *   at the start + opening + made + bought + found + from other branches
 *     = in warehouses + on the road + delivered + used in production + damaged + missing + sent to other branches
 *
 * Warehouses come from the stock balances, the road and deliveries from shipments and transfers, the rest from the stock ledger. They are kept apart by
 * different parts of Atlas, so when the two sides differ (`unexplained`) a record was changed outside Atlas. That sum always covers everything since the start.
 *
 * Deliveries for somebody else (direct) carry no stock and are left out. A transfer on a vehicle is counted as the transfer.
 *
 * $1 business, $2 warehouses looked at (null = all), $3 product, $4 batch, $5 from, $6 to (moments, or null).
 */
const PRODUCT = (t: string) => `${t}.tenant_id = $1 AND ($3::uuid IS NULL OR ${t}.product_id = $3::uuid)`;
const OURS = (column: string) => `($2::uuid[] IS NULL OR ${column} = ANY($2::uuid[]))`;
const NOT_OURS = (column: string) => `($2::uuid[] IS NOT NULL AND NOT ${column} = ANY($2::uuid[]))`;
const BATCH = (column: string) => `($4::uuid IS NULL OR ${column} = $4::uuid)`;

/** Materials going into something else, or coming back when that record is voided (what was made only ever goes out again then). */
const MATERIAL = `(m.type::text = 'consumption' OR (m.type::text = 'reversal' AND m.source_type = 'production_receipt' AND m.quantity > 0))`;

/** The stages where goods go missing or get damaged, and where they come from. */
export const STAGES = ['opening', 'made', 'bought', 'count', 'recorded', 'correction', 'transfer', 'delivery', 'written_off'] as const;
export type Stage = (typeof STAGES)[number];

export const FLOW = `
  loads AS (
    SELECT s.id AS shipment_id, s.status::text AS status, s.dispatched_at, s.driver_id, s.return_location_id, l.product_id, b.batch_id, b.quantity AS loaded,
           ol.ship_from_location_id AS location_id, why.reason,
           CASE s.status::text WHEN 'delivered' THEN s.delivered_at WHEN 'returned' THEN coalesce(back.at, s.updated_at) END AS ended_at, back.actor_id AS returned_by, back.note AS returned_note,
           -- Short on a line with several batches: the first ones loaded are taken as delivered first, and the record says so.
           CASE WHEN s.status::text = 'delivered' THEN greatest(0, least(b.quantity, coalesce(l.quantity_delivered, 0) - b.before)) ELSE 0 END AS delivered,
           b.batches > 1 AS mixed
      FROM shipments s
      JOIN shipment_lines l ON l.shipment_id = s.id
      JOIN order_lines ol ON ol.id = l.order_line_id
      CROSS JOIN LATERAL (
        SELECT (e.x->>'batchId')::uuid AS batch_id, (e.x->>'quantity')::numeric AS quantity, count(*) OVER () AS batches,
               coalesce(sum((e.x->>'quantity')::numeric) OVER (ORDER BY e.n ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
          FROM jsonb_array_elements(l.batches) WITH ORDINALITY e(x, n)) b
      LEFT JOIN LATERAL (SELECT e.occurred_at AS at, e.actor_id, e.note FROM shipment_events e WHERE e.tenant_id = $1 AND e.shipment_id = s.id AND e.to_status = 'returned' ORDER BY e.occurred_at LIMIT 1) back ON s.status::text = 'returned'
      LEFT JOIN LATERAL (
        SELECT x->>'reason' AS reason FROM custody_records c, jsonb_array_elements(c.lines) x
         WHERE c.tenant_id = $1 AND c.shipment_id = s.id AND c.kind::text = 'delivered' AND x->>'shipmentLineId' = l.id::text ORDER BY c.recorded_at DESC LIMIT 1) why ON s.status::text = 'delivered' AND l.quantity_delivered < l.quantity_loaded
     WHERE ${PRODUCT('l')} AND s.source_type::text = 'order' AND s.dispatched_at IS NOT NULL AND ${BATCH('b.batch_id')} AND (${OURS('ol.ship_from_location_id')} OR s.return_location_id = ANY($2::uuid[]))
  ), moved AS (
    SELECT t.id AS transfer_id, t.source_location_id, t.destination_location_id, t.dispatched_at, t.received_at, l.product_id, l.batch_id, l.quantity_dispatched AS quantity
      FROM transfers t JOIN transfer_lines l ON l.transfer_id = t.id
     WHERE ${PRODUCT('l')} AND t.dispatched_at IS NOT NULL AND l.quantity_dispatched > 0 AND ${BATCH('l.batch_id')} AND (${OURS('t.source_location_id')} OR ${OURS('t.destination_location_id')})
  ), ledger AS (
    SELECT m.* FROM stock_movements m WHERE ${PRODUCT('m')} AND ${OURS('m.location_id')} AND ${BATCH('m.batch_id')}
  ), events AS (
    SELECT m.product_id, m.batch_id, m.location_id, 'in' AS kind, CASE WHEN m.type::text = 'opening' THEN 'opening' WHEN m.source_type = 'production_receipt' THEN 'made' ELSE 'bought' END AS stage,
           m.quantity, m.occurred_at AS at, m.note AS reason, m.source_type AS doc_type, m.source_id AS doc_id, m.created_by AS by_id, NULL::uuid AS driver_id
      FROM ledger m WHERE m.type::text IN ('opening', 'production', 'receipt', 'reversal') AND NOT ${MATERIAL}
    UNION ALL
    SELECT m.product_id, m.batch_id, m.location_id, 'used', 'made', -m.quantity, m.occurred_at, m.note, m.source_type, m.source_id, m.created_by, NULL
      FROM ledger m WHERE ${MATERIAL}
    UNION ALL
    SELECT m.product_id, m.batch_id, m.location_id, k.kind,
           CASE WHEN a.type::text = 'count' OR m.reason_code = 'Stock count' THEN 'count' WHEN m.reason_code = 'Data entry correction' THEN 'correction' ELSE 'recorded' END,
           abs(m.quantity), m.occurred_at, concat_ws(': ', m.reason_code, m.note), m.source_type, m.source_id, m.created_by, NULL
      FROM ledger m LEFT JOIN stock_adjustments a ON a.id = m.source_id
      CROSS JOIN LATERAL (SELECT CASE WHEN m.quantity > 0 THEN 'found' WHEN m.reason_code IN ('Damaged', 'Expired') OR (a.type::text = 'damage' AND m.reason_code IS DISTINCT FROM 'Theft or loss') THEN 'damaged' ELSE 'missing' END AS kind) k
     WHERE m.type::text = 'adjustment'
    UNION ALL
    SELECT m.product_id, m.batch_id, m.location_id, 'missing', 'transfer', -m.quantity, m.occurred_at, m.note, m.source_type, m.source_id, m.created_by, NULL
      FROM ledger m WHERE m.type::text = 'transit_loss'
    UNION ALL
    SELECT product_id, batch_id, source_location_id, 'sent', 'transfer', quantity, dispatched_at, NULL, 'transfer', transfer_id, NULL, NULL
      FROM moved WHERE ${OURS('source_location_id')} AND ${NOT_OURS('destination_location_id')}
    UNION ALL
    SELECT product_id, batch_id, destination_location_id, 'arrived', 'transfer', quantity, received_at, NULL, 'transfer', transfer_id, NULL, NULL
      FROM moved WHERE received_at IS NOT NULL AND ${NOT_OURS('source_location_id')} AND ${OURS('destination_location_id')}
    UNION ALL
    SELECT product_id, batch_id, location_id, 'delivered', 'delivery', delivered, ended_at, NULL, 'shipment', shipment_id, NULL, driver_id
      FROM loads WHERE status = 'delivered' AND delivered > 0 AND ${OURS('location_id')}
    UNION ALL
    SELECT product_id, batch_id, location_id, 'missing', 'delivery', loaded - delivered, ended_at,
           concat_ws('. ', reason, CASE WHEN mixed THEN 'It carried several batches, so which one was short is a guess' END), 'shipment', shipment_id, NULL, driver_id
      FROM loads WHERE status = 'delivered' AND loaded > delivered AND ${OURS('location_id')}
    UNION ALL
    SELECT product_id, batch_id, location_id, 'damaged', 'written_off', loaded, ended_at, returned_note, 'shipment', shipment_id, returned_by, driver_id
      FROM loads WHERE status = 'returned' AND return_location_id IS NULL AND ${OURS('location_id')}
    UNION ALL
    SELECT product_id, batch_id, location_id, 'sent', 'delivery', loaded, ended_at, returned_note, 'shipment', shipment_id, returned_by, driver_id
      FROM loads WHERE status = 'returned' AND ${OURS('location_id')} AND ${NOT_OURS('return_location_id')}
    UNION ALL
    SELECT product_id, batch_id, return_location_id, 'arrived', 'delivery', loaded, ended_at, returned_note, 'shipment', shipment_id, returned_by, driver_id
      FROM loads WHERE status = 'returned' AND ${NOT_OURS('location_id')} AND ${OURS('return_location_id')}
  ), road AS (
    SELECT product_id, batch_id, location_id, loaded AS quantity, dispatched_at AS left_at, ended_at, 'shipment' AS doc_type, shipment_id AS doc_id, driver_id FROM loads WHERE ${OURS('location_id')}
    UNION ALL
    SELECT product_id, batch_id, source_location_id, quantity, dispatched_at, received_at, 'transfer', transfer_id, NULL FROM moved WHERE ${OURS('source_location_id')} AND ${OURS('destination_location_id')}
  ), balance AS (
    SELECT b.product_id, b.batch_id, b.location_id, b.on_hand AS quantity FROM stock_balances b WHERE ${PRODUCT('b')} AND ${OURS('b.location_id')} AND ${BATCH('b.batch_id')}
  )`;

const DURING = `($5::timestamptz IS NULL OR at >= $5::timestamptz) AND ($6::timestamptz IS NULL OR at < $6::timestamptz)`;
/** What was in warehouses at a moment: today's balance less everything that moved since. */
const STOOD = (bucket: string, moment: string) => `
    SELECT product_id, batch_id, '${bucket}', quantity FROM balance
    UNION ALL SELECT product_id, batch_id, '${bucket}', -quantity FROM ledger WHERE occurred_at >= ${moment}`;
const ROLLING = (bucket: string, moment: string) => `
    SELECT product_id, batch_id, '${bucket}', quantity FROM road WHERE left_at < ${moment} AND (ended_at IS NULL OR ended_at >= ${moment})`;

/** One row per product (or per batch) with every part of the sum. */
export const sums = (key: 'product_id' | 'batch_id') => `
  ${FLOW}, parts(product_id, batch_id, bucket, quantity) AS (
    SELECT product_id, batch_id, CASE kind WHEN 'in' THEN stage ELSE kind END, quantity FROM events WHERE ${DURING}
    UNION ALL ${STOOD('warehouses', `coalesce($6::timestamptz, 'infinity')`)}
    UNION ALL ${ROLLING('road', `coalesce($6::timestamptz, 'infinity')`)}
    UNION ALL SELECT * FROM (${STOOD('start', '$5::timestamptz')} UNION ALL ${ROLLING('start', '$5::timestamptz')}) s(product_id, batch_id, bucket, quantity) WHERE $5::timestamptz IS NOT NULL
    -- Since the very start: what came in, less where all of it is now.
    UNION ALL SELECT product_id, batch_id, 'unexplained', CASE WHEN kind IN ('in', 'found', 'arrived') THEN quantity ELSE -quantity END FROM events
    UNION ALL SELECT product_id, batch_id, 'unexplained', -quantity FROM balance
    UNION ALL SELECT product_id, batch_id, 'unexplained', -quantity FROM road WHERE ended_at IS NULL
  ), sums AS (
    SELECT ${key} AS key, ${['start', 'opening', 'made', 'bought', 'found', 'arrived', 'warehouses', 'road', 'delivered', 'used', 'damaged', 'missing', 'sent', 'unexplained'].map((b) => `coalesce(sum(quantity) FILTER (WHERE bucket = '${b}'), 0) AS ${b}`).join(', ')}
      FROM parts WHERE ${key} IS NOT NULL GROUP BY 1
  ), rows AS (
    SELECT *, start + opening + made + bought + found + arrived AS total FROM sums
     WHERE start <> 0 OR opening <> 0 OR made <> 0 OR bought <> 0 OR found <> 0 OR arrived <> 0 OR warehouses <> 0 OR road <> 0 OR delivered <> 0 OR used <> 0 OR damaged <> 0 OR missing <> 0 OR sent <> 0 OR unexplained <> 0
  )`;

export const HAPPENED = `${FLOW}, happened AS (SELECT * FROM events WHERE ${DURING})`;

/** The records behind one part of the sum. */
export const RECORDS = `${HAPPENED}, records AS (
    SELECT product_id, batch_id, location_id, kind, stage, quantity, at, reason, doc_type, doc_id, by_id, driver_id FROM happened
    UNION ALL
    SELECT product_id, batch_id, location_id, 'road', doc_type, quantity, left_at, NULL, doc_type, doc_id, NULL, driver_id FROM road
     WHERE left_at < coalesce($6::timestamptz, 'infinity') AND (ended_at IS NULL OR ended_at >= coalesce($6::timestamptz, 'infinity'))
  )`;
