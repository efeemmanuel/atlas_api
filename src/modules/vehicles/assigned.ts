/** Which driver a vehicle is assigned to, and which vehicle a driver has: the standing arrangement, kept on the vehicle. Who is out right now is in `on-the-road.ts`. */
import { DataSource } from 'typeorm';

/** Adds `assigned` to each row. Missing where this person may not see the other side. */
export async function withAssigned<T extends { id: string }>(db: DataSource, tenantId: string, by: 'driver' | 'vehicle', rows: T[], may: { has(permission: string): boolean }): Promise<(T & { assigned?: object | null })[]> {
  if (!rows.length || !may.has(by === 'vehicle' ? 'drivers.view' : 'vehicles.view')) return rows;
  const found: { key: string; assigned: object }[] = await db.query(
    `SELECT ${by === 'vehicle' ? 'v' : 'd'}.id AS key,
            json_build_object('id', ${by === 'vehicle' ? "d.id, 'name', d.full_name" : "v.id, 'registration', v.registration_number, 'type', v.type"}, 'since', v.assigned_at) AS assigned
       FROM vehicles v JOIN drivers d ON d.id = v.assigned_driver_id AND d.tenant_id = v.tenant_id
      WHERE v.tenant_id = $1 AND ${by === 'vehicle' ? 'v' : 'd'}.id = ANY($2)`,
    [tenantId, rows.map((r) => r.id)],
  );
  const of = new Map(found.map((f) => [f.key, f.assigned]));
  return rows.map((r) => ({ ...r, assigned: of.get(r.id) ?? null }));
}
