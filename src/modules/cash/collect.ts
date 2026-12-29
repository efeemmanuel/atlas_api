/** What is collected at the door, and writing it down with the delivery. Plain functions: Shipments and the delivery links call them inside their own transaction. */
import { EntityManager } from 'typeorm';
import { minus, plus } from '../billing/days';
import { Delivers, OWN_FEE_FROM } from '../settings/entities/organisation-settings.entity';
import type { Shipment } from '../shipments/shipment.entity';
import { CashCollection, FeeFrom } from './cash.entity';
import { CashErrors } from './cash.errors';

export interface Paid { amount: number; method: 'cash' | 'transfer'; note?: string }
export const cash = (n: number, currency: string) => new Intl.NumberFormat('en-NG', { style: 'currency', currency, minimumFractionDigits: n % 1 ? 2 : 0 }).format(n);

type Terms = Pick<Shipment, 'charge' | 'collectGoods' | 'feeFrom'>;
export const toCollect = (s: Terms) => plus(s.collectGoods ?? 0, s.feeFrom === 'receiver' ? (s.charge ?? 0) : 0);

/** Terms that can't work are refused before anybody goes to the door. */
export function checkTerms(t: { charge: number | null; collectGoods: number | null; feeFrom: FeeFrom | null; customerPartnerId: string | null }, delivers: Delivers = 'others') {
  if (delivers === 'own') {
    if (t.customerPartnerId) throw CashErrors.noClients();
    if (t.feeFrom && !OWN_FEE_FROM.includes(t.feeFrom)) throw CashErrors.ownFee();
  } else if (t.collectGoods && !t.customerPartnerId) throw CashErrors.needsClient();
  if (t.feeFrom === 'receiver' && !t.charge) throw CashErrors.feeNeeded();
  if (t.feeFrom === 'goods') {
    if (!t.charge) throw CashErrors.feeNeeded();
    if (!t.collectGoods) throw CashErrors.goodsNeeded();
    if (t.charge > t.collectGoods) throw CashErrors.feeTooHigh();
  }
}

/** Whose is it? The delivery is paid first, when it comes out of this money; the rest belongs to the client. Without a client all of it is the business's own. */
export function share(feeFrom: FeeFrom | null, charge: number | null, collected: number, client = true) {
  if (!client) return { feeKept: collected, forClient: 0 };
  const feeKept = feeFrom === 'receiver' || feeFrom === 'goods' ? Math.min(charge ?? 0, collected) : 0;
  return { feeKept, forClient: minus(collected, feeKept) };
}

/** The delivery is done: what was paid is written down, or the delivery isn't done. Nothing to collect: nothing happens. */
export async function collectAtDoor(m: EntityManager, s: Shipment, paid: Paid | undefined, saidBy: string | null): Promise<void> {
  const expected = toCollect(s);
  if (!expected) return;
  const [b] = await m.query(
    `SELECT o.currency, coalesce(s.truck_driver, s.provider_name) AS carrier FROM shipments s JOIN organisation_settings o ON o.tenant_id = s.tenant_id WHERE s.tenant_id = $1 AND s.id = $2`, [s.tenantId, s.id]);
  if (!paid) throw CashErrors.sayPaid(cash(expected, b.currency));
  if (paid.amount > expected) throw CashErrors.tooMuch(cash(expected, b.currency));
  if (paid.amount < expected && !paid.note?.trim()) throw CashErrors.whyLess(cash(expected, b.currency));
  await m.save(m.create(CashCollection, {
    tenantId: s.tenantId, shipmentId: s.id, branchId: s.branchId, driverId: s.driverId, carrier: s.driverId ? null : (b.carrier ?? 'Somebody from outside'), customerPartnerId: s.customerPartnerId, currency: b.currency,
    expected, collected: paid.amount, method: paid.method, note: paid.note?.trim() || null, feeFrom: s.feeFrom ?? (s.customerPartnerId ? 'client' : 'paid'), ...share(s.feeFrom, s.charge, paid.amount, !!s.customerPartnerId),
    // Nobody holds anything when nothing was paid.
    status: paid.amount ? 'driver' : 'office', saidBy,
  }));
}
