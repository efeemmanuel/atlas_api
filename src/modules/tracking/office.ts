/** Who hears about a load on the road: whoever gave it to the truck or sent it off; the owners when there is nobody else. */
import { DataSource } from 'typeorm';
import { ownersOf } from '../access/holders';

export async function officeOf(db: DataSource, tenantId: string, shipmentId: string, except: string | null): Promise<string[]> {
  const rows: { id: string }[] = await db.query(
    `SELECT DISTINCT e.actor_id AS id FROM shipment_events e JOIN users u ON u.id = e.actor_id AND u.tenant_id = $1 AND u.status = 'active' WHERE e.tenant_id = $1 AND e.shipment_id = $2 AND e.actor_type = 'user' AND e.to_status IN ('assigned','dispatched')`,
    [tenantId, shipmentId],
  );
  const ids = rows.map((r) => r.id).filter((id) => id !== except);
  return ids.length ? ids : ownersOf(db, tenantId);
}
