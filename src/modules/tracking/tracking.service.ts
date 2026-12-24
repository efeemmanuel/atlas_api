/**
 * TrackingService: where every vehicle is, for the command centre.
 *
 *   record   saves the last place a shipment was seen (called from the driver's delivery link)
 *   map      one row per vehicle, plus goods on the road with a transport company, each with one state:
 *              failed    the delivery failed and the goods are still on the vehicle
 *              late      on the road and past its delivery date
 *              silent    on the road, and no position for SILENT_MINUTES
 *              on_road   on the road and seen lately
 *              loading   given to a shipment that hasn't left
 *              free      nothing to carry
 *              off       in the workshop or marked unavailable
 *
 * The arrival time is a rough guess: straight-line distance, plus a third for the road, at ROAD_KMH.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { BranchScope } from '../access/access.service';
import { Shipment, ShipmentStatus } from '../shipments/shipment.entity';
import { VehiclePosition } from './position.entity';

export const SILENT_MINUTES = 15;
const ROAD_KMH = 40;
const ROAD_FACTOR = 1.33;
/** The goods are on the vehicle and away from the warehouse. */
export const ON_ROAD = [ShipmentStatus.DISPATCHED, ShipmentStatus.IN_TRANSIT, ShipmentStatus.DELIVERY_FAILED];

export type MapState = 'failed' | 'late' | 'silent' | 'on_road' | 'loading' | 'free' | 'off';

/** What the caller may see besides the vehicles: null = not at all. */
export interface MapAccess {
  vehicles: BranchScope;
  shipments: BranchScope | null;
  drivers: BranchScope | null;
}

@Injectable()
export class TrackingService {
  constructor(private readonly dataSource: DataSource) {}

  async record(manager: EntityManager, shipment: Shipment, at: { latitude: number; longitude: number; accuracy?: number }) {
    await manager.upsert(
      VehiclePosition,
      {
        tenantId: shipment.tenantId,
        shipmentId: shipment.id,
        vehicleId: shipment.vehicleId,
        latitude: at.latitude,
        longitude: at.longitude,
        accuracyM: at.accuracy == null ? null : Math.round(at.accuracy),
        seenAt: new Date(),
      },
      ['shipmentId'],
    );
  }

  async map(tenantId: string, access: MapAccess, branchId?: string) {
    const rows: any[] = await this.dataSource.query(
      `WITH open AS (
         SELECT * FROM shipments WHERE tenant_id = $1 AND status IN ('assigned','ready','dispatched','in_transit','delivery_failed')
       ),
       carried AS (
         SELECT v.id AS vehicle_id, v.branch_id AS home, o.id AS shipment_id
           FROM vehicles v
           LEFT JOIN LATERAL (SELECT id FROM open WHERE vehicle_id = v.id ORDER BY dispatched_at DESC NULLS LAST, created_at LIMIT 1) o ON true
          WHERE v.tenant_id = $1 AND v.status <> 'retired' AND ($2::uuid[] IS NULL OR v.branch_id = ANY($2))
         UNION ALL
         SELECT NULL, branch_id, id FROM open
          WHERE vehicle_id IS NULL AND status IN ('dispatched','in_transit','delivery_failed') AND $3 AND ($4::uuid[] IS NULL OR branch_id = ANY($4))
       )
       SELECT c.home AS "branchId", v.id AS "vehicleId", v.registration_number AS registration, v.type, v.status AS "vehicleStatus", v.availability,
              s.id AS "shipmentId", s.number, s.status, s.branch_id AS "shipmentBranchId", s.provider_name AS provider, s.receiver_name AS receiver,
              s.expected_delivery_to::text AS "dueBy", (s.expected_delivery_to < $5::date) AS late,
              coalesce(l.name, nullif(concat_ws(', ', s.destination_address->>'line1', s.destination_address->>'city'), '')) AS destination,
              coalesce(l.latitude, (s.destination_address->>'latitude')::numeric)::float AS "toLat",
              coalesce(l.longitude, (s.destination_address->>'longitude')::numeric)::float AS "toLng",
              d.id AS "driverId", d.full_name AS driver, d.phone AS "driverPhone", d.branch_id AS "driverBranchId",
              p.latitude::float AS latitude, p.longitude::float AS longitude, p.accuracy_m AS "accuracyM", p.seen_at AS "seenAt"
         FROM carried c
         LEFT JOIN vehicles v ON v.id = c.vehicle_id
         LEFT JOIN shipments s ON s.id = c.shipment_id
         LEFT JOIN locations l ON l.id = s.destination_location_id AND l.tenant_id = $1
         LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = $1
         LEFT JOIN LATERAL (
           SELECT * FROM vehicle_positions x
            WHERE x.tenant_id = $1 AND (x.shipment_id = c.shipment_id OR (c.vehicle_id IS NOT NULL AND x.vehicle_id = c.vehicle_id))
            ORDER BY x.seen_at DESC LIMIT 1
         ) p ON true`,
      [tenantId, branches(access.vehicles, branchId), access.shipments !== null, branches(access.shipments ?? [], branchId), new Date().toISOString().slice(0, 10)],
    );
    return { silentAfterMinutes: SILENT_MINUTES, items: rows.map((r) => toItem(r, access)) };
  }
}

function toItem(r: any, access: MapAccess) {
  const seen = r.seenAt ? new Date(r.seenAt) : null;
  const minutes = seen ? (Date.now() - seen.getTime()) / 60_000 : null;
  const onRoad = ON_ROAD.includes(r.status);
  const state = stateOf(r, onRoad, minutes);
  const seesShipment = !!r.shipmentId && covers(access.shipments, r.shipmentBranchId);
  const seesDriver = !!r.driverId && covers(access.drivers, r.driverBranchId);
  const fresh = minutes !== null && minutes <= SILENT_MINUTES;
  const left = onRoad && fresh && r.toLat != null && r.toLng != null ? kmBetween(r.latitude, r.longitude, r.toLat, r.toLng) : null;
  return {
    id: r.vehicleId ?? r.shipmentId,
    branchId: r.branchId,
    state,
    vehicle: r.vehicleId ? { id: r.vehicleId, registrationNumber: r.registration, type: r.type } : null,
    position: seen ? { latitude: r.latitude, longitude: r.longitude, accuracyM: r.accuracyM, seenAt: seen } : null,
    driver: seesDriver ? { id: r.driverId, fullName: r.driver, phone: r.driverPhone } : null,
    shipment: seesShipment
      ? {
          id: r.shipmentId,
          number: r.number,
          status: r.status,
          provider: r.provider,
          receiver: r.receiver,
          dueBy: r.dueBy,
          late: !!r.late,
          destination: { name: r.destination, latitude: r.toLat, longitude: r.toLng },
          kmLeft: left === null ? null : Math.round(left * 10) / 10,
          minutesLeft: left === null ? null : Math.round(((left * ROAD_FACTOR) / ROAD_KMH) * 60),
        }
      : null,
  };
}

function stateOf(r: any, onRoad: boolean, minutes: number | null): MapState {
  if (r.status === ShipmentStatus.DELIVERY_FAILED) return 'failed';
  if (onRoad && r.late) return 'late';
  if (onRoad) return minutes === null || minutes > SILENT_MINUTES ? 'silent' : 'on_road';
  if (r.vehicleStatus === 'in_maintenance' || r.availability === 'unavailable') return 'off';
  return r.shipmentId ? 'loading' : 'free';
}

const covers = (scope: BranchScope | null, branchId: string) => scope === 'all' || !!scope?.includes(branchId);

/** null = every branch. A branch outside the scope gives an empty list, so nothing comes back. */
function branches(scope: BranchScope, branchId?: string): string[] | null {
  if (branchId) return covers(scope, branchId) ? [branchId] : [];
  return scope === 'all' ? null : scope;
}

/** Straight line over the earth's surface. */
export function kmBetween(lat1: number, lng1: number, lat2: number, lng2: number) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
