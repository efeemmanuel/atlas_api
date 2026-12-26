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

export interface BestRider { driverId: string; driver: string; vehicleId: string; vehicle: string; vehicleType: string; open: number; why: string[]; best: boolean }

const MOST = 8, SEEN_MINUTES = 30, NEAR_KM = 3;
/** Each delivery somebody still has to make holds this one up by so many minutes. */
const PER_OPEN = 5;
/** On the road and not seen lately: they still have to come back for it, from who knows where. */
const UNKNOWN_WAY = 20;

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

  async best(tenantId: string, q: BestRiderQuery, access: Map<string, BranchScope>, scope: BranchScope): Promise<BestRider[]> {
    if (!access.has('drivers.view') || !access.has('vehicles.view')) return [];
    const job = await this.job(tenantId, q, scope);
    if (!job) return [];
    const { branchId, start, to, today, day } = job, now = day <= today;
    const own = scope === 'all' ? null : scope;

    const [carrying, free, vehicles] = await Promise.all([
      this.db.query(
        `SELECT s.driver_id AS "driverId", d.full_name AS driver, s.vehicle_id AS "vehicleId", v.registration_number AS vehicle, v.type::text AS "vehicleType", count(*)::int AS open, bool_or(s.status IN ('dispatched','in_transit')) AS out,
                coalesce(json_agg(json_build_array((s.destination_address->>'latitude')::float8, (s.destination_address->>'longitude')::float8)) FILTER (WHERE s.destination_address->>'latitude' IS NOT NULL AND s.status <> 'delivery_failed'), '[]') AS stops
           FROM shipments s JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = $1 JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = $1
          WHERE s.tenant_id = $1 AND s.status IN ('assigned','ready','dispatched','in_transit','delivery_failed') AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND (d.branch_id = $3 OR s.branch_id = $3) AND s.id IS DISTINCT FROM $4
          GROUP BY 1, 2, 3, 4, 5 ORDER BY 2 LIMIT 60`, [tenantId, own, branchId, q.shipmentId ?? null]),
      this.db.query(
        `SELECT x.id AS "driverId", x.full_name AS driver FROM drivers x WHERE x.tenant_id = $1 AND x.branch_id = $2 AND x.status = 'active' AND x.availability::text = 'available' AND x.licence_expires_at >= $3::date
            AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.tenant_id = $1 AND s.driver_id = x.id AND s.status IN ('assigned','ready','dispatched','in_transit','delivery_failed') AND s.id IS DISTINCT FROM $4) ORDER BY x.full_name LIMIT 60`, [tenantId, branchId, day, q.shipmentId ?? null]),
      this.vehicles.assignable(tenantId, { branchId, date: day, limit: 100 }, scope),
    ]);
    const busy = new Set(carrying.map((c: { vehicleId: string }) => c.vehicleId)), left = vehicles.filter((v) => !busy.has(v.id));
    const spare = left.find((v) => !v.assignedDriverId);
    const people: (Omit<BestRider, 'why' | 'best'> & { out: boolean; stops: Point[] })[] = [...carrying, ...free.flatMap((d: { driverId: string; driver: string }) => {
      const v = left.find((x) => x.assignedDriverId === d.driverId) ?? spare;
      return v ? [{ ...d, vehicleId: v.id, vehicle: v.registrationNumber, vehicleType: v.type, open: 0, out: false, stops: [] }] : [];
    })];
    if (!people.length) return [];

    const ids = people.map((p) => p.driverId);
    const [past, seen, done] = await Promise.all([
      to ? pastDrops(this.db, tenantId, ids) : new Map<string, Point[]>(),
      now ? this.db.query(`SELECT DISTINCT ON (s.driver_id) s.driver_id AS id, p.latitude::float8 AS lat, p.longitude::float8 AS lng, floor(extract(epoch FROM now() - p.seen_at) / 60)::int AS ago FROM vehicle_positions p JOIN shipments s ON s.id = p.shipment_id AND s.tenant_id = $1
        WHERE p.tenant_id = $1 AND s.driver_id = ANY($2) AND p.source = 'driver' AND p.seen_at > now() - interval '${SEEN_MINUTES} minutes' ORDER BY s.driver_id, p.seen_at DESC`, [tenantId, ids]) : [],
      now ? this.db.query(`SELECT driver_id AS id, count(*)::int AS n FROM shipments s JOIN organisation_settings o ON o.tenant_id = s.tenant_id WHERE s.tenant_id = $1 AND s.driver_id = ANY($2) AND s.status = 'delivered' AND (s.delivered_at AT TIME ZONE o.timezone)::date = $3::date GROUP BY 1`, [tenantId, ids, today]) : [],
    ]);

    const ranked = people.map((p) => {
      const at = seen.find((x: { id: string }) => x.id === p.driverId) as { lat: number; lng: number; ago: number } | undefined, delivered: number = done.find((x: { id: string }) => x.id === p.driverId)?.n ?? 0;
      const way = at && start ? leg([at.lat, at.lng], start) : null;
      const near = to && p.stops.length ? p.stops.map((s) => leg(s, to)).sort((a, b) => a.km - b.km)[0] : null, direct = start && to ? leg(start, to).minutes : 0;
      const knows = to ? timesNear(past.get(p.driverId), [to]) : 0;
      // The extra driving, there and back. Somebody who goes near it anyway only makes a small turn; who is out already first has to come for it.
      const minutes = (p.out ? way?.minutes ?? UNKNOWN_WAY : p.open ? 0 : way?.minutes ?? 0) + 2 * (near ? Math.min(near.minutes, direct || near.minutes) : direct) + p.open * PER_OPEN + delivered - Math.min(knows, 5);
      const why = [
        p.out ? `On the road, ${p.open} still to do` : p.open ? `Has ${p.open} and has not left yet` : now ? 'Free now' : 'Nothing else to carry',
        ...(near && near.km <= NEAR_KM ? [`${p.open === 1 ? 'Its place is' : 'One of them is'} ${far(near.km)} from there`] : []),
        ...(way ? [`${far(way.km)} from the pickup, ${at!.ago < 1 ? 'seen just now' : `seen ${at!.ago} min ago`}`] : []),
        ...(knows >= 3 ? [`Delivered near there ${knows} times`] : []),
        ...(delivered && !p.open ? [`${delivered} delivered today`] : []),
      ];
      const { driverId, driver, vehicleId, vehicle, vehicleType, open } = p;
      return { minutes, row: { driverId, driver, vehicleId, vehicle, vehicleType, open, why } };
    }).sort((a, b) => a.minutes - b.minutes || a.row.driver.localeCompare(b.row.driver));
    return ranked.slice(0, MOST).map(({ row }, i) => ({ ...row, best: i === 0 && ranked.length > 1 }));
  }

  /** What has to be carried: a saved delivery, or one that is still being typed. */
  private async job(tenantId: string, q: BestRiderQuery, scope: BranchScope): Promise<{ branchId: string; start: Point | null; to: Point | null; today: string; day: string } | null> {
    const point = (a?: { latitude?: number | string | null; longitude?: number | string | null } | null): Point | null => (a?.latitude != null && a.longitude != null ? [Number(a.latitude), Number(a.longitude)] : null);
    const allowed = (id: string) => scope === 'all' || scope.includes(id);
    const [s] = q.shipmentId ? await this.db.query(`SELECT branch_id AS "branchId", pickup_address AS pickup, destination_address AS "to", expected_delivery_from::text AS day FROM shipments WHERE id = $1 AND tenant_id = $2`, [q.shipmentId, tenantId]) : [];
    if (q.shipmentId && (!s || !allowed(s.branchId))) throw ShipmentErrors.notFound();
    const [{ today }] = await this.db.query(`SELECT (now() AT TIME ZONE timezone)::date::text AS today FROM organisation_settings WHERE tenant_id = $1`, [tenantId]);
    const branchId: string | undefined = s?.branchId ?? q.branchId, asked: string = s ? s.day : q.date;
    if (!branchId || !allowed(branchId)) return null;
    const [b] = await this.db.query(`SELECT address FROM branches WHERE id = $1 AND tenant_id = $2`, [branchId, tenantId]);
    if (!b) return null;
    return { branchId, start: point(s ? s.pickup : { latitude: q.fromLatitude, longitude: q.fromLongitude }) ?? point(b.address), to: point(s ? s.to : { latitude: q.latitude, longitude: q.longitude }), today, day: asked && asked > today ? asked : today };
  }
}

const far = (km: number) => (km < 1 ? `about ${Math.max(100, Math.round(km * 10) * 100)} m` : `about ${km.toLocaleString('en', { maximumFractionDigits: 1 })} km`);
