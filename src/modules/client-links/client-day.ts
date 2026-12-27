/** The address of a client's page that goes out in messages: one a day, open for 24 hours after it was made. */
import { linkHash, lockLink, newLinkKey, openLink } from '../../common/link-key';

export const OPEN_HOURS = 24;

/** `url` is null when the business closed the page of this client, or has no pages for clients: messages never open it again by themselves. */
export async function clientDay(db: { query(sql: string, params?: unknown[]): Promise<any> }, web: string, tenantId: string, partnerId: string): Promise<{ url: string | null; openUntil: Date | null }> {
  const own = newLinkKey(), key = newLinkKey();
  await db.query(`INSERT INTO client_links (tenant_id, partner_id, token_hash, token_locked) VALUES ($1, $2, $3, $4) ON CONFLICT (partner_id) DO NOTHING`, [tenantId, partnerId, linkHash(own), lockLink(own)]);
  const [x] = await db.query(
    `INSERT INTO client_days (tenant_id, partner_id, day, token_hash, token_locked, open_until)
     SELECT l.tenant_id, l.partner_id, (now() AT TIME ZONE o.timezone)::date, $3, $4, now() + ${OPEN_HOURS} * interval '1 hour'
       FROM client_links l JOIN organisation_settings o ON o.tenant_id = l.tenant_id WHERE l.tenant_id = $1 AND l.partner_id = $2 AND l.closed_at IS NULL AND coalesce((o.settings->>'clientPages')::boolean, true)
     ON CONFLICT (partner_id, day) DO UPDATE SET updated_at = now() RETURNING id, token_locked AS key, open_until AS "openUntil"`, [tenantId, partnerId, linkHash(key), lockLink(key)]);
  if (!x) return { url: null, openUntil: null };
  const now = openLink(x.key);
  // Locked with another INTEGRATIONS_KEY than now: this day gets a new address.
  if (!now) await db.query('UPDATE client_days SET token_hash = $2, token_locked = $3 WHERE id = $1', [x.id, linkHash(key), lockLink(key)]);
  return { url: `${web}/s/${now ?? key}`, openUntil: x.openUntil };
}
