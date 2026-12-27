/** What is still open at the end of a day. One place for the "Close the day" page and the evening summary, so both say the same. Plain counts from the records, no AI. */
import { DataSource } from 'typeorm';
import type { BranchScope } from '../access/access.service';
import { DELIVERIES } from '../invoices/deliveries';
import { EARNED } from '../rider-pay/earn';

export interface RiderDay {
  driverId: string | null; who: string; delivered: number; failedToday: number; road: number; back: number; cash: number; counting: number; transfers: number; short: number;
  /** For whoever may see what riders earn; null without it. */
  earned: number | null; owed: number | null;
}
export interface Open {
  counts: number; transfers: number; transferSum: number; clients: number; clientSum: number; riders: number; riderSum: number; bills: number; billSum: number; unpriced: number; failed: number; waiting: number; collected: number; delivered: number;
}
/** Delivered for a client, and nobody said what it costs. `q` is a row of DELIVERIES. */
const UNPRICED = `q.charge IS NULL AND q.fee_from IS DISTINCT FROM 'paid'`;
interface Where { scope?: BranchScope; branchId?: string }

function within(p: unknown[], w: Where) {
  const s = w.scope && w.scope !== 'all' ? `$${p.push(w.scope)}::uuid[]` : null, b = w.branchId ? `$${p.push(w.branchId)}` : null;
  return (t: string) => `${s ? ` AND ${t}.branch_id = ANY(${s})` : ''}${b ? ` AND ${t}.branch_id = ${b}` : ''}`;
}

/** Everybody who carried something that day, or still has goods or money. Whoever still has something comes first. */
export async function ridersOf(db: Pick<DataSource, 'query'>, tenantId: string, w: Where = {}): Promise<RiderDay[]> {
  const p: unknown[] = [tenantId], by = within(p, w);
  return db.query(
    `WITH o AS (SELECT timezone FROM organisation_settings WHERE tenant_id = $1), d AS (SELECT (now() AT TIME ZONE timezone)::date AS today FROM o),
      x AS (
        SELECT s.driver_id, CASE WHEN s.driver_id IS NULL THEN coalesce(s.truck_driver, s.provider_name, 'Somebody from outside') END AS carrier,
               count(*) FILTER (WHERE s.status = 'delivered' AND (s.delivered_at AT TIME ZONE o.timezone)::date = d.today) AS delivered, 0::bigint AS failed_today,
               count(*) FILTER (WHERE s.status IN ('dispatched','in_transit')) AS road, count(*) FILTER (WHERE s.status = 'delivery_failed') AS back, 0::numeric AS cash, 0::bigint AS counting, 0::numeric AS transfers, 0::numeric AS short, 0::numeric AS earned, 0::numeric AS owed
          FROM shipments s CROSS JOIN o CROSS JOIN d WHERE s.tenant_id = $1 AND (s.status IN ('dispatched','in_transit','delivery_failed') OR (s.status = 'delivered' AND s.delivered_at > now() - interval '2 days')) ${by('s')} GROUP BY 1, 2
        UNION ALL SELECT s.driver_id, CASE WHEN s.driver_id IS NULL THEN coalesce(s.truck_driver, s.provider_name, 'Somebody from outside') END, 0, count(*), 0, 0, 0, 0, 0, 0, 0, 0
          FROM failed_visits f JOIN shipments s ON s.id = f.shipment_id CROSS JOIN o CROSS JOIN d WHERE f.tenant_id = $1 AND (f.at AT TIME ZONE o.timezone)::date = d.today ${by('s')} GROUP BY 1, 2
        UNION ALL SELECT c.driver_id, c.carrier, 0, 0, 0, 0, coalesce(sum(c.collected) FILTER (WHERE c.status = 'driver' AND c.method = 'cash'), 0), count(DISTINCT c.handover_id) FILTER (WHERE c.status = 'handing'),
               coalesce(sum(c.collected) FILTER (WHERE c.status = 'driver' AND c.method = 'transfer'), 0), 0, 0, 0 FROM cash_collections c WHERE c.tenant_id = $1 AND c.status <> 'office' ${by('c')} GROUP BY 1, 2
        UNION ALL SELECT h.driver_id, h.carrier, 0, 0, 0, 0, 0, 0, 0, sum(h.short), 0, 0 FROM cash_handovers h WHERE h.tenant_id = $1 AND h.short > 0 ${by('h')} GROUP BY 1, 2
        UNION ALL SELECT e.driver_id, NULL, 0, 0, 0, 0, 0, 0, 0, 0, coalesce(sum(${EARNED}) FILTER (WHERE (s.delivered_at AT TIME ZONE o.timezone)::date = d.today), 0), coalesce(sum(${EARNED}) FILTER (WHERE e.payment_id IS NULL), 0)
          FROM rider_earnings e JOIN shipments s ON s.id = e.shipment_id CROSS JOIN o CROSS JOIN d WHERE e.tenant_id = $1 ${by('e')} GROUP BY 1)
     SELECT x.driver_id AS "driverId", coalesce(r.full_name, x.carrier) AS who, sum(x.delivered)::int AS delivered, sum(x.failed_today)::int AS "failedToday", sum(x.road)::int AS road, sum(x.back)::int AS back,
            sum(x.cash)::float8 AS cash, sum(x.counting)::int AS counting, sum(x.transfers)::float8 AS transfers, sum(x.short)::float8 AS short, sum(x.earned)::float8 AS earned, sum(x.owed)::float8 AS owed
       FROM x LEFT JOIN drivers r ON r.id = x.driver_id GROUP BY x.driver_id, coalesce(r.full_name, x.carrier)
     HAVING sum(x.delivered + x.failed_today + x.road + x.back + x.counting) > 0 OR sum(x.cash + x.transfers + x.short) > 0
      ORDER BY (sum(x.road + x.back + x.counting) > 0 OR sum(x.cash + x.short) > 0) DESC, sum(x.cash + x.short) DESC, 2`, p);
}

/** What waits for the office itself. */
export async function openOf(db: Pick<DataSource, 'query'>, tenantId: string, w: Where = {}): Promise<Open> {
  const p: unknown[] = [tenantId], by = within(p, w);
  const [r] = await db.query(
    `WITH o AS (SELECT timezone FROM organisation_settings WHERE tenant_id = $1), d AS (SELECT (now() AT TIME ZONE timezone)::date AS today FROM o)
     SELECT (SELECT count(*)::int FROM cash_handovers h WHERE h.tenant_id = $1 AND h.status = 'waiting' ${by('h')}) AS counts, c.*, e.*, b.*, s.*
       FROM (SELECT count(*) FILTER (WHERE c.status = 'driver' AND c.method = 'transfer')::int AS transfers, coalesce(sum(c.collected) FILTER (WHERE c.status = 'driver' AND c.method = 'transfer'), 0)::float8 AS "transferSum",
                    count(DISTINCT c.customer_partner_id) FILTER (WHERE c.status = 'office' AND c.payout_id IS NULL AND c.for_client > 0)::int AS clients, coalesce(sum(c.for_client) FILTER (WHERE c.status = 'office' AND c.payout_id IS NULL), 0)::float8 AS "clientSum",
                    coalesce(sum(c.collected) FILTER (WHERE (c.created_at AT TIME ZONE o.timezone)::date = d.today), 0)::float8 AS collected
               FROM cash_collections c CROSS JOIN o CROSS JOIN d WHERE c.tenant_id = $1 ${by('c')}) c
      CROSS JOIN (SELECT count(DISTINCT e.driver_id) FILTER (WHERE ${EARNED} > 0)::int AS riders, coalesce(sum(${EARNED}), 0)::float8 AS "riderSum" FROM rider_earnings e JOIN shipments s ON s.id = e.shipment_id WHERE e.tenant_id = $1 AND e.payment_id IS NULL ${by('e')}) e
      CROSS JOIN (SELECT count(*) FILTER (WHERE q.left_over > 0)::int AS bills, coalesce(sum(q.left_over) FILTER (WHERE q.left_over > 0), 0)::float8 AS "billSum", count(*) FILTER (WHERE ${UNPRICED})::int AS unpriced
                    FROM (${DELIVERIES}) q WHERE q.customer_partner_id IS NOT NULL AND q.status = 'delivered' ${by('q')}) b
      CROSS JOIN (SELECT count(*) FILTER (WHERE s.status = 'delivery_failed')::int AS failed, count(*) FILTER (WHERE s.status IN ('draft','assigned','ready') AND s.expected_delivery_to <= d.today)::int AS waiting,
                         count(*) FILTER (WHERE s.status = 'delivered' AND (s.delivered_at AT TIME ZONE o.timezone)::date = d.today)::int AS delivered FROM shipments s CROSS JOIN o CROSS JOIN d
                   WHERE s.tenant_id = $1 AND (s.status IN ('draft','assigned','ready','delivery_failed') OR s.delivered_at > now() - interval '2 days') ${by('s')}) s`, p);
  return r;
}

export async function unpricedOf(db: Pick<DataSource, 'query'>, tenantId: string, w: Where = {}): Promise<{ id: string; number: string; client: string }[]> {
  const p: unknown[] = [tenantId], by = within(p, w);
  return db.query(`SELECT q.id, q.number, k.name AS client FROM (${DELIVERIES}) q JOIN partners k ON k.id = q.customer_partner_id WHERE q.status = 'delivered' AND ${UNPRICED} ${by('q')} ORDER BY q.created_at DESC LIMIT 10`, p);
}
