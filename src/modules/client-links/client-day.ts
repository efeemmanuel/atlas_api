/** The address of a client's page that goes out in messages: one a day, open for 48 hours after it was made. */
import { randomBytes } from 'crypto';

export const OPEN_HOURS = 48;
export const newToken = () => randomBytes(24).toString('base64url');

/** `url` is null when the business closed the page of this client, or has no pages for clients: messages never open it again by themselves. */
export async function clientDay(db: { query(sql: string, params?: unknown[]): Promise<any> }, web: string, tenantId: string, partnerId: string): Promise<{ url: string | null; openUntil: Date | null }> {
  await db.query(`INSERT INTO client_links (tenant_id, partner_id, token) VALUES ($1, $2, $3) ON CONFLICT (partner_id) DO NOTHING`, [tenantId, partnerId, newToken()]);
  const [x] = await db.query(
    `INSERT INTO client_days (tenant_id, partner_id, day, token, open_until)
     SELECT l.tenant_id, l.partner_id, (now() AT TIME ZONE o.timezone)::date, $3, now() + ${OPEN_HOURS} * interval '1 hour'
       FROM client_links l JOIN organisation_settings o ON o.tenant_id = l.tenant_id WHERE l.tenant_id = $1 AND l.partner_id = $2 AND l.closed_at IS NULL AND coalesce((o.settings->>'clientPages')::boolean, true)
     ON CONFLICT (partner_id, day) DO UPDATE SET updated_at = now() RETURNING token, open_until AS "openUntil"`, [tenantId, partnerId, newToken()]);
  return x ? { url: `${web}/s/${x.token}`, openUntil: x.openUntil } : { url: null, openUntil: null };
}
