/** On the list of what needs attention; the road's own watch tells the office and the owners (road.service.ts). */
import { EntityManager } from 'typeorm';
import type { Shipment } from '../shipments/shipment.entity';

export const roadNews = (m: Pick<EntityManager, 'query'>, s: Pick<Shipment, 'id' | 'tenantId' | 'vehicleId' | 'driverId'>, kind: 'not_ready' | 'never_came' | 'no_code', note: string, at: { latitude?: number | null; longitude?: number | null } = {}) =>
  m.query(
    `INSERT INTO road_events (tenant_id, shipment_id, vehicle_id, driver_id, kind, note, latitude, longitude, started_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
     ON CONFLICT (shipment_id, kind, place_id) WHERE ended_at IS NULL DO UPDATE SET note = excluded.note, updated_at = now()`,
    [s.tenantId, s.id, s.vehicleId, s.driverId, kind, note.slice(0, 300), at.latitude ?? null, at.longitude ?? null]);
