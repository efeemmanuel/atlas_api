/** Which vehicle is given out to whom, for the parts of Atlas that only need to know that. The arrangement and its money belong to `modules/hires`. */
import { ConflictException } from '@nestjs/common';

interface Asks { query(sql: string, params: unknown[]): Promise<any[]> }
/** While the feature is off there is no screen to end one, so nothing is held back either. */
const OUT = `h.tenant_id = $1 AND h.status = 'running' AND EXISTS (SELECT 1 FROM tenant_modules t WHERE t.tenant_id = h.tenant_id AND t.module_key = 'hires' AND t.enabled)`;

export interface Given { id: string; to: 'driver' | 'client'; name: string; since: string; until: string | null }

/** Adds `given` to each vehicle. Left out where this person may not see who has it. */
export async function withGiven<T extends { id: string }>(db: Asks, tenantId: string, rows: T[], may: { has(permission: string): boolean }): Promise<(T & { given?: Given | null })[]> {
  if (!rows.length) return rows;
  const found: (Given & { vehicleId: string })[] = await db.query(
    `SELECT h.vehicle_id AS "vehicleId", h.id, CASE WHEN h.customer_partner_id IS NULL THEN 'driver' ELSE 'client' END AS to, coalesce(p.name, d.full_name) AS name, h.starts_on::text AS since, h.ends_on::text AS until
       FROM vehicle_hires h LEFT JOIN partners p ON p.id = h.customer_partner_id AND p.tenant_id = h.tenant_id LEFT JOIN drivers d ON d.id = h.driver_id AND d.tenant_id = h.tenant_id
      WHERE ${OUT} AND h.vehicle_id = ANY($2)`, [tenantId, rows.map((r) => r.id)]);
  const of = new Map(found.map(({ vehicleId, ...g }) => [vehicleId, g]));
  return rows.map((r) => {
    const g = of.get(r.id);
    return g && !may.has(g.to === 'client' ? 'partners.view' : 'drivers.view') ? r : { ...r, given: g ?? null };
  });
}

/**
 * Refuses to retire a vehicle somebody still has, to let a driver go who still has one, and to give a driver's vehicle to another driver (`driverOnly`),
 * or they would go on owing for something they don't have.
 */
export async function assertNotGivenOut(db: Asks, tenantId: string, by: 'vehicle' | 'driver', ids: string[], driverOnly = false) {
  const [h] = await db.query(
    `SELECT v.registration_number AS reg, coalesce(p.name, d.full_name) AS name FROM vehicle_hires h JOIN vehicles v ON v.id = h.vehicle_id
       LEFT JOIN partners p ON p.id = h.customer_partner_id LEFT JOIN drivers d ON d.id = h.driver_id
      WHERE ${OUT} AND h.${by}_id = ANY($2) ${driverOnly ? 'AND h.customer_partner_id IS NULL' : ''} LIMIT 1`, [tenantId, ids]);
  if (h) throw new ConflictException({ code: 'VEHICLE_GIVEN_OUT', message: `${h.reg} is given out to ${h.name}. Write down that it came back first.` });
}
