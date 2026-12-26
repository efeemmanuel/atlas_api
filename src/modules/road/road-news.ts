/** On the list of what needs attention; the road's own watch tells the office and the owners (road.service.ts). */
import { EntityManager } from 'typeorm';
import type { Shipment } from '../shipments/shipment.entity';

export const roadNews = (m: Pick<EntityManager, 'query'>, s: Pick<Shipment, 'id' | 'tenantId' | 'vehicleId' | 'driverId'>, kind: 'not_ready' | 'never_came', note: string) =>
  m.query(
    `INSERT INTO road_events (tenant_id, shipment_id, vehicle_id, driver_id, kind, note, started_at) VALUES ($1, $2, $3, $4, $5, $6, now())
     ON CONFLICT (shipment_id, kind, place_id) WHERE ended_at IS NULL DO UPDATE SET note = excluded.note, updated_at = now()`,
    [s.tenantId, s.id, s.vehicleId, s.driverId, kind, note.slice(0, 300)]);
