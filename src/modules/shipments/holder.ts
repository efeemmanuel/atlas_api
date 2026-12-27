/**
 * Who has it now: one name for the goods and one for the money of a delivery, so there is always somebody responsible.
 * A rider has the goods from the moment they say so on their own page; before that the office only says it gave them.
 */
import type { DataSource } from 'typeorm';
import type { BranchScope } from '../access/access.service';

export interface Holder {
  goods: { with: 'client' | 'office' | 'rider' | 'receiver'; name: string | null; driverId: string | null; clientId: string | null; since: Date | null; /** Only with a rider: they said themselves that they have it. */ sure: boolean | null } | null;
  /** Money collected at the door. Null: nothing was, or this person may not see it. */
  money: { with: 'rider' | 'counting' | 'bank' | 'office' | 'client'; name: string | null; amount: number | null; currency: string } | null;
}

export async function holderOf(db: Pick<DataSource, 'query'>, tenantId: string, id: string, scope: BranchScope, may: { money: boolean; riders: boolean; clients: boolean }): Promise<Holder | null> {
  const [x] = await db.query(
    `SELECT s.branch_id AS "branchId", s.status::text AS status, s.pickup_address IS NOT NULL AS pickup, b.name AS branch, p.name AS client, p.id AS "clientId", s.receiver_name AS receiver, s.driver_id AS "driverId", d.full_name AS driver, coalesce(s.truck_driver, s.provider_name) AS outside,
            s.created_at AS "createdAt", s.dispatched_at AS "dispatchedAt", s.delivered_at AS "deliveredAt", (SELECT max(e.occurred_at) FROM shipment_events e WHERE e.tenant_id = s.tenant_id AND e.shipment_id = s.id AND e.to_status::text = s.status::text) AS "statusAt",
            k.at AS "loadedAt", c.id IS NOT NULL AS paid, c.status AS "moneyAt", c.method, c.collected::float8 AS collected, c.for_client::float8 AS "forClient", c.payout_id AS "payoutId", c.currency, coalesce(cd.full_name, c.carrier) AS "moneyWho"
       FROM shipments s LEFT JOIN branches b ON b.id = s.branch_id LEFT JOIN partners p ON p.id = s.customer_partner_id LEFT JOIN drivers d ON d.id = s.driver_id
       LEFT JOIN LATERAL (SELECT max(coalesce(r.happened_at, r.recorded_at)) AS at FROM custody_records r WHERE r.tenant_id = s.tenant_id AND r.shipment_id = s.id AND r.kind = 'loading_confirmed' AND r.actor_type = 'delivery_link') k ON true
       LEFT JOIN cash_collections c ON c.shipment_id = s.id LEFT JOIN drivers cd ON cd.id = c.driver_id WHERE s.tenant_id = $1 AND s.id = $2`, [tenantId, id]);
  if (!x || (scope !== 'all' && !scope.includes(x.branchId))) return null;
  const client = may.clients ? x.client : null, rider = x.driverId ? (may.riders ? x.driver : null) : x.outside;
  const goods = ((): Holder['goods'] => {
    const at = (w: NonNullable<Holder['goods']>['with'], name: string | null, since: Date | null, more: object = {}) => ({ with: w, name, since, driverId: null, clientId: w === 'client' && may.clients ? x.clientId : null, sure: null, ...more });
    if (x.status === 'cancelled') return null;
    if (x.status === 'delivered') return at('receiver', x.receiver, x.deliveredAt);
    if (x.status === 'returned') return at('client', client, x.statusAt);
    if (['dispatched', 'in_transit', 'delivery_failed'].includes(x.status) || x.loadedAt) return at('rider', rider, x.loadedAt ?? x.dispatchedAt, { driverId: may.riders ? x.driverId : null, sure: !!x.loadedAt });
    return x.pickup ? at('client', client, null) : at('office', x.branch, x.createdAt);
  })();
  if (!may.money || !x.paid || !x.collected) return { goods, money: null };
  const money = (w: NonNullable<Holder['money']>['with'], name: string | null, amount: number | null) => ({ with: w, name, amount, currency: x.currency });
  // While it is counted a second time the amount stays hidden: whoever counts could read it here.
  return { goods, money: x.payoutId ? money('client', client, x.forClient) : x.moneyAt === 'office' ? money('office', null, x.collected) : x.moneyAt === 'handing' ? money('counting', null, null) : x.method === 'transfer' ? money('bank', null, x.collected) : money('rider', x.moneyWho, x.collected) };
}
