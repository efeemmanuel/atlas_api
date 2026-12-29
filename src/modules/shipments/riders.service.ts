/**
 * Who could best carry a delivery, with the reasons in words. Sums over what is in the records, no AI; a person chooses.
 * Everybody in the list may really be given it: riders who carry deliveries already keep their vehicle, free ones need a valid licence and a vehicle that can go.
 */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { BranchScope } from '../access/access.service';
import { leg } from '../routes/planner';
import type { Point } from '../tracking/traffic.service';
import { VehiclesService } from '../vehicles/vehicles.service';
import { BestRiderQuery } from './dto/shipment.dto';
import { ShipmentErrors } from './shipments.errors';

/** What is not on the map yet. Without the address or the pickup nobody can be called closest; without the branch only the distances are missing. */
export type NotOnMap = 'address' | 'pickup' | 'branch';
export interface BestRiders { missing: NotOnMap | null; riders: BestRider[] }
export interface BestRider { driverId: string; driver: string; vehicleId: string; vehicle: string; vehicleType: string; open: number; why: string[]; best: boolean }

const MOST = 8, SEEN_MINUTES = 30, NEAR_KM = 3, AT_KM = 0.1;
/** Each delivery somebody still has to make holds this one up by so many minutes. */
const PER_OPEN = 5;
/** On the road and not seen lately: they still have to come back for it, from who knows where. */
const UNKNOWN_WAY = 20;
/** Nobody saw them there just now, so somebody who was seen as near goes first. */
const UNSURE = 5;

/** Where a rider is, as far as Atlas knows: seen by their phone, where they last delivered, or else their branch. */
interface Whereabouts { at: Point; from: 'phone' | 'door' | 'branch'; ago: number }
type Stop = [lat: number, lng: number, city: string | null, state: string | null];

/** Where riders delivered in the last 90 days, to see who knows an area. */
export async function pastDrops(db: DataSource, tenantId: string, drivers: string[]): Promise<Map<string, Point[]>> {
  const rows: { id: string; places: Point[] }[] = drivers.length ? await db.query(
    `SELECT driver_id AS id, json_agg(json_build_array((destination_address->>'latitude')::float8, (destination_address->>'longitude')::float8)) AS places FROM shipments
      WHERE tenant_id = $1 AND driver_id = ANY($2) AND status = 'delivered' AND delivered_at > now() - interval '90 days' AND destination_address->>'latitude' IS NOT NULL AND destination_address->>'longitude' IS NOT NULL GROUP BY 1`, [tenantId, drivers]) : [];
  return new Map(rows.map((r) => [r.id, r.places]));
}
export const timesNear = (past: Point[] | undefined, places: Point[]) => (past ?? []).filter((p) => places.some((x) => leg(p, x).km <= NEAR_KM)).length;

@Injectable()
export class RidersService {
  constructor(private readonly db: DataSource, private readonly vehicles: VehiclesService) {}

  async best(tenantId: string, q: BestRiderQuery, access: Map<string, BranchScope>, scope: BranchScope): Promise<BestRiders> {
    if (!access.has('fleet.view') || !access.has('fleet.view')) return { missing: null, riders: [] };
    const job = await this.job(tenantId, q, scope);
    if (!job) return { missing: null, riders: [] };
    const { branchId, start, to, today, day, missing } = job, now = day <= today;
    if (!to || missing === 'pickup') return { missing, riders: [] };
    const own = scope === 'all' ? null : scope;

    const [carrying, free, vehicles] = await Promise.all([
      this.db.query(
        `SELECT s.driver_id AS "driverId", d.full_name AS driver, s.vehicle_id AS "vehicleId", v.registration_number AS vehicle, v.type::text AS "vehicleType", count(*)::int AS open, bool_or(s.status IN ('dispatched','in_transit')) AS out,
                coalesce(json_agg(json_build_array((s.destination_address->>'latitude')::float8, (s.destination_address->>'longitude')::float8, s.destination_address->>'city', s.destination_address->>'state')) FILTER (WHERE s.destination_address->>'latitude' IS NOT NULL AND s.destination_address->>'longitude' IS NOT NULL AND s.status <> 'delivery_failed'), '[]') AS stops
           FROM shipments s JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = $1 JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = $1
          WHERE s.tenant_id = $1 AND s.status IN ('assigned','ready','dispatched','in_transit','delivery_failed') AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND (d.branch_id = $3 OR s.branch_id = $3) AND s.id IS DISTINCT FROM $4
          GROUP BY 1, 2, 3, 4, 5 ORDER BY 2 LIMIT 60`, [tenantId, own, branchId, q.shipmentId ?? null]),
      this.db.query(
        `SELECT x.id AS "driverId", x.full_name AS driver FROM drivers x WHERE x.tenant_id = $1 AND x.branch_id = $2 AND x.status = 'active' AND x.availability::text = 'available' AND (x.licence_expires_at IS NULL OR x.licence_expires_at >= $3::date)
            AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.tenant_id = $1 AND s.driver_id = x.id AND s.status IN ('assigned','ready','dispatched','in_transit','delivery_failed') AND s.id IS DISTINCT FROM $4) ORDER BY x.full_name LIMIT 60`, [tenantId, branchId, day, q.shipmentId ?? null]),
      this.vehicles.assignable(tenantId, { branchId, date: day, limit: 100 }, scope),
    ]);
    const busy = new Set(carrying.map((c: { vehicleId: string }) => c.vehicleId)), left = vehicles.filter((v) => !busy.has(v.id));
    const spare = left.find((v) => !v.assignedDriverId);
    const people: (Omit<BestRider, 'why' | 'best'> & { out: boolean; stops: Stop[] })[] = [...carrying, ...free.flatMap((d: { driverId: string; driver: string }) => {
      const v = left.find((x) => x.assignedDriverId === d.driverId) ?? spare;
      return v ? [{ ...d, vehicleId: v.id, vehicle: v.registrationNumber, vehicleType: v.type, open: 0, out: false, stops: [] }] : [];
    })];
    if (!people.length) return { missing, riders: [] };

    const ids = people.map((p) => p.driverId);
    const [past, seen, done] = await Promise.all([
      pastDrops(this.db, tenantId, ids),
      now ? this.whereabouts(tenantId, ids, today) : new Map<string, Whereabouts>(),
      now ? this.db.query(`SELECT driver_id AS id, count(*)::int AS n FROM shipments s JOIN organisation_settings o ON o.tenant_id = s.tenant_id WHERE s.tenant_id = $1 AND s.driver_id = ANY($2) AND s.status = 'delivered' AND (s.delivered_at AT TIME ZONE o.timezone)::date = $3::date GROUP BY 1`, [tenantId, ids, today]) : [],
    ]);

    const ranked = people.map((p) => {
      const delivered: number = done.find((x: { id: string }) => x.id === p.driverId)?.n ?? 0;
      // Who is on the road is surely not at the branch.
      const known = seen.get(p.driverId), here = known && !(p.out && known.from === 'branch') ? known : undefined;
      const way = here && start ? leg(here.at, start) : null, sure = here?.from !== 'branch' && (here?.ago ?? Infinity) <= SEEN_MINUTES;
      const near = p.stops.map((s) => ({ ...leg([s[0], s[1]], to), city: s[2] !== s[3] ? s[2] : null })).sort((a, b) => a.km - b.km)[0], direct = start ? leg(start, to).minutes : 0;
      const knows = timesNear(past.get(p.driverId), [to]);
      // The extra driving: to the pickup first, then there and back. Somebody who goes near it anyway only makes a small turn.
      const pickup = way ? (sure ? way.minutes : p.out ? Math.max(way.minutes, UNKNOWN_WAY) : way.minutes + UNSURE) : p.out ? UNKNOWN_WAY : UNSURE;
      const minutes = pickup + 2 * (near ? Math.min(near.minutes, direct || near.minutes) : direct) + p.open * PER_OPEN + delivered - Math.min(knows, 5);
      const work = p.out ? `on the road, ${p.open} still to do` : p.open ? `has ${p.open} and has not left yet` : now ? 'free now' : 'nothing else to carry';
      const atBranch = here?.from === 'branch' && way && way.km < AT_KM;
      const why = [
        capital(atBranch ? `${work}, should be at the branch` : !way ? work : p.open ? `${far(way.km)} away, ${work}` : `${work}, ${far(way.km)} away`),
        ...(near && near.km <= NEAR_KM ? [near.city ? `Already going to ${near.city}, ${far(near.km)} from this address` : `Already going ${far(near.km)} from this address`] : []),
        ...(way && here && !atBranch ? [here.from === 'branch' ? 'Not seen today, so counted from the branch' : here.from === 'door' ? `Counted from their last delivery, ${since(here.ago)}` : `Seen ${since(here.ago)}`] : []),
        ...(knows >= 3 ? [`Delivered near there ${knows} times`] : []),
        ...(delivered && !p.open ? [`${delivered} delivered today`] : []),
      ];
      const { driverId, driver, vehicleId, vehicle, vehicleType, open } = p;
      return { minutes, row: { driverId, driver, vehicleId, vehicle, vehicleType, open, why } };
    }).sort((a, b) => a.minutes - b.minutes || a.row.driver.localeCompare(b.row.driver));
    return { missing, riders: ranked.slice(0, MOST).map(({ row }, i) => ({ ...row, best: i === 0 && ranked.length > 1 })) };
  }

  /** The newest place of today, from their phone or from a delivery they made; without one, their branch. */
  private async whereabouts(tenantId: string, ids: string[], today: string): Promise<Map<string, Whereabouts>> {
    const rows: { id: string; lat: number | null; lng: number | null; from: Whereabouts['from']; ago: number }[] = await this.db.query(
      `SELECT d.id, coalesce(x.lat, (b.address->>'latitude')::float8) AS lat, coalesce(x.lng, (b.address->>'longitude')::float8) AS lng, coalesce(x.source, 'branch') AS "from", coalesce(floor(extract(epoch FROM now() - x.at) / 60), 0)::int AS ago
         FROM drivers d JOIN organisation_settings o ON o.tenant_id = d.tenant_id LEFT JOIN branches b ON b.id = d.branch_id AND b.tenant_id = d.tenant_id
         LEFT JOIN LATERAL (
           SELECT * FROM (
             SELECT p.latitude::float8 AS lat, p.longitude::float8 AS lng, p.seen_at AS at, 'phone' AS source FROM vehicle_positions p JOIN shipments s ON s.id = p.shipment_id AND s.tenant_id = d.tenant_id WHERE p.tenant_id = d.tenant_id AND s.driver_id = d.id AND p.source = 'driver'
             UNION ALL
             SELECT (s.destination_address->>'latitude')::float8, (s.destination_address->>'longitude')::float8, s.delivered_at, 'door' FROM shipments s
              WHERE s.tenant_id = d.tenant_id AND s.driver_id = d.id AND s.status = 'delivered' AND s.destination_address->>'latitude' IS NOT NULL AND s.destination_address->>'longitude' IS NOT NULL
           ) y WHERE y.at >= ($3::date::timestamp AT TIME ZONE o.timezone) AND y.at <= now() ORDER BY y.at DESC LIMIT 1
         ) x ON true
        WHERE d.tenant_id = $1 AND d.id = ANY($2)`, [tenantId, ids, today]);
    return new Map(rows.flatMap((r) => (r.lat === null || r.lng === null ? [] : [[r.id, { at: [r.lat, r.lng] as Point, from: r.from, ago: r.ago }] as const])));
  }

  /** What has to be carried: a saved delivery, or one that is still being typed. */
  private async job(tenantId: string, q: BestRiderQuery, scope: BranchScope): Promise<{ branchId: string; start: Point | null; to: Point | null; missing: NotOnMap | null; today: string; day: string } | null> {
    const point = (a?: { latitude?: number | string | null; longitude?: number | string | null } | null): Point | null => (a?.latitude != null && a.longitude != null ? [Number(a.latitude), Number(a.longitude)] : null);
    const allowed = (id: string) => scope === 'all' || scope.includes(id);
    const [s] = q.shipmentId ? await this.db.query(`SELECT branch_id AS "branchId", pickup_address AS pickup, destination_address AS "to", expected_delivery_from::text AS day FROM shipments WHERE id = $1 AND tenant_id = $2`, [q.shipmentId, tenantId]) : [];
    if (q.shipmentId && (!s || !allowed(s.branchId))) throw ShipmentErrors.notFound();
    const [{ today }] = await this.db.query(`SELECT (now() AT TIME ZONE timezone)::date::text AS today FROM organisation_settings WHERE tenant_id = $1`, [tenantId]);
    const branchId: string | undefined = s?.branchId ?? q.branchId, asked: string = s ? s.day : q.date;
    if (!branchId || !allowed(branchId)) return null;
    const [b] = await this.db.query(`SELECT address FROM branches WHERE id = $1 AND tenant_id = $2`, [branchId, tenantId]);
    if (!b) return null;
    const from = point(s ? s.pickup : { latitude: q.fromLatitude, longitude: q.fromLongitude }), to = point(s ? s.to : { latitude: q.latitude, longitude: q.longitude });
    // A pickup that was typed but is not on the map is somewhere else than the branch: never measure from there.
    const elsewhere = !from && !!s?.pickup?.line1, start = from ?? (elsewhere ? null : point(b.address));
    return { branchId, start, to, missing: !to ? 'address' : elsewhere ? 'pickup' : !start ? 'branch' : null, today, day: asked && asked > today ? asked : today };
  }
}

const far = (km: number) => (km < 0.1 ? '100 m' : km < 1 ? `${Math.round(km * 10) * 100} m`.replace('1000 m', '1 km') : `${km.toLocaleString('en', { maximumFractionDigits: 1 })} km`);
const since = (minutes: number) => (minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`);
const capital = (x: string) => x[0].toUpperCase() + x.slice(1);
