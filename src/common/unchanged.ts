/**
 * Two people editing the same thing: the form sends the `updatedAt` it was opened with. If somebody saved in between, the save is refused
 * (409 CHANGED_MEANWHILE) and the page keeps what was typed, instead of the last save silently winning.
 * The check takes the row in one step (it moves updated_at on), so of two saves made from the same form only one gets through.
 * No `updatedAt` sent (older pages, other programs): saved as before.
 */
import { ConflictException } from '@nestjs/common';
import { EntityManager } from 'typeorm';

export const changedMeanwhile = () =>
  new ConflictException({ code: 'CHANGED_MEANWHILE', message: 'Somebody changed this just now. Look at their change, then save yours again.' });

/** `record` is the one about to be saved: it takes the new updated_at, or save() would write the old one back. */
export async function claimUnchanged(m: EntityManager, table: string, where: { id: string; tenantId: string } | { tenantId: string }, sent: string | null | undefined, record: { updatedAt: Date }) {
  if (!sent) return;
  const byId = 'id' in where;
  const [rows] = await m.query(
    `UPDATE ${table} SET updated_at = clock_timestamp() WHERE tenant_id = $1 ${byId ? 'AND id = $3' : ''} AND date_trunc('milliseconds', updated_at) = $2::timestamptz RETURNING updated_at`,
    byId ? [where.tenantId, sent, where.id] : [where.tenantId, sent],
  );
  if (!rows?.length) throw changedMeanwhile();
  record.updatedAt = rows[0].updated_at;
}
