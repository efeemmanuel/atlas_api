/** What one delivery earns its rider. Plain functions: Shipments calls `earn` in the transaction that delivers. */
import { EntityManager } from 'typeorm';
import type { Shipment } from '../shipments/shipment.entity';
import { PayHow, RiderEarning } from './rider-pay.entity';

/** Of earning `e` on delivery `s`. Null: a percentage of a price nobody entered yet. */
export const EARNED = `coalesce(e.amount, CASE e.how WHEN 'fixed' THEN e.value ELSE round(s.charge * e.value / 100, 2) END)`;

/** How this rider is paid now: their own way, or the way of the business. */
export async function rateOf(m: Pick<EntityManager, 'query'>, tenantId: string, driverId: string): Promise<{ how: PayHow; value: number; own: boolean; currency: string; business: { how: PayHow; value: number } }> {
  const [r] = await m.query(
    `SELECT o.currency, r.how, r.value::float8 AS value, coalesce(o.settings->>'riderPay', 'none') AS "bHow", coalesce((o.settings->>'riderPayValue')::float8, 0) AS "bValue"
       FROM organisation_settings o LEFT JOIN rider_rates r ON r.tenant_id = o.tenant_id AND r.driver_id = $2 WHERE o.tenant_id = $1`, [tenantId, driverId]);
  const business = { how: (r?.bHow ?? 'none') as PayHow, value: r?.bValue ?? 0 };
  return { ...(r?.how ? { how: r.how, value: r.value, own: true } : { ...business, own: false }), currency: r?.currency, business };
}

/** Only a rider on record: somebody from outside is paid the way it was agreed with them. */
export async function earn(m: EntityManager, s: Shipment): Promise<void> {
  if (!s.driverId) return;
  const r = await rateOf(m, s.tenantId, s.driverId);
  if (r.how === 'none' || !r.value) return;
  await m.save(m.create(RiderEarning, { tenantId: s.tenantId, shipmentId: s.id, branchId: s.branchId, driverId: s.driverId, currency: r.currency, how: r.how, value: r.value, amount: null, paymentId: null }));
}
