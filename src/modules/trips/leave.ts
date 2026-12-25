/**
 * What must be right before a load leaves, and what is asked when it is opened. Plain functions: shipments and proof of delivery call them inside
 * their own transaction, so neither needs the trips module.
 */
import { EntityManager } from 'typeorm';
import type { OperationalSettings } from '../settings/entities/organisation-settings.entity';
import type { Shipment } from '../shipments/shipment.entity';
import { CheckItem } from './trip.entity';
import { TripErrors } from './trips.errors';

/** One check counts for the vehicle this long, whatever else it carries. */
export const CHECK_HOURS = 12;
type Load = Pick<Shipment, 'id' | 'tenantId' | 'routeId' | 'vehicleId' | 'driverId' | 'number'>;

/** Rows `x` of this trip: those of its route, and those written down with one of its shipments before it had a route. $1 the business, $2 the shipment, $3 the route. */
export const ON_TRIP = `x.tenant_id = $1 AND (x.route_id = $3::uuid OR (x.route_id IS NULL AND (x.shipment_id = $2::uuid OR x.shipment_id IN (SELECT id FROM shipments WHERE tenant_id = $1 AND route_id = $3::uuid))))`;
export const tripOf = (s: Pick<Shipment, 'id' | 'tenantId' | 'routeId'>) => [s.tenantId, s.id, s.routeId];

export interface LastCheck { id: string; items: CheckItem[]; passed: boolean; note: string | null; byUser: string | null; byName: string | null; at: Date; releasedAt: Date | null; releasedNote: string | null; releasedName: string | null; shipmentId: string }
export async function lastCheck(m: Pick<EntityManager, 'query'>, s: Load): Promise<LastCheck | null> {
  const [c] = await m.query(
    `SELECT x.id, x.items, x.passed, x.note, x.by_user AS "byUser", u.full_name AS "byName", x.created_at AS at, x.released_at AS "releasedAt", x.released_note AS "releasedNote", r.full_name AS "releasedName", x.shipment_id AS "shipmentId"
       FROM trip_checks x LEFT JOIN users u ON u.id = x.by_user LEFT JOIN users r ON r.id = x.released_by
      WHERE (${ON_TRIP}) OR (x.tenant_id = $1 AND x.vehicle_id = $4::uuid AND x.created_at > now() - interval '${CHECK_HOURS} hours') ORDER BY x.created_at DESC LIMIT 1`, [...tripOf(s), s.vehicleId]);
  return c ?? null;
}
export const failedOn = (items: CheckItem[]) => items.filter((i) => i.must && !i.ok).map((i) => i.name.toLowerCase()).join(', ');

/** A vehicle of the business, or a rented truck. What a transport company comes to collect is theirs to look after. */
export const isTruck = (s: Pick<Shipment, 'vehicleId' | 'truckPlate'>) => !!(s.vehicleId || s.truckPlate);

export async function assertMayLeave(m: EntityManager, s: Load & Pick<Shipment, 'truckPlate'>, ops: Pick<OperationalSettings, 'safetyCheck' | 'sealTrucks'>) {
  if (!isTruck(s)) return;
  if (ops.safetyCheck) {
    const c = await lastCheck(m, s);
    // A check of an earlier trip, days ago, says nothing about today.
    if (!c || Date.now() - new Date(c.at).getTime() > CHECK_HOURS * 3600_000) throw TripErrors.checkFirst();
    if (!c.passed && !c.releasedAt) throw TripErrors.checkFailed(failedOn(c.items));
  }
  if (ops.sealTrucks && !(await openSeal(m, s))) throw TripErrors.sealFirst();
}

export async function openSeal(m: Pick<EntityManager, 'query'>, s: Pick<Shipment, 'id' | 'tenantId' | 'routeId'>): Promise<{ id: string; number: string } | null> {
  const [x] = await m.query(`SELECT x.id, x.number FROM trip_seals x WHERE ${ON_TRIP} AND x.opened_at IS NULL ORDER BY x.created_at DESC LIMIT 1`, tripOf(s));
  return x ?? null;
}

const plain = (n: string) => n.replace(/[^a-z0-9]/gi, '').toUpperCase();
/** Whoever receives the goods reads the number without being told what it should be. A broken or different seal never stops the delivery: the office and the owners hear it. */
export async function openTheSeal(m: EntityManager, s: Load, given: { sealNumber?: string; sealBroken?: boolean }) {
  const seal = await openSeal(m, s);
  if (!seal) return;
  if (!given.sealBroken && !given.sealNumber) throw TripErrors.sealAnswer();
  const whole = !given.sealBroken && plain(given.sealNumber!) === plain(seal.number);
  await m.query(`UPDATE trip_seals SET opened_at = now(), opened_shipment_id = $2, found_number = $3, whole = $4, updated_at = now() WHERE id = $1`, [seal.id, s.id, given.sealBroken ? null : given.sealNumber, whole]);
  if (!whole) await roadNews(m, s, 'seal_broken', given.sealBroken ? `Seal ${seal.number} was broken or gone when the doors were opened.` : `It left with seal ${seal.number} and arrived with ${given.sealNumber}.`);
}

/** On the list of what needs attention; the road's own watch tells the office and the owners (road.service.ts). */
export const roadNews = (m: Pick<EntityManager, 'query'>, s: Load, kind: 'seal_broken' | 'check_failed' | 'not_ready' | 'count_diff', note: string) =>
  m.query(
    `INSERT INTO road_events (tenant_id, shipment_id, vehicle_id, driver_id, kind, note, started_at) VALUES ($1, $2, $3, $4, $5, $6, now())
     ON CONFLICT (shipment_id, kind, place_id) WHERE ended_at IS NULL DO UPDATE SET note = excluded.note, updated_at = now()`,
    [s.tenantId, s.id, s.vehicleId, s.driverId, kind, note.slice(0, 300)]);
