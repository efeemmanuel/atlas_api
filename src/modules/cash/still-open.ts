/** What money of the door is not settled yet. While there is any, collecting cash can't be switched off: what somebody holds would go out of sight. */
import { EntityManager } from 'typeorm';

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

export async function cashStillOpen(db: Pick<EntityManager, 'query'>, tenantId: string): Promise<string[]> {
  const [r] = await db.query(
    `SELECT (SELECT count(*)::int FROM shipments s WHERE s.tenant_id = $1 AND s.status NOT IN ('delivered','returned','cancelled') AND (coalesce(s.collect_goods, 0) > 0 OR (s.fee_from IN ('receiver','goods') AND coalesce(s.charge, 0) > 0))) AS deliveries,
            (SELECT count(*)::int FROM delivery_requests q WHERE q.tenant_id = $1 AND q.status = 'waiting' AND (coalesce((q.details->>'collectGoods')::numeric, 0) > 0 OR q.details->>'feeFrom' IN ('receiver','goods'))) AS asked,
            (SELECT count(DISTINCT coalesce(c.driver_id::text, c.carrier))::int FROM cash_collections c WHERE c.tenant_id = $1 AND c.status = 'driver' AND c.method = 'cash' AND c.collected > 0) AS riders,
            (SELECT count(*)::int FROM cash_collections c WHERE c.tenant_id = $1 AND c.status = 'driver' AND c.method = 'transfer' AND c.collected > 0) AS transfers,
            (SELECT count(*)::int FROM cash_handovers h WHERE h.tenant_id = $1 AND h.status = 'waiting') AS counts,
            (SELECT count(*)::int FROM cash_handovers h WHERE h.tenant_id = $1 AND h.short > 0) AS short,
            (SELECT count(DISTINCT c.customer_partner_id)::int FROM cash_collections c WHERE c.tenant_id = $1 AND c.status = 'office' AND c.payout_id IS NULL AND c.for_client > 0) AS clients`, [tenantId]);
  return [
    r.deliveries && `${many(r.deliveries, 'delivery', 'deliveries')} still to collect money for`, r.asked && `${many(r.asked, 'request', 'requests')} of clients with money to collect`,
    r.riders && `${many(r.riders, 'rider', 'riders')} with cash`,
    r.counts && `${many(r.counts, 'count', 'counts')} not finished`, r.transfers && `${many(r.transfers, 'transfer', 'transfers')} to look up in the bank`,
    r.short && `${many(r.short, 'count', 'counts')} with money missing`, r.clients && `${many(r.clients, 'client', 'clients')} to pay`,
  ].filter((x): x is string => !!x);
}

/** Everything that would be read in another way when a business starts, or stops, delivering for clients: deliveries on their way, money of the door, and bills. */
export async function stillOpen(db: Pick<EntityManager, 'query'>, tenantId: string): Promise<string[]> {
  const [[r], money] = await Promise.all([
    db.query(
      `SELECT (SELECT count(*)::int FROM shipments WHERE tenant_id = $1 AND status NOT IN ('delivered','returned','cancelled')) AS deliveries,
              (SELECT count(*)::int FROM delivery_requests WHERE tenant_id = $1 AND status = 'waiting') AS asked`, [tenantId]),
    cashStillOpen(db, tenantId),
  ]);
  return [
    r.deliveries && `${many(r.deliveries, 'delivery', 'deliveries')} not finished`, r.asked && `${many(r.asked, 'request', 'requests')} of clients`,
    ...money.filter((x) => !/still to collect money for$|of clients with money/.test(x)),
  ].filter((x): x is string => !!x);
}
