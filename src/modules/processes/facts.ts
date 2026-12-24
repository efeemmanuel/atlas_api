/** What the real records say about a job. Every record is matched with the job's own business. */
import { DataSource, EntityManager } from 'typeorm';
import { Moment } from './process.entity';

/** Shipments count when they are linked, or belong to a linked order or transfer. */
const LINKED = `
  l AS (SELECT k.run_id, CASE k.record_type WHEN 'handover' THEN 'production' ELSE k.record_type END AS record_type, coalesce(h.result_id, k.record_id) AS record_id, k.tenant_id FROM process_run_links k
          LEFT JOIN handovers h ON k.record_type = 'handover' AND h.id = k.record_id AND h.tenant_id = k.tenant_id AND h.stage::text = 'production' AND h.status::text = 'confirmed' WHERE k.run_id = ANY($1)),
  o AS (SELECT l.run_id, r.id, r.confirmed_at, r.status FROM l JOIN orders r ON r.id = l.record_id AND r.tenant_id = l.tenant_id WHERE l.record_type = 'order' AND r.status <> 'cancelled'),
  t AS (SELECT l.run_id, r.id, r.dispatched_at, r.received_at FROM l JOIN transfers r ON r.id = l.record_id AND r.tenant_id = l.tenant_id WHERE l.record_type = 'transfer' AND r.status <> 'cancelled'),
  g AS (SELECT l.run_id, r.id, r.posted_at, r.status FROM l JOIN goods_receipts r ON r.id = l.record_id AND r.tenant_id = l.tenant_id WHERE l.record_type = 'goods_receipt' AND r.status <> 'voided'),
  p AS (SELECT l.run_id, r.id, r.product_id, r.quantity, r.created_at FROM l JOIN production_receipts r ON r.id = l.record_id AND r.tenant_id = l.tenant_id WHERE l.record_type = 'production' AND r.status = 'posted'),
  s AS (SELECT DISTINCT l.run_id, r.id, r.status, r.vehicle_id, r.dispatched_at, r.delivered_at FROM l JOIN shipments r ON r.tenant_id = l.tenant_id AND r.status <> 'cancelled'
          AND ((l.record_type = 'shipment' AND r.id = l.record_id) OR (l.record_type = 'order' AND r.order_id = l.record_id) OR (l.record_type = 'transfer' AND r.transfer_id = l.record_id)))`;

/** Half of what was planned isn't "made" or "received" yet: every planned product has to be there in full. */
const ALL_OF = (sum: string, of: string) => `NOT EXISTS (SELECT 1 FROM process_runs r CROSS JOIN LATERAL jsonb_array_elements(r.goods) w WHERE r.id = ${of}.run_id AND w->>'productId' IS NOT NULL AND coalesce((${sum} = (w->>'productId')::uuid), 0) < (w->>'planned')::numeric)`;

export type Facts = Partial<Record<Moment, Date>>;

/** When each moment happened, per job. Left out: it hasn't. */
export async function factsOf(db: DataSource | EntityManager, runIds: string[]): Promise<Map<string, Facts>> {
  if (!runIds.length) return new Map();
  const rows: { runId: string; moment: Moment; at: Date }[] = await db.query(
    `WITH ${LINKED}
     SELECT run_id AS "runId", moment, at FROM (
       SELECT run_id, 'order_confirmed' AS moment, max(confirmed_at) AS at FROM o GROUP BY run_id HAVING bool_and(confirmed_at IS NOT NULL)
       UNION ALL SELECT run_id, 'transfer_sent', max(dispatched_at) FROM t GROUP BY run_id HAVING bool_and(dispatched_at IS NOT NULL)
       UNION ALL SELECT run_id, 'transfer_received', max(received_at) FROM t GROUP BY run_id HAVING bool_and(received_at IS NOT NULL)
       UNION ALL SELECT run_id, 'goods_received', max(posted_at) FROM g GROUP BY run_id HAVING bool_and(posted_at IS NOT NULL) AND ${ALL_OF('SELECT sum(x.quantity) FROM g y JOIN goods_receipt_lines x ON x.receipt_id = y.id WHERE y.run_id = g.run_id AND y.posted_at IS NOT NULL AND x.product_id', 'g')}
       UNION ALL SELECT run_id, 'goods_made', max(created_at) FROM p GROUP BY run_id HAVING ${ALL_OF('SELECT sum(y.quantity) FROM p y WHERE y.run_id = p.run_id AND y.product_id', 'p')}
       UNION ALL SELECT run_id, 'driver_assigned', now() FROM s GROUP BY run_id HAVING bool_and(status <> 'draft')
       UNION ALL SELECT run_id, 'goods_left', max(dispatched_at) FROM s GROUP BY run_id HAVING bool_and(dispatched_at IS NOT NULL)
       UNION ALL SELECT s.run_id, 'goods_delivered', max(s.delivered_at) FROM s GROUP BY s.run_id
         HAVING bool_and(s.status = 'delivered') AND NOT EXISTS (SELECT 1 FROM o WHERE o.run_id = s.run_id AND o.status <> 'fulfilled')
     ) x`,
    [runIds],
  );
  const facts = new Map<string, Facts>();
  for (const r of rows) facts.set(r.runId, { ...facts.get(r.runId), [r.moment]: new Date(r.at) });
  return facts;
}

/** Goods without a product (direct deliveries) are told apart by their description. */
export interface Actual { productId: string | null; name: string | null; made: number; received: number; left: number; delivered: number }

/** What really moved, per product, and how many different vehicles carried it. */
export async function actualsOf(db: DataSource | EntityManager, runId: string): Promise<{ goods: Actual[]; vehicles: number }> {
  const goods: Actual[] = await db.query(
    `WITH ${LINKED}
     SELECT product_id AS "productId", name, sum(made)::float AS made, sum(received)::float AS received, sum(sent)::float AS "left", sum(delivered)::float AS delivered FROM (
       SELECT product_id, NULL AS name, quantity AS made, 0 AS received, 0 AS sent, 0 AS delivered FROM p
       UNION ALL SELECT x.product_id, NULL, 0, x.quantity, 0, 0 FROM g JOIN goods_receipt_lines x ON x.receipt_id = g.id WHERE g.posted_at IS NOT NULL
       UNION ALL SELECT x.product_id, NULL, 0, coalesce(x.quantity_received, 0), 0, 0 FROM t JOIN transfer_lines x ON x.transfer_id = t.id
       UNION ALL SELECT x.product_id, x.description, 0, 0, coalesce(x.quantity_loaded, 0), coalesce(x.quantity_delivered, 0) FROM s JOIN shipment_lines x ON x.shipment_id = s.id WHERE s.dispatched_at IS NOT NULL
       UNION ALL SELECT x.product_id, NULL, 0, 0, coalesce(x.quantity_dispatched, 0), 0 FROM t JOIN transfer_lines x ON x.transfer_id = t.id WHERE NOT EXISTS (SELECT 1 FROM shipments q WHERE q.transfer_id = t.id AND q.status <> 'cancelled')
     ) z GROUP BY product_id, name`,
    [[runId]],
  );
  const [{ n }] = await db.query(`WITH ${LINKED} SELECT count(DISTINCT vehicle_id)::int AS n FROM s WHERE dispatched_at IS NOT NULL`, [[runId]]);
  return { goods, vehicles: n };
}

export async function shipmentsOf(db: DataSource | EntityManager, runId: string): Promise<{ id: string; number: string; status: string }[]> {
  return db.query(`WITH ${LINKED} SELECT s.id, x.number, s.status FROM s JOIN shipments x ON x.id = s.id ORDER BY x.created_at LIMIT 40`, [[runId]]);
}
