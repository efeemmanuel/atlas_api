/** Who holds what, straight from the roles. For telling people and for choosing between them; whether somebody may do a thing is AccessService's. */
import { DataSource, EntityManager } from 'typeorm';

type Db = DataSource | EntityManager;
export interface Holder { id: string; name: string }

const PEOPLE = `FROM users u JOIN role_assignments a ON a.user_id = u.id AND a.tenant_id = u.tenant_id JOIN roles r ON r.id = a.role_id
  WHERE u.tenant_id = $1 AND u.status = 'active'`;
/** People whose role holds permission $2 in branch $3 of business $1. Starts at FROM; add conditions with AND. */
export const HOLDERS = `${PEOPLE} AND (r.is_system OR r.permissions ? $2) AND (a.scope_type = 'tenant' OR $3::uuid = ANY(a.branch_ids))`;

export const holdersOf = (db: Db, tenantId: string, permission: string, branchId: string): Promise<Holder[]> =>
  db.query(`SELECT DISTINCT u.id, u.full_name AS name ${HOLDERS} ORDER BY name`, [tenantId, permission, branchId]);

/** The people who run the business. They hear when something that protects it was used, bent or switched off. */
export const ownersOf = async (db: Db, tenantId: string): Promise<string[]> => (await db.query(`SELECT DISTINCT u.id ${PEOPLE} AND r.is_system`, [tenantId])).map((r: { id: string }) => r.id);

/**
 * People with this permission who stand outside a branch: owners, head office, and people of other branches. Somebody whose role is
 * limited to branches with this one among them, or who works there according to Staff management, belongs to it.
 */
export const outsidersOf = (db: Db, tenantId: string, permission: string, branchId: string): Promise<Holder[]> =>
  db.query(
    `SELECT u.id, u.full_name AS name ${PEOPLE} GROUP BY u.id, u.full_name
     HAVING bool_or(r.is_system) OR (bool_or(r.permissions ? $2) AND NOT bool_or(a.scope_type <> 'tenant' AND $3::uuid = ANY(a.branch_ids))
        AND NOT EXISTS (SELECT 1 FROM staff_profiles p WHERE p.tenant_id = $1 AND p.user_id = u.id AND p.branch_id = $3::uuid)) ORDER BY name`,
    [tenantId, permission, branchId],
  );
