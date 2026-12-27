/**
 * The keys in links to pages without a sign-in (a rider's, a client's, tracking, an invoice). Whoever has the key opens the page, so the database
 * never holds it readable: a hash to find the page by, and the key itself locked, because the office has to be able to send the same link again.
 * Locked with INTEGRATIONS_KEY, which is not in the database: a stolen copy of it opens nobody's page.
 *   @Column({ name: 'token_hash' })  linkHash(key)
 *   @Column({ name: 'token_locked', transformer: locked })  reads as the key; null when INTEGRATIONS_KEY was changed since: then make a new one
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import type { ValueTransformer } from 'typeorm';

export const newLinkKey = (bytes = 24) => randomBytes(bytes).toString('base64url');
export const linkHash = (key: string) => createHash('sha256').update(key).digest('hex');

const secret = () => createHash('sha256').update(`links:${process.env.INTEGRATIONS_KEY || 'dev'}`).digest();

export function lockLink(key: string): string {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', secret(), iv);
  const data = Buffer.concat([c.update(key, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}
export function openLink(stored: string): string | null {
  try {
    const all = Buffer.from(stored, 'base64'), d = createDecipheriv('aes-256-gcm', secret(), all.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(all.subarray(12, 28));
    return Buffer.concat([d.update(all.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}
export const locked: ValueTransformer = { to: (v?: string | null) => (v ? lockLink(v) : v), from: (v?: string | null) => (v ? openLink(v) : null) };
/** Both columns of a new key. */
export const linkColumns = (key = newLinkKey()) => ({ token: key, tokenHash: linkHash(key) });
