/**
 * The words of every message: mail() for an email, text() for an SMS.
 *
 * Used: the template the business has in use for this kind, else the one the Atlas team has (the standard), else what kinds.ts says.
 * A template that can't be used never stops a message: the next one is taken. What a field holds is always escaped, so nobody can put
 * their own HTML into an email through a name or a note.
 */
import { Logger } from '@nestjs/common';
import { ATLAS } from '../notices/notice.entity';
import { escape, inkOn, toHtml } from './design';
import { fieldsOf, Kind, KINDS, standardDesign } from './kinds';

export interface Db { query(sql: string, params?: unknown[]): Promise<any> }
export type Values = Record<string, string | number | null | undefined>;
const logger = new Logger('Templates');
const ATLAS_COLOUR = '#2b5ce6';

export const FIELD = /\{\{\s*([#/]?)\s*(\w+)\s*\}\}/g;

/** The fields a piece of text uses. */
export const used = (s: string) => new Set([...s.matchAll(FIELD)].filter((m) => !m[1]).map((m) => m[2]));

/** {{#field}}...{{/field}} stays only when the field holds something. `write` says how a value is written. */
export function fill(template: string, values: Values, write: (key: string, value: string) => string): string {
  const has = (k: string) => values[k] !== undefined && values[k] !== null && values[k] !== '';
  let t = template;
  for (let before = ''; before !== t; ) {
    before = t;
    t = t.replace(/\{\{\s*#\s*(\w+)\s*\}\}((?:(?!\{\{\s*#)[\s\S])*?)\{\{\s*\/\s*\1\s*\}\}/g, (_, k, inside) => (has(k) ? inside : ''));
  }
  // All at once, so a value that looks like a field is left alone.
  return t.replace(FIELD, (_, mark, k) => (mark || !has(k) ? '' : write(k, String(values[k]))));
}

export interface Look { name: string; phone: string; email: string; logoUrl: string | null; colour: string }

/** A logo kept in Atlas has no web address of its own yet; an email needs all of it. */
const full = (url: string | null) => (url?.startsWith('/api/') ? `${(process.env.WEB_APP_URL ?? 'http://localhost:3001').replace(/\/$/, '')}${url}` : /^https?:\/\//.test(url ?? '') ? url : null);

/** Who the message is from, and how they look. */
export async function lookOf(db: Db, tenantId: string): Promise<Look> {
  const atlas = tenantId === ATLAS;
  try {
    const [x] = atlas
      ? await db.query(`SELECT name, phone, email, NULL AS "logoUrl", NULL AS colour FROM billing_settings LIMIT 1`)
      : await db.query(`SELECT trading_name AS name, contact_phone AS phone, contact_email AS email, logo_url AS "logoUrl", brand_color AS colour FROM organisation_settings WHERE tenant_id = $1`, [tenantId]);
    if (x) return { name: x.name, phone: x.phone ?? '', email: x.email ?? '', logoUrl: full(x.logoUrl), colour: /^#[0-9a-f]{6}$/i.test(x.colour ?? '') ? x.colour : ATLAS_COLOUR };
  } catch (e) {
    logger.warn(`The look of a message could not be read: ${(e as Error).message}`);
  }
  return { name: atlas ? 'Atlas' : 'Your business', phone: '', email: '', logoUrl: null, colour: ATLAS_COLOUR };
}

export function compose(k: Kind, t: { subject: string; body: string }, given: Values, look: Look): { subject: string; html: string } {
  const own = k.by === 'atlas' ? { atlas: look.name, atlasPhone: look.phone, atlasEmail: look.email } : { business: look.name, businessPhone: look.phone, businessEmail: look.email };
  const values: Values = {
    ...own, ...given, brandColour: look.colour, onBrand: inkOn(look.colour),
    logo: look.logoUrl ? `<img src="${escape(look.logoUrl)}" alt="${escape(look.name)}" height="40" style="height:40px;border:0">` : `<strong style="font-size:18px">${escape(look.name)}</strong>`,
  };
  const types = new Map(fieldsOf(k).map((f) => [f.key, f.type ?? 'text']));
  const line = (s: string) => fill(s, values, (key, v) => (types.get(key) === 'html' ? '' : v)).replace(/\s+/g, ' ').trim();
  if (k.channel === 'sms') return { subject: '', html: line(t.body) };
  return {
    subject: line(t.subject).slice(0, 200),
    html: fill(t.body, values, (key, v) => (types.get(key) === 'html' ? v : types.get(key) === 'long' ? escape(v).replace(/\r?\n/g, '<br>') : escape(v))),
  };
}

export const standardOf = (k: Kind) => ({ subject: k.subject, body: k.text ?? toHtml(standardDesign(k)) });
/** What must be in it but isn't, also not when everything that may be empty is. A link or a table has to be in the email itself, not its subject. */
export function lacking(k: Kind, t: { subject: string; body: string }) {
  const must = k.fields.filter((f) => f.must);
  const there = (s: string) => used(fill(s, Object.fromEntries(must.map((f) => [f.key, f.key])), (key) => `{{${key}}}`));
  const [subject, body] = [k.channel === 'email' ? there(t.subject) : new Set<string>(), there(t.body)];
  return must.filter((f) => !body.has(f.key) && (f.type === 'link' || f.type === 'html' || !subject.has(f.key)));
}

/** The template in use: this kind's own before the general one, the business's before the Atlas team's. */
async function chosen(db: Db, tenantId: string, k: Kind) {
  try {
    const rows: { tenantId: string; kind: string; subject: string; body: string }[] = await db.query(
      `SELECT tenant_id AS "tenantId", kind, subject, body FROM message_templates WHERE in_use AND kind = ANY($1) AND tenant_id = ANY($2)`,
      [[k.key, ...(k.general ? [k.general] : [])], k.by === 'atlas' ? [ATLAS] : [tenantId, ATLAS]],
    );
    const rank = (r: (typeof rows)[number]) => (r.tenantId === ATLAS && k.by !== 'atlas' ? 2 : 0) + (r.kind === k.key ? 0 : 1);
    return rows.sort((a, b) => rank(a) - rank(b)).find((r) => !lacking(k, r).length);
  } catch (e) {
    logger.warn(`The templates could not be read: ${(e as Error).message}`);
  }
}

export async function mail(db: Db, tenantId: string, key: string, values: Values): Promise<{ subject: string; html: string }> {
  const k = KINDS.find((x) => x.key === key)!;
  const [t, look] = [await chosen(db, tenantId, k), await lookOf(db, k.by === 'atlas' ? ATLAS : tenantId)];
  return compose(k, t ?? standardOf(k), values, look);
}

export const text = async (db: Db, tenantId: string, key: string, values: Values) => (await mail(db, tenantId, key, values)).html;
