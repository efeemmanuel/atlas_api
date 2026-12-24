/**
 * PlatformActivityService: everything platform admins did, on their own screens and inside businesses, newest first.
 * Each entry says what changed in words (`changes`), so ids and raw records never reach the screen.
 */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { MODULES } from '../settings/catalog';
import { extraName } from '../settings/extras';
import { ACTIVITY_KINDS, ActivityFilters, ActivityQuery } from './dto/platform.dto';
import { PLATFORM_PERMISSIONS } from './platform-permissions';

/** Which kind an action is. Trouble comes first: it is what someone should look at. */
const KIND = `CASE
  WHEN a.action IN ('platform.login_failed', 'platform.locked', 'platform.refresh_token_reused') THEN 'trouble'
  WHEN a.action IN ('platform.login', 'platform.logout', 'platform.set_up', 'platform.admin_created', 'platform.admin_reset') THEN 'signin'
  WHEN a.action = 'platform.entered' THEN 'visits'
  WHEN a.action LIKE 'platform.pack%' OR a.action LIKE 'platform.plan%' THEN 'catalog'
  WHEN a.action LIKE 'platform.member%' OR a.action LIKE 'platform.role%' THEN 'team'
  WHEN a.action LIKE 'platform.%' OR a.action LIKE 'invitation.%' OR a.action = 'auth.password_reset_requested' THEN 'businesses'
  WHEN a.action LIKE 'billing.%' THEN 'billing'
  WHEN a.action LIKE 'support.%' THEN 'support'
  ELSE 'inside' END`;

/** from and to for one value; added and removed for a list. */
export interface Change { label: string; from?: string; to?: string; added?: string[]; removed?: string[] }
type Json = Record<string, any>;

@Injectable()
export class PlatformActivityService {
  constructor(private readonly db: DataSource) {}

  async list(q: ActivityQuery) {
    const { from, params } = this.where(q, q.adminId, q.kind);
    const rows: Json[] = await this.db.query(
      `SELECT a.id, a.created_at AS at, a.action, ${KIND} AS kind, a.entity_type AS "entityType", a.entity_id AS "entityId", a.details, a.tenant_id AS "tenantId", t.name AS tenant, p.id AS "adminId", p.full_name AS admin,
              (SELECT u.full_name FROM users u WHERE a.entity_type = 'user' AND u.id = a.entity_id) AS person
         ${from} ORDER BY a.created_at DESC, a.id LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`,
      params,
    );
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${from}`, params);
    const names = await this.names(rows);
    const data = rows.map(({ details, person, ...r }) => ({ ...r, subject: subjectOf(details) ?? person ?? null, changes: changesOf(r.action, details, names) }));
    return { data, total, page: q.page, limit: q.limit };
  }

  /** How many of each kind, who did them, and how many businesses they touched, for the same filters. */
  async summary(q: ActivityFilters) {
    const every = this.where(q), mine = this.where(q, q.adminId);
    const [kinds, people, [totals], [chosen]] = await Promise.all([
      this.db.query(`SELECT ${KIND} AS kind, count(*)::int AS count ${mine.from} GROUP BY 1`, mine.params),
      this.db.query(`SELECT p.id, p.full_name AS name, count(*)::int AS count ${every.from} GROUP BY p.id ORDER BY count DESC, name`, every.params),
      this.db.query(`SELECT count(*)::int AS total, count(DISTINCT a.tenant_id)::int AS businesses, count(DISTINCT p.id)::int AS people ${mine.from}`, mine.params),
      q.tenantId ? this.db.query(`SELECT name FROM tenants WHERE id = $1`, [q.tenantId]) : [],
    ]);
    const kindCounts = Object.fromEntries(ACTIVITY_KINDS.map((k) => [k, (kinds as Json[]).find((r) => r.kind === k)?.count ?? 0]));
    return { ...totals, kinds: kindCounts, admins: people, tenant: chosen?.name ?? null };
  }

  private where(q: ActivityFilters, adminId?: string, kind?: string) {
    const params: unknown[] = [];
    const where = ['true'];
    if (q.tenantId) where.push(`a.tenant_id = $${params.push(q.tenantId)}`);
    if (adminId) where.push(`p.id = $${params.push(adminId)}`);
    if (kind) where.push(`${KIND} = $${params.push(kind)}`);
    if (q.since) where.push(`a.created_at >= $${params.push(q.since)}::timestamptz`);
    if (q.until) where.push(`a.created_at < $${params.push(q.until)}::timestamptz`);
    if (q.q) {
      const n = params.push(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`(t.name ILIKE $${n} OR p.full_name ILIKE $${n} OR ${SUBJECTS.concat('reason').map((k) => `a.details->>'${k}' ILIKE $${n}`).join(' OR ')})`);
    }
    return { params, from: `FROM audit_logs a JOIN platform_admins p ON p.id = a.actor_user_id LEFT JOIN tenants t ON t.id = a.tenant_id WHERE ${where.join(' AND ')}` };
  }

  /** Packs and plans are kept by id; one deleted since has no name left. */
  private async names(rows: Json[]): Promise<Map<string, string>> {
    const setups = rows.filter((r) => r.action === 'platform.setup_changed').flatMap((r) => [r.details?.before, r.details?.after]);
    const ids = [...new Set(setups.flatMap((s) => [...(s?.packIds ?? []), s?.planId]).filter(Boolean))];
    if (!ids.length) return new Map();
    const found: Json[] = await this.db.query(`SELECT id, name FROM sector_packs WHERE id = ANY($1::uuid[]) UNION ALL SELECT id, name FROM plans WHERE id = ANY($1::uuid[])`, [ids]);
    return new Map(found.map((r) => [r.id, r.name]));
  }
}

const SUBJECTS = ['name', 'number', 'email', 'code'];
/** What it was done to: a name, a number or an email. */
const subjectOf = (d: Json | null) => SUBJECTS.map((k) => d?.[k]).find((v) => typeof v === 'string' && v) as string | undefined;

const FIELDS: Record<string, string> = {
  dueOn: 'Due date', nextInvoiceOn: 'Next invoice', neverSuspend: 'Never suspend', extras: 'Extra lines', email: 'Billing email', bankName: 'Bank', taxRate: 'Tax rate',
  maxUsers: 'People limit', maxBranches: 'Branch limit', price: 'Price', scenePacks: '3D packs', scenePack: '3D pack', addOns: 'Extras and prices', settings: 'Preferences', logoUrl: 'Logo', color: 'Colour', art: 'Picture', brandColor: 'Brand colour',
};
/** 'accountNumber' = 'Account number' */
const label = (key: string) => FIELDS[key] ?? key.replace(/[._]/g, ' ').replace(/([a-z])([A-Z])/g, (_, a, b) => `${a} ${b.toLowerCase()}`).replace(/^./, (c) => c.toUpperCase());
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const money = (n: number, currency: string) => new Intl.NumberFormat('en-NG', { style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: 0 }).format(n);

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return 'None';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'number') return v.toLocaleString('en-NG');
  if (Array.isArray(v)) return v.map(show).join(', ') || 'None';
  if (typeof v === 'object') return 'text' in v ? `${(v as Json).text} (${show((v as Json).amount)})` : 'Changed';
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${v}T00:00:00Z`));
  return String(v);
}

/** What went into a list and what came out of it; nothing when it is the same. */
function lists(name: string, before: string[] = [], after: string[] = []): Change[] {
  const added = after.filter((x) => !before.includes(x)), removed = before.filter((x) => !after.includes(x));
  return added.length || removed.length ? [{ label: name, added, removed }] : [];
}

/** Every field that is different, before and after. Fields missing from the "after" were not touched. */
function fields(before: Json, after: Json): Change[] {
  return Object.keys(after).filter((k) => !same(before[k], after[k])).map((k) => ({ label: label(k), from: show(before[k]), to: show(after[k]) }));
}

const permission = (key: string) => PLATFORM_PERMISSIONS.find((p) => p.key === key)?.name ?? key;
const feature = (key: string) => MODULES.find((m) => m.key === key)?.name ?? key;

function setupChanges(before: Json, after: Json, names: Map<string, string>): Change[] {
  const packs = (s: Json) => (s.packIds ?? []).map((id: string) => names.get(id) ?? 'A deleted pack');
  const plan = (s: Json) => (s.planId ? (names.get(s.planId) ?? 'A deleted plan') : 'No plan');
  const turned = (s: Json, on: boolean) => Object.entries(s.features ?? {}).filter(([, v]) => v === on).map(([k]) => feature(k));
  const own = (s: Json, k: string, none: string) => (!(k in (s.limits ?? {})) ? 'As its plan' : s.limits[k] === null ? none : Array.isArray(s.limits[k]) ? s.limits[k].map((x: string) => extraName(`${k === 'themes' ? 'theme' : 'scene'}:${x}`)).join(', ') || 'None' : show(s.limits[k]));
  const limits = [['maxUsers', 'No limit'], ['maxBranches', 'No limit'], ['price', 'None'], ['themes', 'All'], ['scenePacks', 'All']] as const;
  return [
    ...lists('Sector packs', packs(before), packs(after)),
    ...(same(before.planId, after.planId) ? [] : [{ label: 'Plan', from: plan(before), to: plan(after) }]),
    ...limits.filter(([k]) => own(before, k, '') !== own(after, k, '')).map(([k, none]) => ({ label: label(k), from: own(before, k, none), to: own(after, k, none) })),
    ...lists('Paid extras', (before.limits?.extras ?? []).map(extraName), (after.limits?.extras ?? []).map(extraName)),
    ...lists('Features it has besides its packs', turned(before, true), turned(after, true)),
    ...lists('Features held back', turned(before, false), turned(after, false)),
  ];
}

/** What an entry changed, in words. Empty when the action says it all. */
export function changesOf(action: string, d: Json | null, names = new Map<string, string>()): Change[] {
  if (!d) return [];
  const to = (name: string, v: unknown): Change[] => (v === undefined || v === null || v === '' ? [] : [{ label: name, to: show(v) }]);
  if (action === 'platform.setup_changed') return setupChanges(d.before ?? {}, d.after ?? {}, names);
  if (action === 'platform.role_changed') return lists('Permissions', d.permissionsBefore?.map(permission), d.permissionsAfter?.map(permission));
  if (action === 'platform.role_created') return lists('Permissions', [], d.permissions?.map(permission));
  if (action === 'platform.member_roles_changed') return lists('Roles', d.before, d.after);
  if (action === 'platform.member_renamed') return [{ label: 'Name', from: show(d.before), to: show(d.name) }];
  if (action === 'billing.invoice_changed') return fields(d.before ?? {}, d.after ?? {});
  const isPlain = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
  const amount = d.total ?? d.amount;
  return [
    ...(typeof amount === 'number' ? [{ label: 'Amount', to: d.currency ? money(amount, d.currency) : show(amount) }] : []),
    ...to('Paid by', d.method && label(d.method)),
    ...to('Reference', d.reference),
    ...(Array.isArray(d.roles) && d.roles.every((r: unknown) => typeof r === 'string') ? to('Roles', d.roles) : []),
    ...(isPlain(d.before) && isPlain(d.after) ? fields(d.before, d.after) : []),
    ...to('Changed', [d.changed, d.fields].find((l) => Array.isArray(l) && l.length)?.map((k: unknown) => label(String(k)))),
    ...(d.changed?.includes?.('accountNumber') ? [{ label: 'Account number', from: show(d.bankBefore), to: show(d.bankAfter) }] : []),
    ...to('What was wrong', d.wrong && label(String(d.wrong))),
    ...to('Why', typeof (d.reason ?? d.why) === 'string' ? (d.reason ?? d.why) : null),
  ];
}
