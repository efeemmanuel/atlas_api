/**
 * Which places a load is at: the business's zones, its warehouses, and the customer it goes to. Called with every position, so a visit
 * has the minute it began and ended. A plain function: tracking calls it inside its own transaction.
 */
import { EntityManager } from 'typeorm';
import type { Shipment } from '../shipments/shipment.entity';

/** How close counts as being there, for places without a size of their own. */
export const NEAR_M = 300;
/** Leaving takes a bit more than arriving, so a phone that wanders at the edge doesn't come and go. */
const AWAY = 1.2;
export interface At { latitude: number; longitude: number }
interface Place { id: string; kind: 'zone' | 'warehouse' | 'customer'; name: string; danger: boolean; tell: string; lat: number; lng: number; radius: number }

/** Metres from a place to the straight line between two positions. Flat is good enough over a few kilometres. */
export function metresToWay(p: { lat: number; lng: number }, a: At, b: At) {
  const k = Math.cos((p.lat * Math.PI) / 180);
  const at = (x: At) => [(x.longitude - p.lng) * 111_320 * k, (x.latitude - p.lat) * 111_320];
  const [ax, ay] = at(a), [bx, by] = at(b);
  const [dx, dy] = [bx - ax, by - ay];
  const long = dx * dx + dy * dy;
  const t = long ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / long)) : 0;
  return Math.hypot(ax + dx * t, ay + dy * t);
}

/** `before`: the last position, when it is only minutes old. What lies between is passed through, also at 100 km an hour. */
export async function noteVisits(m: EntityManager, s: Pick<Shipment, 'id' | 'tenantId' | 'branchId' | 'vehicleId' | 'driverId'>, before: At | null, now: At) {
  const open: { id: string; placeId: string; lat: number | null; lng: number | null; radius: number | null }[] = await m.query(
    `SELECT id, place_id AS "placeId" FROM road_events WHERE shipment_id = $1 AND kind = 'visit' AND ended_at IS NULL`, [s.id]);
  const from = before ?? now;
  // Only what is close enough to matter; a zone is 20 km at most.
  const box = [Math.min(from.latitude, now.latitude) - 0.25, Math.max(from.latitude, now.latitude) + 0.25, Math.min(from.longitude, now.longitude) - 0.25, Math.max(from.longitude, now.longitude) + 0.25];
  const places: Place[] = await m.query(
    `SELECT * FROM (
       SELECT id, 'zone' AS kind, name, danger, tell, latitude::float AS lat, longitude::float AS lng, radius_m AS radius FROM map_zones WHERE tenant_id = $1 AND (branch_id IS NULL OR branch_id = $2)
       UNION ALL
       SELECT id, 'warehouse', name, false, CASE WHEN id = (SELECT destination_location_id FROM shipments WHERE id = $3) THEN 'enter' ELSE 'none' END, latitude::float, longitude::float, ${NEAR_M} FROM locations WHERE tenant_id = $1 AND latitude IS NOT NULL AND longitude IS NOT NULL
       UNION ALL
       SELECT id, 'customer', coalesce(receiver_name, destination_address->>'line1', 'The customer'), false, 'enter', (destination_address->>'latitude')::float, (destination_address->>'longitude')::float, ${NEAR_M}
         FROM shipments WHERE id = $3 AND tenant_id = $1 AND destination_location_id IS NULL AND destination_address->>'latitude' IS NOT NULL AND destination_address->>'longitude' IS NOT NULL
     ) p WHERE p.lat BETWEEN $4 AND $5 AND p.lng BETWEEN $6 AND $7`,
    [s.tenantId, s.branchId, s.id, ...box],
  );
  const far = (p: Place, x: At) => metresToWay(p, x, x);
  // Far away, removed, or beyond the edge: it left.
  const left = open.filter((o) => { const p = places.find((x) => x.id === o.placeId); return !p || far(p, now) > p.radius * AWAY; });
  if (left.length) await m.query(`UPDATE road_events SET ended_at = now(), updated_at = now() WHERE id = ANY($1::uuid[])`, [left.map((o) => o.id)]);
  for (const p of places) {
    if (open.some((o) => o.placeId === p.id)) continue;
    const inside = far(p, now) <= p.radius;
    const through = !inside && far(p, from) > p.radius && metresToWay(p, from, now) <= p.radius;
    if (!inside && !through) continue;
    await m.query(
      `INSERT INTO road_events (tenant_id, shipment_id, vehicle_id, driver_id, kind, place_id, place_kind, place, danger, tell, latitude, longitude, started_at, ended_at)
       VALUES ($1, $2, $3, $4, 'visit', $5, $6, $7, $8, $9, $10, $11, now(), CASE WHEN $12 THEN now() END) ON CONFLICT DO NOTHING`,
      [s.tenantId, s.id, s.vehicleId, s.driverId, p.id, p.kind, p.name.slice(0, 200), p.danger, p.danger && p.tell === 'none' ? 'enter' : p.tell, now.latitude, now.longitude, through],
    );
  }
}
