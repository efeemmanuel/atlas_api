/**
 * PlatformActivityService: everything platform admins did, on their own screens and inside businesses, newest first.
 * Each entry says what changed in words (`changes`), so ids and raw records never reach the screen.
 */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AuditService } from '../../common/audit/audit.service';
import { writeCsv, writeXlsx } from '../../common/bulk/spreadsheet';
import { modelNames, MODELS, MODULES } from '../settings/catalog';
import { extraName } from '../settings/extras';
import { kindsNow } from '../settings/kinds';
import { ACTIVITY_KINDS, ActivityFilters, ActivityQuery, ExportActivityQuery } from './dto/platform.dto';
import { inWords, sentence } from './activity-words';
import { PlatformErrors } from './platform.errors';
import { PLATFORM_PERMISSIONS } from './platform-permissions';

/** Which kind an action is. Trouble comes first: it is what someone should look at. */
const KIND = `CASE
  WHEN a.action IN ('platform.login_failed', 'platform.locked', 'platform.refresh_token_reused') THEN 'trouble'
  WHEN a.action IN ('platform.login', 'platform.logout', 'platform.set_up', 'platform.admin_created', 'platform.admin_reset') THEN 'signin'
  WHEN a.action = 'platform.entered' THEN 'visits'
  WHEN a.action LIKE 'platform.pack%' OR a.action LIKE 'platform.plan%' THEN 'catalog'
  WHEN a.action LIKE 'platform.member%' OR a.action LIKE 'platform.role%' OR a.action IN ('platform.activity_exported', 'platform.staff_exported') OR (a.tenant_id IS NULL AND (a.action LIKE 'staff.%' OR a.action LIKE 'template.%' OR a.action LIKE 'consent.%')) THEN 'team'
  WHEN a.action LIKE 'platform.%' OR a.action LIKE 'invitation.%' OR a.action = 'auth.password_reset_requested' THEN 'businesses'
  WHEN a.action LIKE 'billing.%' THEN 'billing'
  WHEN a.action LIKE 'support.%' THEN 'support'
  ELSE 'inside' END`;

/** from and to for one value; added and removed for a list. */
export interface Change { label: string; from?: string; to?: string; added?: string[]; removed?: string[] }
type Json = Record<string, any>;
export interface Entry { id: string; at: string; action: string; kind: string; entityType: string | null; entityId: string | null; ip: string | null; tenantId: string | null; tenant: string | null; adminId: string; admin: string; email: string; did: string; subject: string | null; changes: Change[] }

const KIND_NAMES: Record<string, string> = { trouble: 'Sign-in trouble', signin: 'Sign-ins', visits: 'Visits', businesses: 'Businesses', billing: 'Billing', catalog: 'Packs and plans', support: 'Support', team: 'Atlas team', inside: 'Inside a business' };
const MAX_EXPORT = 50_000;
/** 'Plan: No plan to Growth' */
const plain = (c: Change) => `${c.label}: ${[c.from !== undefined ? `${c.from} to ${c.to}` : c.to, c.added?.length && `added ${c.added.join(', ')}`, c.removed?.length && `removed ${c.removed.join(', ')}`].filter(Boolean).join('; ')}`;

@Injectable()
export class PlatformActivityService {
  constructor(
    private readonly db: DataSource,
    private readonly audit: AuditService,
  ) {}

  async list(q: ActivityQuery) {
    const { from, params } = this.where(q);
    const data = await this.rows(q, `LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, q.sort === 'oldest');
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${from}`, params);
    return { data, total, page: q.page, limit: q.limit };
  }

  private async rows(q: ActivityFilters, limit: string, oldest = false) {
    const { from, params } = this.where(q);
    const way = oldest ? 'ASC' : 'DESC';
    const rows: Json[] = await this.db.query(
      `SELECT a.id, a.created_at AS at, a.action, ${KIND} AS kind, a.entity_type AS "entityType", a.entity_id AS "entityId", a.details, a.ip, a.tenant_id AS "tenantId", t.name AS tenant, p.id AS "adminId", p.full_name AS admin, p.email,
              (SELECT u.full_name FROM users u WHERE a.entity_type = 'user' AND u.id = a.entity_id) AS person
         ${from} ORDER BY a.created_at ${way}, a.id ${limit}`,
      params,
    );
    const names = await this.names(rows);
    return rows.map(({ details, person, ...r }) => ({ ...r, did: sentence(r.action), subject: subjectOf(details) ?? person ?? null, changes: changesOf(r.action, details, names) }) as unknown as Entry);
  }

  /**
   * The figures above the list, for the same filters: how many of each kind (whichever kinds are picked), who did the most,
   * in which businesses, over time, and at which hours of the week.
   */
  async summary(q: ActivityFilters) {
    const all = this.where({ ...q, kinds: undefined }), people = this.where({ ...q, adminId: undefined }), mine = this.where(q);
    const tz = q.tz ?? 'Africa/Lagos';
    const local = (w: { params: unknown[] }) => `(a.created_at AT TIME ZONE $${w.params.length + 1})`;
    const [kinds, admins, businesses, [totals], hours, [chosen]] = await Promise.all([
      this.db.query(`SELECT ${KIND} AS kind, count(*)::int AS count ${all.from} GROUP BY 1`, all.params),
      this.db.query(`SELECT p.id, p.full_name AS name, count(*)::int AS count ${people.from} GROUP BY p.id ORDER BY count DESC, name`, people.params),
      this.db.query(`SELECT t.id, t.name, count(*)::int AS count ${mine.from} AND t.id IS NOT NULL GROUP BY t.id ORDER BY count DESC, name LIMIT 6`, mine.params),
      this.db.query(`SELECT count(*)::int AS total, count(DISTINCT a.tenant_id)::int AS businesses, count(DISTINCT p.id)::int AS people, min(${local(mine)})::date::text AS first ${mine.from}`, [...mine.params, tz]),
      this.db.query(`SELECT extract(isodow FROM ${local(mine)})::int AS day, extract(hour FROM ${local(mine)})::int AS hour, count(*)::int AS count ${mine.from} GROUP BY 1, 2`, [...mine.params, tz]),
      q.tenantId ? this.db.query(`SELECT name FROM tenants WHERE id = $1`, [q.tenantId]) : [],
    ]);
    const kindCounts = Object.fromEntries(ACTIVITY_KINDS.map((k) => [k, (kinds as Json[]).find((r) => r.kind === k)?.count ?? 0]));
    return { total: totals.total, businesses: totals.businesses, people: totals.people, kinds: kindCounts, admins, topBusinesses: businesses, ...(await this.overTime(q, tz, totals.first)), hours, tenant: chosen?.name ?? null };
  }

  /** Counts per day, week or month (the longer the time, the wider the step), with the empty ones in. */
  private async overTime(q: ActivityFilters, tz: string, first: string | null) {
    const w = this.where(q);
    const at = w.params.length;
    const [{ start, end, days }] = await this.db.query(
      `SELECT s::text AS start, e::text AS "end", (e - s)::int AS days
         FROM (SELECT coalesce(($1::timestamptz AT TIME ZONE $3)::date, $4::date, (now() AT TIME ZONE $3)::date) AS s,
                      least(coalesce((($2::timestamptz - interval '1 second') AT TIME ZONE $3)::date, 'infinity'), (now() AT TIME ZONE $3)::date) AS e) x`,
      [q.since ?? null, q.until ?? null, tz, first],
    );
    const interval = days > 400 ? 'month' : days > 62 ? 'week' : 'day';
    const trend = await this.db.query(
      `WITH mine AS (SELECT date_trunc('${interval}', a.created_at AT TIME ZONE $${at + 1})::date AS d ${w.from})
       SELECT g::date::text AS date, (SELECT count(*) FROM mine WHERE d = g::date)::int AS count
         FROM generate_series(date_trunc('${interval}', $${at + 2}::timestamp), $${at + 3}::timestamp, interval '1 ${interval}') g ORDER BY g`,
      [...w.params, tz, start, end],
    );
    return { interval, trend };
  }

  /** Everything the filters leave, as a file. The export itself is recorded. */
  async export(user: AuthUser, q: ExportActivityQuery) {
    const { from, params } = this.where(q);
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${from}`, params);
    if (total > MAX_EXPORT) throw PlatformErrors.exportTooBig(total, MAX_EXPORT);
    const tz = q.tz ?? 'Africa/Lagos', format = q.format ?? 'xlsx';
    const part = (options: Intl.DateTimeFormatOptions, locale = 'en-GB') => { const f = new Intl.DateTimeFormat(locale, { ...options, timeZone: tz }); return (d: Date) => f.format(d); };
    const [date, time] = [part({ year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA'), part({ hour: '2-digit', minute: '2-digit', second: '2-digit' })];
    const rows = (await this.rows(q, '')).map((e) => ({
      Date: date(new Date(e.at)), Time: time(new Date(e.at)), Who: e.admin, Email: e.email, Type: KIND_NAMES[e.kind], 'What happened': inWords(e.action, e.admin, e.subject, e.tenant),
      Business: e.tenant ?? '', 'What changed': e.changes.map(plain).join('; '), 'Internet address': e.ip ?? '',
    }));
    await this.audit.record({ actorUserId: user.userId, action: 'platform.activity_exported', entityType: 'platform', details: { rows: total, format } });
    const headers = ['Date', 'Time', 'Who', 'Email', 'Type', 'What happened', 'Business', 'What changed', 'Internet address'];
    const name = `atlas-activity-${date(new Date())}.${format}`;
    return format === 'csv'
      ? { buffer: writeCsv(headers, rows), type: 'text/csv; charset=utf-8', name }
      : { buffer: await writeXlsx(headers, rows, 'Activity'), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name };
  }

  private where(q: ActivityFilters) {
    const params: unknown[] = [];
    const where = ['true'];
    if (q.tenantId) where.push(`a.tenant_id = $${params.push(q.tenantId)}`);
    if (q.adminId) where.push(`p.id = $${params.push(q.adminId)}`);
    if (q.kinds?.length) where.push(`${KIND} = ANY($${params.push(q.kinds)})`);
    if (q.since) where.push(`a.created_at >= $${params.push(q.since)}::timestamptz`);
    if (q.until) where.push(`a.created_at < $${params.push(q.until)}::timestamptz`);
    if (q.q) {
      const n = params.push(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`(t.name ILIKE $${n} OR p.full_name ILIKE $${n} OR p.email ILIKE $${n} OR a.ip ILIKE $${n} OR ${SUBJECTS.concat('reason').map((k) => `a.details->>'${k}' ILIKE $${n}`).join(' OR ')})`);
    }
    return { params, from: `FROM audit_logs a JOIN platform_admins p ON p.id = a.actor_user_id LEFT JOIN tenants t ON t.id = a.tenant_id WHERE ${where.join(' AND ')}` };
  }

  /** Packs and plans are kept by id; one deleted since has no name left. */
  private async names(rows: Json[]): Promise<Map<string, string>> {
    const setups = rows.filter((r) => r.action === 'platform.setup_changed').flatMap((r) => [r.details?.before, r.details?.after]);
    const ids = [...new Set(setups.flatMap((s) => [...(s?.packIds ?? []), s?.planId]).filter(Boolean))];
    if (!setups.length) return new Map();
    const kinds = (await kindsNow(this.db)).map((k) => [`kind:${k.key}`, k.name] as const);
    const found: Json[] = await this.db.query(`SELECT id, name FROM sector_packs WHERE id = ANY($1::uuid[]) UNION ALL SELECT id, name FROM plans WHERE id = ANY($1::uuid[])`, [ids]);
    return new Map([...kinds, ...found.map((r) => [r.id, r.name] as const)]);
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
  const models = (s: Json) => (s.models ?? (s.model ? [s.model] : [])).flatMap((k: string) => names.get(`kind:${k}`) ?? modelNames([k], MODELS)); // one only, in older entries
  const extras = (s: Json) => (s.limits?.extras ?? []).map((k: string) => (names.has(k) ? `${names.get(k)}, kind of business` : extraName(k)));
  const turned = (s: Json, on: boolean) => Object.entries(s.features ?? {}).filter(([, v]) => v === on).map(([k]) => feature(k));
  const own = (s: Json, k: string, none: string) => (!(k in (s.limits ?? {})) ? 'As its plan' : s.limits[k] === null ? none : Array.isArray(s.limits[k]) ? s.limits[k].map((x: string) => extraName(`${k === 'themes' ? 'theme' : 'scene'}:${x}`)).join(', ') || 'None' : show(s.limits[k]));
  const limits = [['maxUsers', 'No limit'], ['maxBranches', 'No limit'], ['price', 'None'], ['themes', 'All'], ['scenePacks', 'All']] as const;
  return [
    ...lists('Sector packs', packs(before), packs(after)),
    ...lists('Kind of business', models(before), models(after)),
    ...(same(before.planId, after.planId) ? [] : [{ label: 'Plan', from: plan(before), to: plan(after) }]),
    ...limits.filter(([k]) => own(before, k, '') !== own(after, k, '')).map(([k, none]) => ({ label: label(k), from: own(before, k, none), to: own(after, k, none) })),
    ...lists('Paid extras', extras(before), extras(after)),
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
    ...to('Rows', d.rows),
    ...to('File', d.format && (d.format === 'csv' ? 'CSV' : 'Excel')),
    ...to('What was wrong', d.wrong && label(String(d.wrong))),
    ...to('Why', typeof (d.reason ?? d.why) === 'string' ? (d.reason ?? d.why) : null),
  ];
}
