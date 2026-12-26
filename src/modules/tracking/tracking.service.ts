/**
 * TrackingService: where every vehicle is, for the command centre.
 *
 *   record   saves the last place a shipment was seen (called from the driver's delivery link)
 *   trail    where the vehicles went on one day, for the replay
 *   map      one row per vehicle, plus goods on the road with a transport company, each with one state:
 *              sos       the driver pressed SOS and nobody handled it yet
 *              problem   the driver reported a breakdown or an accident, and nobody handled it yet
 *              failed    the delivery failed and the goods are still on the vehicle
 *              late      on the road and past its delivery date (a bus: half an hour past when it should have been there)
 *              stopped   on the road, and in the same place for STOPPED_MINUTES
 *              silent    on the road, and no position for SILENT_MINUTES
 *              on_road   on the road and seen lately
 *              loading   given to a shipment that hasn't left, or a bus that is boarding
 *              free      nothing to carry
 *              off       in the workshop or marked unavailable
 *
 * The arrival time comes from ArrivalsService when the traffic service answered lately. Otherwise it is a rough guess:
 * straight-line distance, plus a third for the road, at ROAD_KMH.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, LessThan } from 'typeorm';
import { BranchScope } from '../access/access.service';
import { Shipment, ShipmentStatus } from '../shipments/shipment.entity';
import { ShipmentArrival, VehiclePosition, VehicleTrail } from './position.entity';
import { noteVisits } from '../road/visits';
import { snapToRoad } from './snap';

export const SILENT_MINUTES = 15;
export const STOPPED_MINUTES = 30;
/** Phones wander a little while standing still. */
const REST_METRES = 150;
const TRAIL_METRES = 50;
/** Shorter moves say nothing about direction: phones wander. */
const TURN_METRES = 15;
const TRAIL_MINUTES = 5;
export const TRAIL_DAYS = 30;
const ROAD_KMH = 40;
const ROAD_FACTOR = 1.33;
/** The goods are on the vehicle and away from the warehouse. */
export const ON_ROAD = [ShipmentStatus.DISPATCHED, ShipmentStatus.IN_TRANSIT, ShipmentStatus.DELIVERY_FAILED];

export type MapState = 'sos' | 'problem' | 'failed' | 'late' | 'stopped' | 'silent' | 'on_road' | 'loading' | 'free' | 'off';

/** What the caller may see besides the vehicles: null = not at all. */
export interface MapAccess {
  vehicles: BranchScope;
  shipments: BranchScope | null;
  drivers: BranchScope | null;
  /** Trips with passengers. Left out: the business has none, so nothing is asked. */
  trips?: BranchScope | null;
}
/** What moves: a shipment, or a bus trip with its own id. */
export type Moving = Pick<Shipment, 'id' | 'tenantId' | 'vehicleId' | 'branchId' | 'driverId'>;

@Injectable()
export class TrackingService {
  constructor(private readonly dataSource: DataSource) {}

  /** `visits` false: zones and warehouses are not noted (a bus trip has no road story). */
  async record(manager: EntityManager, shipment: Moving, at: { latitude: number; longitude: number; accuracy?: number; heading?: number }, source: VehiclePosition['source'] = 'driver', visits = true) {
    const now = new Date();
    const { tenantId, id: shipmentId, vehicleId } = shipment;
    // Close to the planned road: shown on it. The phone's own reading is kept beside it.
    const road = (await manager.findOne(ShipmentArrival, { where: { shipmentId }, select: { shipmentId: true, route: true } }))?.route;
    const snap = snapToRoad(road, [at.latitude, at.longitude], at.accuracy);
    const [latitude, longitude] = snap.point;
    const before = await manager.findOneBy(VehiclePosition, { shipmentId });
    const resting = before?.restSince && kmBetween(before.restLatitude!, before.restLongitude!, latitude, longitude) * 1000 < REST_METRES;
    const moved = before ? kmBetween(before.latitude, before.longitude, latitude, longitude) * 1000 : 0;
    // The phone knows its direction only while it moves; else work it out from the last two places.
    const heading = at.heading ?? (snap.snapped && moved >= TURN_METRES ? snap.bearing : null) ?? (moved >= TURN_METRES ? bearing(before!.latitude, before!.longitude, latitude, longitude) : (before?.heading ?? null));
    await manager.upsert(
      VehiclePosition,
      {
        tenantId,
        shipmentId,
        vehicleId,
        latitude,
        longitude,
        accuracyM: at.accuracy == null ? null : Math.round(at.accuracy),
        heading: heading === null ? null : Math.round(heading) % 360,
        seenAt: now,
        source,
        restLatitude: resting ? before.restLatitude : latitude,
        restLongitude: resting ? before.restLongitude : longitude,
        restSince: resting ? before.restSince : now,
        rawLatitude: at.latitude,
        rawLongitude: at.longitude,
        snapped: snap.snapped,
      },
      ['shipmentId'],
    );
    // A gap of minutes: nobody knows which way it went, so nothing in between is counted as passed.
    if (visits) await noteVisits(manager, shipment, before && now.getTime() - before.seenAt.getTime() < TRAIL_MINUTES * 60_000 ? before : null, { latitude, longitude });

    const last = await manager.findOne(VehicleTrail, { where: { shipmentId }, order: { seenAt: 'DESC' } });
    if (last && now.getTime() - last.seenAt.getTime() < TRAIL_MINUTES * 60_000 && kmBetween(last.latitude, last.longitude, latitude, longitude) * 1000 < TRAIL_METRES) return;
    await manager.insert(VehicleTrail, { tenantId, shipmentId, vehicleId, latitude, longitude, seenAt: now });
    await manager.delete(VehicleTrail, { tenantId, seenAt: LessThan(new Date(now.getTime() - TRAIL_DAYS * 86_400_000)) });
  }

  /** Where each vehicle went on one day (the business's own day), at most one point a minute. Times are epoch seconds, to keep it small. */
  async trail(tenantId: string, scope: BranchScope, day: string, timezone: string, branchId?: string) {
    const rows: { id: string; registration: string; type: string; lat: number; lng: number; at: number }[] = await this.dataSource.query(
      `SELECT DISTINCT ON (v.registration_number, v.id, date_trunc('minute', t.seen_at))
              v.id, v.registration_number AS registration, v.type, t.latitude::float AS lat, t.longitude::float AS lng, extract(epoch FROM t.seen_at)::int AS at
         FROM vehicle_trail t JOIN vehicles v ON v.id = t.vehicle_id AND v.tenant_id = $1
        WHERE t.tenant_id = $1 AND ($2::uuid[] IS NULL OR v.branch_id = ANY($2))
          AND t.seen_at >= ($3::date::timestamp AT TIME ZONE $4) AND t.seen_at < (($3::date + 1)::timestamp AT TIME ZONE $4)
        ORDER BY v.registration_number, v.id, date_trunc('minute', t.seen_at), t.seen_at`,
      [tenantId, branches(scope, branchId), day, timezone],
    );
    const vehicles = new Map<string, { id: string; registrationNumber: string; type: string; points: [at: number, latitude: number, longitude: number][] }>();
    for (const r of rows) {
      if (!vehicles.has(r.id)) vehicles.set(r.id, { id: r.id, registrationNumber: r.registration, type: r.type, points: [] });
      vehicles.get(r.id)!.points.push([r.at, r.lat, r.lng]);
    }
    return { day, items: [...vehicles.values()] };
  }

  /** What a picked vehicle carries and the road it takes. Null when the shipment isn't theirs to see. */
  async trip(tenantId: string, scope: BranchScope, shipmentId: string) {
    const [row] = await this.dataSource.query(
      `SELECT a.route, a.traffic_minutes AS "trafficMinutes", a.checked_at AS "checkedAt",
              -- The road already driven on this delivery, from the trail (on the road, once snapped).
              (SELECT json_agg(json_build_array(t.latitude::float, t.longitude::float) ORDER BY t.seen_at)
                 FROM vehicle_trail t WHERE t.tenant_id = $1 AND t.shipment_id = s.id AND t.seen_at >= coalesce(s.dispatched_at, s.created_at)) AS driven,
              coalesce((SELECT json_agg(json_build_object('name', coalesce(p.name, l.description), 'quantity', coalesce(l.quantity_loaded, l.quantity_planned)::float, 'unit', p.unit_code) ORDER BY l.line_number)
                          FROM shipment_lines l LEFT JOIN products p ON p.id = l.product_id AND p.tenant_id = $1 WHERE l.shipment_id = s.id AND l.tenant_id = $1), '[]') AS goods
         FROM shipments s LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.source = 'traffic' AND a.checked_at > now() - interval '20 minutes' AND s.status IN ('dispatched','in_transit')
        WHERE s.tenant_id = $1 AND s.id = $2 AND ($3::uuid[] IS NULL OR s.branch_id = ANY($3))`,
      [tenantId, shipmentId, branches(scope)],
    );
    return row ?? null;
  }

  async map(tenantId: string, access: MapAccess, branchId?: string) {
    const rows: any[] = await this.dataSource.query(
      `WITH open AS (
         SELECT * FROM shipments WHERE tenant_id = $1 AND status IN ('assigned','ready','dispatched','in_transit','delivery_failed')
       ),
       carried AS (
         SELECT v.id AS vehicle_id, v.branch_id AS home, o.id AS shipment_id
           FROM vehicles v
           LEFT JOIN LATERAL (SELECT id FROM open WHERE vehicle_id = v.id ORDER BY (status NOT IN ('assigned','ready')) DESC, route_stop NULLS LAST, dispatched_at DESC NULLS LAST, created_at LIMIT 1) o ON true
          WHERE v.tenant_id = $1 AND v.status <> 'retired' AND ($2::uuid[] IS NULL OR v.branch_id = ANY($2))
         UNION ALL
         SELECT NULL, branch_id, id FROM open
          WHERE vehicle_id IS NULL AND status IN ('dispatched','in_transit','delivery_failed') AND $3 AND ($4::uuid[] IS NULL OR branch_id = ANY($4))
       )
       SELECT c.home AS "branchId", v.id AS "vehicleId", v.registration_number AS registration, v.type, v.status AS "vehicleStatus", v.availability,
              s.id AS "shipmentId", s.number, s.status, s.branch_id AS "shipmentBranchId", s.provider_name AS provider, s.truck_plate AS "truckPlate", s.truck_type AS "truckType", s.truck_driver AS "truckDriver", s.truck_driver_phone AS "truckDriverPhone", s.receiver_name AS receiver,
              s.expected_delivery_to::text AS "dueBy", (s.expected_delivery_to < $5::date) AS late,
              coalesce(l.name, nullif(concat_ws(', ', s.destination_address->>'line1', s.destination_address->>'city'), '')) AS destination,
              coalesce(l.latitude, (s.destination_address->>'latitude')::numeric)::float AS "toLat",
              coalesce(l.longitude, (s.destination_address->>'longitude')::numeric)::float AS "toLng",
              d.id AS "driverId", d.full_name AS driver, d.phone AS "driverPhone", d.branch_id AS "driverBranchId",
              p.latitude::float AS latitude, p.longitude::float AS longitude, p.accuracy_m AS "accuracyM", p.heading, p.seen_at AS "seenAt", p.rest_since AS "restSince",
              a.arrives_at AS "arrivesAt", a.km_left AS "kmLeft", a.traffic_minutes AS "trafficMinutes",
              EXISTS (SELECT 1 FROM road_events e JOIN open x ON x.id = e.shipment_id WHERE e.tenant_id = $1 AND e.kind = 'sos' AND e.ended_at IS NULL AND (e.shipment_id = s.id OR x.vehicle_id = v.id)) AS sos,
              EXISTS (SELECT 1 FROM road_events e WHERE e.tenant_id = $1 AND e.shipment_id = s.id AND e.kind IN ('breakdown','accident') AND e.ended_at IS NULL AND e.handled_at IS NULL) AS problem,
              (SELECT e.place FROM road_events e WHERE e.shipment_id = s.id AND e.kind = 'visit' AND e.ended_at IS NULL ORDER BY e.danger DESC, e.started_at DESC LIMIT 1) AS "isAt"
         FROM carried c
         LEFT JOIN vehicles v ON v.id = c.vehicle_id
         LEFT JOIN shipments s ON s.id = c.shipment_id
         LEFT JOIN locations l ON l.id = s.destination_location_id AND l.tenant_id = $1
         LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = $1
         LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.source = 'traffic' AND a.checked_at > now() - interval '20 minutes'
         LEFT JOIN LATERAL (
           SELECT * FROM vehicle_positions x
            WHERE x.tenant_id = $1 AND (x.shipment_id = c.shipment_id OR (c.vehicle_id IS NOT NULL AND x.vehicle_id = c.vehicle_id))
            ORDER BY x.seen_at DESC LIMIT 1
         ) p ON true`,
      [tenantId, branches(access.vehicles, branchId), access.shipments !== null, branches(access.shipments ?? [], branchId), new Date().toISOString().slice(0, 10)],
    );
    const buses = access.trips === undefined ? null : await this.buses(tenantId);
    return { silentAfterMinutes: SILENT_MINUTES, stoppedAfterMinutes: STOPPED_MINUTES, items: rows.map((r) => toItem(r, access, buses?.get(r.vehicleId))) };
  }

  /** Buses that are boarding or on the way, by vehicle. */
  private async buses(tenantId: string): Promise<Map<string, BusNow>> {
    const rows: BusNow[] = await this.dataSource.query(
      `SELECT DISTINCT ON (t.vehicle_id) t.vehicle_id AS "vehicleId", t.id, t.number, t.status, t.branch_id AS "branchId", t.to_branch_id AS "toBranchId", t.minutes, b.name || ', ' || b.city AS destination, b.latitude::float AS "toLat", b.longitude::float AS "toLng",
              a.latitude::float AS "fromLat", a.longitude::float AS "fromLng", t.departs_at + t.minutes * interval '1 minute' AS "dueAt", now() > t.departs_at + (t.minutes + ${BUS_LATE_MINUTES}) * interval '1 minute' AS late,
              (SELECT count(*)::int FROM bus_tickets k WHERE k.trip_id = t.id AND k.status = 'boarded') AS passengers, d.id AS "driverId", d.full_name AS driver, d.phone AS "driverPhone", d.branch_id AS "driverBranchId",
              x.arrives_at AS "arrivesAt", x.km_left AS "kmLeft", x.source,
              EXISTS (SELECT 1 FROM road_events e WHERE e.tenant_id = $1 AND e.shipment_id = t.id AND e.kind = 'sos' AND e.ended_at IS NULL) AS sos,
              EXISTS (SELECT 1 FROM road_events e WHERE e.tenant_id = $1 AND e.shipment_id = t.id AND e.kind IN ('breakdown','accident') AND e.ended_at IS NULL) AS problem
         FROM bus_trips t JOIN bus_lines l ON l.id = t.line_id JOIN terminals a ON a.id = l.from_id JOIN terminals b ON b.id = l.to_id
         LEFT JOIN drivers d ON d.id = t.driver_id AND d.tenant_id = $1 LEFT JOIN shipment_arrivals x ON x.shipment_id = t.id AND x.checked_at > now() - interval '20 minutes'
        WHERE t.tenant_id = $1 AND t.vehicle_id IS NOT NULL AND t.status IN ('boarding','departed') ORDER BY t.vehicle_id, (t.status = 'departed') DESC, t.departs_at`,
      [tenantId],
    );
    return new Map(rows.map((r) => [r.vehicleId, r]));
  }
}

interface BusNow {
  vehicleId: string; id: string; number: string; status: 'boarding' | 'departed'; branchId: string; toBranchId: string; minutes: number; destination: string; toLat: number | null; toLng: number | null; fromLat: number | null; fromLng: number | null;
  dueAt: Date; late: boolean; passengers: number; driverId: string | null; driver: string; driverPhone: string; driverBranchId: string; arrivesAt: Date | null; kmLeft: number | null; source: 'traffic' | 'guess' | null; sos: boolean; problem: boolean;
}

/** A bus on the way comes before a load it only waits for; one that is boarding comes after. */
function toItem(r: any, access: MapAccess, bus?: BusNow) {
  return bus && (bus.status === 'departed' || !r.shipmentId) ? busItem(r, bus, access) : loadItem(r, access);
}

function busItem(r: any, b: BusNow, access: MapAccess) {
  const seen = r.seenAt ? new Date(r.seenAt) : null;
  const minutes = seen ? (Date.now() - seen.getTime()) / 60_000 : null;
  const away = b.status === 'departed';
  const silent = minutes === null || minutes > SILENT_MINUTES;
  const still = !silent && !!r.restSince && Date.now() - new Date(r.restSince).getTime() >= STOPPED_MINUTES * 60_000;
  const state: MapState = r.sos || b.sos ? 'sos' : b.problem ? 'problem' : !away ? 'loading' : b.late ? 'late' : silent ? 'silent' : still ? 'stopped' : 'on_road';
  const km = away && !silent && b.toLat != null && b.toLng != null ? kmBetween(r.latitude, r.longitude, b.toLat, b.toLng) : null;
  const known = km !== null && b.arrivesAt ? Math.max(0, Math.round((new Date(b.arrivesAt).getTime() - Date.now()) / 60_000)) : null;
  const minutesLeft = km === null ? null : (known ?? busMinutes(b.minutes, km, wayOf(b)));
  return {
    id: r.vehicleId as string,
    branchId: r.branchId,
    state,
    vehicle: { id: r.vehicleId, registrationNumber: r.registration, type: r.type },
    stoppedSince: state === 'stopped' ? new Date(r.restSince) : null,
    position: seen ? { latitude: r.latitude, longitude: r.longitude, accuracyM: r.accuracyM, heading: r.heading, seenAt: seen } : null,
    driver: b.driverId && covers(access.drivers, b.driverBranchId) ? { id: b.driverId, fullName: b.driver, phone: b.driverPhone } : null,
    shipment: null,
    /** Both ends of a trip may see it. */
    trip: access.trips && (covers(access.trips, b.branchId) || covers(access.trips, b.toBranchId))
      ? {
          id: b.id, number: b.number, status: b.status, passengers: b.passengers, dueAt: b.dueAt, late: away && b.late, destination: { name: b.destination, latitude: b.toLat, longitude: b.toLng },
          kmLeft: km === null ? null : Math.round((known !== null ? b.kmLeft! : km) * 10) / 10, minutesLeft, arrivesAt: minutesLeft === null ? null : new Date(Date.now() + minutesLeft * 60_000), traffic: known !== null && b.source === 'traffic',
        }
      : null,
  };
}

function loadItem(r: any, access: MapAccess) {
  const seen = r.seenAt ? new Date(r.seenAt) : null;
  const minutes = seen ? (Date.now() - seen.getTime()) / 60_000 : null;
  const onRoad = ON_ROAD.includes(r.status);
  const state = stateOf(r, onRoad, minutes);
  const seesShipment = !!r.shipmentId && covers(access.shipments, r.shipmentBranchId);
  const seesDriver = !!r.driverId && covers(access.drivers, r.driverBranchId);
  const fresh = minutes !== null && minutes <= SILENT_MINUTES;
  const left: number | null = onRoad && fresh && r.toLat != null && r.toLng != null ? kmBetween(r.latitude, r.longitude, r.toLat, r.toLng) : null;
  const minutesLeft = left === null ? null : r.arrivesAt ? Math.max(0, Math.round((new Date(r.arrivesAt).getTime() - Date.now()) / 60_000)) : guessMinutes(left);
  return {
    id: r.vehicleId ?? r.shipmentId,
    branchId: r.branchId,
    state,
    vehicle: r.vehicleId ? { id: r.vehicleId, registrationNumber: r.registration, type: r.type } : null,
    /** Since when it has been standing still; null while it moves or when nothing was heard lately. */
    stoppedSince: state === 'stopped' ? new Date(r.restSince) : null,
    position: seen ? { latitude: r.latitude, longitude: r.longitude, accuracyM: r.accuracyM, heading: r.heading, seenAt: seen } : null,
    driver: seesDriver ? { id: r.driverId, fullName: r.driver, phone: r.driverPhone } : null,
    shipment: seesShipment
      ? {
          id: r.shipmentId,
          number: r.number,
          status: r.status,
          provider: r.provider,
          /** A rented truck: whose name and number to call. */
          truck: r.truckPlate || r.truckDriver ? { plate: r.truckPlate, type: r.truckType, driver: r.truckDriver, truckDriverPhone: r.truckDriverPhone } : null,
          receiver: r.receiver,
          /** The zone, warehouse or customer it is at right now. */
          isAt: r.isAt,
          dueBy: r.dueBy,
          late: !!r.late,
          destination: { name: r.destination, latitude: r.toLat, longitude: r.toLng },
          kmLeft: left === null ? null : Math.round((r.arrivesAt ? r.kmLeft : left) * 10) / 10,
          minutesLeft,
          arrivesAt: minutesLeft === null ? null : new Date(Date.now() + minutesLeft * 60_000),
          /** Counts the traffic right now; without it the time is a rough guess. */
          traffic: left !== null && !!r.arrivesAt,
        }
      : null,
    trip: null,
  };
}

function stateOf(r: any, onRoad: boolean, minutes: number | null): MapState {
  if (r.sos) return 'sos';
  if (r.problem) return 'problem';
  if (r.status === ShipmentStatus.DELIVERY_FAILED) return 'failed';
  if (onRoad && r.late) return 'late';
  if (onRoad) {
    if (minutes === null || minutes > SILENT_MINUTES) return 'silent';
    return r.restSince && Date.now() - new Date(r.restSince).getTime() >= STOPPED_MINUTES * 60_000 ? 'stopped' : 'on_road';
  }
  if (r.vehicleStatus === 'in_maintenance' || r.availability === 'unavailable') return 'off';
  return r.shipmentId ? 'loading' : 'free';
}

const covers = (scope: BranchScope | null, branchId: string) => scope === 'all' || !!scope?.includes(branchId);

/** null = every branch. A branch outside the scope gives an empty list, so nothing comes back. */
function branches(scope: BranchScope, branchId?: string): string[] | null {
  if (branchId) return covers(scope, branchId) ? [branchId] : [];
  return scope === 'all' ? null : scope;
}

/** This long after it should have been there, a bus counts as late. */
export const BUS_LATE_MINUTES = 30;
/** The whole way of a bus route in a straight line, when both terminals have a pin. */
export const wayOf = (t: { fromLat: number | null; fromLng: number | null; toLat: number | null; toLng: number | null }) =>
  t.fromLat != null && t.fromLng != null && t.toLat != null && t.toLng != null ? kmBetween(t.fromLat, t.fromLng, t.toLat, t.toLng) : null;
/** A bus route has a usual time, so what is left of it is a better guess than any speed: half the way, half the time. */
export const busMinutes = (usual: number, kmLeft: number, whole: number | null) => (whole && whole > 1 ? Math.round(usual * Math.min(1.5, kmLeft / whole)) : guessMinutes(kmLeft));
export const guessMinutes = (km: number) => Math.round(((km * ROAD_FACTOR) / ROAD_KMH) * 60);

/** The way from one place to another, in degrees from north. */
export function bearing(lat1: number, lng1: number, lat2: number, lng2: number) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(rad(lng2 - lng1)) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lng2 - lng1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Straight line over the earth's surface. */
export function kmBetween(lat1: number, lng1: number, lat2: number, lng2: number) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
