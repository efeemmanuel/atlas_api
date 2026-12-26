/** Who is out right now with which vehicle, and for which clients: worked out from the shipments and passenger trips on the road, never stored. Shared by the vehicle and driver lists. */
import { DataSource } from 'typeorm';

export interface OutNow {
  driver: { id: string; name: string } | null;
  vehicle: { id: string; registration: string; type: string } | null;
  deliveries: number;
  /** Who they are carrying for. Empty: nobody was written down. */
  clients: string[];
  /** On the way with passengers instead. */
  trip?: { id: string; number: string; to: string; passengers: number };
}

/** Null where this person may not see it: the caller says who they are. */
export async function withNow<T extends { id: string }>(db: DataSource, tenantId: string, by: 'driver' | 'vehicle', rows: T[], may: { has(permission: string): boolean }): Promise<(T & { now: Partial<OutNow> | null })[]> {
  if (!rows.length) return [];
  const found: (OutNow & { id: string })[] = await db.query(
    `SELECT DISTINCT ON (x.${by}_id) x.${by}_id AS id,
            CASE WHEN d.id IS NULL THEN NULL ELSE json_build_object('id', d.id, 'name', d.full_name) END AS driver,
            CASE WHEN v.id IS NULL THEN NULL ELSE json_build_object('id', v.id, 'registration', v.registration_number, 'type', v.type) END AS vehicle,
            (count(*) OVER w)::int AS deliveries,
            coalesce(array_agg(p.name) FILTER (WHERE p.name IS NOT NULL) OVER w, '{}') AS clients
       FROM shipments x
       LEFT JOIN drivers d ON d.id = x.driver_id AND d.tenant_id = x.tenant_id
       LEFT JOIN vehicles v ON v.id = x.vehicle_id AND v.tenant_id = x.tenant_id
       LEFT JOIN partners p ON p.id = x.customer_partner_id AND p.tenant_id = x.tenant_id
      WHERE x.tenant_id = $1 AND x.${by}_id = ANY($2) AND x.status IN ('dispatched', 'in_transit', 'delivery_failed')
      WINDOW w AS (PARTITION BY x.${by}_id)
      ORDER BY x.${by}_id, x.dispatched_at DESC NULLS LAST`,
    [tenantId, rows.map((r) => r.id)],
  );
  const buses: (OutNow & { id: string })[] = await db.query(
    `SELECT t.${by}_id AS id, 0 AS deliveries, '{}'::text[] AS clients,
            CASE WHEN d.id IS NULL THEN NULL ELSE json_build_object('id', d.id, 'name', d.full_name) END AS driver,
            CASE WHEN v.id IS NULL THEN NULL ELSE json_build_object('id', v.id, 'registration', v.registration_number, 'type', v.type) END AS vehicle,
            json_build_object('id', t.id, 'number', t.number, 'to', b.name, 'passengers', (SELECT count(*) FROM bus_tickets k WHERE k.trip_id = t.id AND k.status = 'boarded')) AS trip
       FROM bus_trips t JOIN bus_lines l ON l.id = t.line_id JOIN terminals b ON b.id = l.to_id
       LEFT JOIN drivers d ON d.id = t.driver_id AND d.tenant_id = t.tenant_id LEFT JOIN vehicles v ON v.id = t.vehicle_id AND v.tenant_id = t.tenant_id
      WHERE t.tenant_id = $1 AND t.${by}_id = ANY($2) AND t.status = 'departed'`, [tenantId, rows.map((r) => r.id)]);
  const out = new Map([...found, ...buses].map((f) => [f.id, f]));
  return rows.map((r) => {
    const f = out.get(r.id);
    if (!f) return { ...r, now: null };
    const now: Partial<OutNow> = {
      ...(may.has('drivers.view') && { driver: f.driver }),
      ...(may.has('vehicles.view') && { vehicle: f.vehicle }),
      ...(f.trip && may.has('passengers.view') && { trip: f.trip }),
      ...(!f.trip && may.has('shipments.view') && { deliveries: f.deliveries }),
      ...(!f.trip && may.has('shipments.view') && may.has('partners.view') && { clients: [...new Set(f.clients)] }),
    };
    return { ...r, now };
  });
}
