/**
 * Stock counts: started for a warehouse, filled in by whoever counts, approved by somebody else. Only the approval changes stock.
 *
 * Who approves: people with "Approve stock counts" there, or (with Staff management on) a line manager above whoever sent it. Never somebody
 * who counted a line of it, unless nobody else could decide: a business of one person must still be able to count.
 *
 * Blind counts: whoever counts doesn't see the system's figures, and nobody does while the counting goes on.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { plainDay } from '../staff/away.service';
import { AccessService, BranchScope } from '../access/access.service';
import { HOLDERS, outsidersOf, ownersOf } from '../access/holders';
import { AdjustmentsService } from '../inventory/adjustments.service';
import { qty } from '../inventory/inventory.errors';
import { round3 } from '../inventory/stock.service';
import { LocationsService } from '../locations/locations.service';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import { Who, WorkplaceService } from '../staff/workplace.service';
import { CountErrors } from './counts.errors';
import { AddLineDto, CountedLineDto, ListCountsQuery, RecountDto, StartCountDto, SubmitCountDto } from './counts.dto';
import { StockCount, StockCountEvent, StockCountLine } from './count.entity';

export const MAX_LINES = 2000;
export const countHref = (id: string) => `/stock-counts/sheets/${id}`;
const covers = (s: BranchScope | undefined, branchId: string) => s === 'all' || !!s?.includes(branchId);
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const lines = (n: number) => (n === 1 ? '1 line' : `${n.toLocaleString('en-NG')} lines`);

interface Rights { makers: Set<string>; fill: boolean; decide: boolean; /** Nobody else could decide. */ alone: boolean; view: boolean; start: boolean; /** Did something with it before. */ part: boolean; /** Goods are missing, so only somebody from outside the branch decides. */ outside: boolean }
export interface SheetLine {
  id: string; position: number; productId: string; product: string; sku: string; barcode: string | null; category: string | null; unit: string; wholeOnly: boolean;
  batchId: string | null; batch: string | null; expiresAt: string | null; counted: number | null; expected: number | null; note: string | null; countedBy: string | null; countedByName: string | null; countedAt: Date | null;
  added: boolean; recount: boolean; earlier: { counted: number; expected: number | null; by: string | null; at: string | null }[]; onHand: number | null; difference: number | null;
}

@Injectable()
export class CountsService {
  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly locations: LocationsService,
    private readonly adjustments: AdjustmentsService,
    private readonly work: WorkplaceService,
    private readonly notices: NoticesService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
  ) {}

  // =================================================================== lists

  /** With "View stock counts": all of them there. Without it, only those this person counts, decides about or had a hand in. */
  private async visible(user: AuthUser, params: unknown[]) {
    const held = await this.access.getAccess(user.tenantId, user.userId);
    const p = (v: unknown) => `$${params.push(v)}`;
    const within = (s: BranchScope | undefined) => (!s ? 'false' : s === 'all' ? 'true' : `c.branch_id = ANY(${p(s)}::uuid[])`);
    const me = p(user.userId);
    const toCount = `(c.status = 'counting' AND ${within(held.get('counts.fill'))} AND (cardinality(c.counter_ids) = 0 OR ${me} = ANY(c.counter_ids)))`;
    const part = `EXISTS (SELECT 1 FROM stock_count_lines x WHERE x.count_id = c.id AND x.counted_by = ${me}) OR EXISTS (SELECT 1 FROM stock_count_events e WHERE e.count_id = c.id AND e.user_id = ${me})`;
    const decide = await this.toDecide(user);
    return { decide, toCount, where: `(${within(held.get('counts.view'))} OR ${toCount} OR ${part} OR c.id = ANY(${p(decide)}::uuid[]))` };
  }

  async list(user: AuthUser, q: ListCountsQuery) {
    const params: unknown[] = [user.tenantId], p = (v: unknown) => `$${params.push(v)}`;
    const see = await this.visible(user, params);
    let where = `c.tenant_id = $1 AND ${see.where}`;
    if (q.q) { const x = p(like(q.q)); where += ` AND (c.number ILIKE ${x} OR c.name ILIKE ${x} OR l.name ILIKE ${x})`; }
    if (q.show === 'mine') where += ` AND ${see.toCount}`;
    else if (q.show === 'decide') where += ` AND c.id = ANY(${p(see.decide)}::uuid[])`;
    else if (q.show) where += ` AND c.status = ${p(q.show)}`;
    if (q.locationId) where += ` AND c.location_id = ${p(q.locationId)}`;
    if (q.branchId) where += ` AND c.branch_id = ${p(q.branchId)}`;
    if (q.from) where += ` AND c.created_at >= ${p(q.from)}::date`;
    if (q.to) where += ` AND c.created_at < ${p(q.to)}::date + 1`;
    const from = `FROM stock_counts c JOIN locations l ON l.id = c.location_id
      LEFT JOIN LATERAL (SELECT count(*)::int AS lines, count(x.counted)::int AS counted, count(*) FILTER (WHERE x.counted <> x.expected)::int AS different FROM stock_count_lines x WHERE x.count_id = c.id) t ON true WHERE ${where}`;
    const total = (await this.db.query(`SELECT count(*)::int AS n ${from}`, params))[0].n as number;
    // A blind sheet doesn't give away that something is wrong until it is decided.
    const different = `CASE WHEN c.status = 'approved' OR NOT c.blind THEN t.different END`;
    const order = { newest: 'c.created_at DESC', due: 'c.due_on NULLS LAST, c.created_at DESC', differences: `${different} DESC NULLS LAST, c.created_at DESC` }[q.sort];
    const rows = await this.db.query(
      `SELECT c.id, c.number, c.name, c.status, c.surprise, c.branch_id AS "branchId", c.location_id AS "locationId", l.name AS location, c.due_on::text AS "dueOn", c.created_at AS "startedAt", c.submitted_at AS "submittedAt", c.decided_at AS "decidedAt",
         c.counter_ids AS "counterIds", c.submitted_by AS "submittedBy", c.decided_by AS "decidedBy", c.recounts, t.lines, t.counted, ${different} AS different ${from} ORDER BY ${order}, c.id LIMIT ${Number(q.limit)} OFFSET ${(q.page - 1) * q.limit}`, params);
    const names = await this.work.names(user.tenantId, rows.flatMap((r: any) => [...r.counterIds, r.submittedBy, r.decidedBy]));
    return { data: rows.map(({ counterIds, submittedBy, decidedBy, ...r }: any) => ({ ...r, counters: counterIds.map((id: string) => names.get(id)).filter(Boolean), submittedBy: names.get(submittedBy) ?? null, decidedBy: names.get(decidedBy) ?? null })), total, page: q.page, limit: q.limit };
  }

  async summary(user: AuthUser, branchId?: string) {
    const params: unknown[] = [user.tenantId], see = await this.visible(user, params);
    const b = params.push(branchId ?? null);
    const [row] = await this.db.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE c.status = 'counting')::int AS counting, count(*) FILTER (WHERE c.status = 'submitted')::int AS submitted, count(*) FILTER (WHERE c.status = 'approved')::int AS approved, count(*) FILTER (WHERE c.status = 'cancelled')::int AS cancelled,
         count(*) FILTER (WHERE ${see.toCount})::int AS mine, count(*) FILTER (WHERE c.status IN ('counting') AND c.due_on < current_date)::int AS late
       FROM stock_counts c WHERE c.tenant_id = $1 AND ${see.where} AND ($${b}::uuid IS NULL OR c.branch_id = $${b})`, params);
    // How often the shelf and the system agreed, over the last 90 days.
    const p2: unknown[] = [user.tenantId], see2 = await this.visible(user, p2), b2 = p2.push(branchId ?? null);
    const [right] = await this.db.query(
      `SELECT count(*)::int AS lines, count(*) FILTER (WHERE x.counted = x.expected)::int AS matched FROM stock_count_lines x JOIN stock_counts c ON c.id = x.count_id
       WHERE c.tenant_id = $1 AND ${see2.where} AND c.status = 'approved' AND c.decided_at > now() - interval '90 days' AND x.counted IS NOT NULL AND ($${b2}::uuid IS NULL OR c.branch_id = $${b2})`, p2);
    return { ...row, decide: (await this.toDecide(user, branchId)).length, accuracy: right.lines ? Math.round((right.matched / right.lines) * 1000) / 10 : null, linesChecked: right.lines };
  }

  /** The counts waiting for this person's decision. */
  private async toDecide(user: AuthUser, branchId?: string): Promise<string[]> {
    if (!(await this.access.getAccess(user.tenantId, user.userId)).has('counts.approve') && !(await this.settings.isModuleEnabled(user.tenantId, 'staff'))) return [];
    const open: StockCount[] = await this.db.getRepository(StockCount).find({ where: { tenantId: user.tenantId, status: 'submitted', ...(branchId && { branchId }) }, order: { submittedAt: 'ASC' }, take: 200 });
    const mine: string[] = [];
    for (const c of open) if ((await this.rights(user, c)).decide) mine.push(c.id);
    return mine;
  }

  /** People who may count at a warehouse. */
  async people(user: AuthUser, locationId: string, q = '', limit = 30) {
    const place = await this.locations.get(user.tenantId, locationId, await this.access.requireScope(user, 'counts.start'));
    const rows: { id: string; name: string }[] = await this.db.query(
      `SELECT DISTINCT u.id, u.full_name AS name ${HOLDERS} AND u.full_name ILIKE $4 ORDER BY u.full_name LIMIT $5`, [user.tenantId, 'counts.fill', place.branchId, like(q), limit]);
    return { data: rows, total: rows.length };
  }
  private async holders(tenantId: string, permission: string, branchId: string): Promise<string[]> {
    return (await this.db.query(`SELECT DISTINCT u.id ${HOLDERS}`, [tenantId, permission, branchId])).map((r: { id: string }) => r.id);
  }

  // ================================================================ one sheet

  private async who(user: AuthUser): Promise<Who> {
    return this.work.who(user, false);
  }

  private async rights(user: AuthUser, c: StockCount, m: EntityManager = this.db.manager): Promise<Rights> {
    const held = await this.access.getAccess(user.tenantId, user.userId);
    const counted: { id: string }[] = await m.query(
      `SELECT DISTINCT counted_by AS id FROM stock_count_lines WHERE count_id = $1 AND counted_by IS NOT NULL UNION SELECT DISTINCT (e->>'by')::uuid FROM stock_count_lines, jsonb_array_elements(earlier) e WHERE count_id = $1 AND e->>'by' IS NOT NULL`, [c.id]);
    const makers = new Set([...counted.map((x) => x.id), ...(c.submittedBy ? [c.submittedBy] : [])]);
    const has = (k: string) => covers(held.get(k), c.branchId);
    const part = makers.has(user.userId) || (await m.query('SELECT 1 FROM stock_count_events WHERE count_id = $1 AND user_id = $2 LIMIT 1', [c.id, user.userId])).length > 0;
    let decide = false, alone = false, outside = false;
    if (c.status === 'submitted') {
      const who = await this.who(user);
      const chosen = await this.outsiders(m, c);
      outside = !!chosen;
      const above = chosen ? [] : await this.managers(user.tenantId, c.submittedBy);
      const may = chosen ? chosen.includes(user.userId) || (who.guest && has('counts.approve')) : has('counts.approve') || (!who.guest && above.includes(user.userId));
      if (may && makers.has(user.userId)) alone = ![...(chosen ?? (await this.holders(user.tenantId, 'counts.approve', c.branchId))), ...above].some((id) => !makers.has(id));
      decide = may && (!makers.has(user.userId) || alone);
    }
    return { makers, part, decide, alone, outside, view: has('counts.view'), start: has('counts.start'), fill: c.status === 'counting' && has('counts.fill') && (!c.counterIds.length || c.counterIds.includes(user.userId)) };
  }

  /** With "Approved outside the branch" on, a count that comes out short is decided only by these people. Null: the usual people decide. */
  private async outsiders(m: EntityManager, c: StockCount): Promise<string[] | null> {
    const rules = await this.settings.getOperational(c.tenantId);
    if (!rules.lossReports || !rules.lossOutside) return null;
    const short = await m.query('SELECT 1 FROM stock_count_lines WHERE count_id = $1 AND counted < expected LIMIT 1', [c.id]);
    return short.length ? (await outsidersOf(m, c.tenantId, 'counts.approve', c.branchId)).map((p) => p.id) : null;
  }

  /** The line managers above someone (and who covers for the nearest one), when Staff management is on. */
  private async managers(tenantId: string, userId: string | null): Promise<string[]> {
    if (!userId || !(await this.settings.isModuleEnabled(tenantId, 'staff'))) return [];
    const l = await this.work.lines(tenantId, await this.work.today(tenantId));
    return [...new Set([...this.work.firstDeciders(l, userId), ...this.work.above(l, userId).filter((id) => l.active.has(id))])];
  }

  private async find(user: AuthUser, id: string, m: EntityManager = this.db.manager, lock = false): Promise<{ c: StockCount; r: Rights }> {
    const c = await m.getRepository(StockCount).findOne({ where: { id, tenantId: user.tenantId }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!c) throw CountErrors.notFound();
    const r = await this.rights(user, c, m);
    if (!r.view && !r.fill && !r.decide && !r.part) throw CountErrors.notFound();
    return { c, r };
  }

  /** While a blind count goes on nobody sees the system's figures; once sent, everyone but those who counted. */
  private seesSystem(user: AuthUser, c: StockCount, r: Rights) {
    return !c.blind || c.status === 'approved' || r.decide || (c.status !== 'counting' && r.view && !r.makers.has(user.userId));
  }

  async get(user: AuthUser, id: string) {
    const { c, r } = await this.find(user, id);
    const system = this.seesSystem(user, c, r);
    const [place] = await this.db.query('SELECT name FROM locations WHERE id = $1', [c.locationId]);
    const rows = await this.rows(c);
    const events: StockCountEvent[] = await this.db.getRepository(StockCountEvent).find({ where: { countId: id }, order: { createdAt: 'ASC' } });
    const [adjustment] = c.adjustmentId ? await this.db.query('SELECT number FROM stock_adjustments WHERE id = $1', [c.adjustmentId]) : [];
    const waiting = c.status === 'submitted' && !r.decide ? await this.deciders(user.tenantId, c, r.makers) : [];
    const names = await this.work.names(user.tenantId, [...c.counterIds, c.createdBy, c.submittedBy, c.decidedBy, ...rows.flatMap((x) => [x.countedBy, ...x.earlier.map((e) => e.by)]), ...events.map((e) => e.userId), ...waiting]);
    const name = (x: string | null) => (x ? (names.get(x) ?? null) : null);
    const counted = rows.filter((x) => x.counted !== null);
    return {
      id: c.id, number: c.number, name: c.name, status: c.status, surprise: c.surprise, scope: c.scope, blind: c.blind, location: { id: c.locationId, name: place?.name ?? '' }, branchId: c.branchId, dueOn: c.dueOn, note: c.note, recounts: c.recounts,
      startedAt: c.createdAt, startedBy: name(c.createdBy), submittedAt: c.submittedAt, submittedBy: name(c.submittedBy), decidedAt: c.decidedAt, decidedBy: name(c.decidedBy),
      counters: c.counterIds.map((x) => name(x)).filter(Boolean), adjustment: adjustment ? { id: c.adjustmentId, number: adjustment.number } : null, waitingFor: r.outside && !system ? [] : waiting.map((x) => name(x)).filter(Boolean),
      seesSystem: system, canFill: r.fill, canDecide: r.decide, alone: r.alone, canCancel: r.start && ['counting', 'submitted'].includes(c.status) && (!c.surprise || (await ownersOf(this.db, user.tenantId)).includes(user.userId)), outsideOnly: system && r.outside, canTakeBack: c.status === 'submitted' && c.submittedBy === user.userId,
      totals: {
        lines: rows.length, counted: counted.length, recount: rows.filter((x) => x.recount).length,
        ...(system && { matched: counted.filter((x) => x.difference === 0).length, short: counted.filter((x) => x.difference! < 0).length, over: counted.filter((x) => x.difference! > 0).length }),
      },
      lines: rows.map((x) => ({
        ...x, countedByName: name(x.countedBy), earlier: x.earlier.map((e) => ({ ...e, by: name(e.by), expected: system ? e.expected : null })),
        ...(!system && { expected: null, onHand: null, difference: null }),
      })),
      history: events.map((e) => ({ id: e.id, what: e.what, note: e.note, by: name(e.userId), at: e.createdAt })),
    };
  }

  private async rows(c: StockCount): Promise<SheetLine[]> {
    const rows = await this.db.query(
      `SELECT x.id, x.position, x.product_id AS "productId", p.name AS product, p.sku, p.barcode, g.name AS category, p.unit_code AS unit, NOT coalesce(u.allows_decimals, false) AS "wholeOnly", x.batch_id AS "batchId", b.batch_number AS batch, b.expires_at::text AS "expiresAt",
         x.counted, x.expected, x.note, x.counted_by AS "countedBy", x.counted_at AS "countedAt", x.added, x.recount, x.earlier, coalesce(s.on_hand, 0) AS "onHand"
       FROM stock_count_lines x JOIN products p ON p.id = x.product_id LEFT JOIN product_categories g ON g.id = p.category_id LEFT JOIN units u ON u.tenant_id = x.tenant_id AND u.code = p.unit_code LEFT JOIN batches b ON b.id = x.batch_id
       LEFT JOIN stock_balances s ON s.tenant_id = x.tenant_id AND s.product_id = x.product_id AND s.location_id = $2 AND s.batch_id IS NOT DISTINCT FROM x.batch_id
       WHERE x.count_id = $1 ORDER BY x.position`, [c.id, c.locationId]);
    const n = (v: string | null) => (v === null ? null : Number(v));
    return rows.map((x: any) => ({ ...x, countedByName: null, counted: n(x.counted), expected: n(x.expected), onHand: c.status === 'submitted' ? n(x.onHand) : null, difference: x.counted === null ? null : round3(Number(x.counted) - Number(x.expected)) }));
  }

  private async deciders(tenantId: string, c: StockCount, makers: Set<string>): Promise<string[]> {
    const outsiders = await this.outsiders(this.db.manager, c);
    if (outsiders) return outsiders.filter((id) => !makers.has(id));
    const l = c.submittedBy && (await this.settings.isModuleEnabled(tenantId, 'staff')) ? await this.work.lines(tenantId, await this.work.today(tenantId)) : null;
    const first = l ? this.work.firstDeciders(l, c.submittedBy!).filter((id) => !makers.has(id)) : [];
    if (first.length) return first;
    return (await this.holders(tenantId, 'counts.approve', c.branchId)).filter((id) => !makers.has(id));
  }

  // =================================================================== steps

  /** A count nobody knew about: started by Atlas, for one person, today. Returns its number. */
  async startSurprise(tenantId: string, place: { id: string; branchId: string; name: string }, productIds: string[], counterId: string): Promise<{ id: string; number: string }> {
    const c = await this.db.transaction(async (m) => {
      await m.query('SELECT 1 FROM locations WHERE id = $1 FOR UPDATE', [place.id]);
      const found: { productId: string; batchId: string | null }[] = await m.query(
        `SELECT p.id AS "productId", b.batch_id AS "batchId" FROM products p JOIN stock_balances b ON b.product_id = p.id AND b.tenant_id = p.tenant_id AND b.location_id = $2 AND (b.on_hand <> 0 OR b.reserved <> 0) LEFT JOIN batches t ON t.id = b.batch_id
          WHERE p.tenant_id = $1 AND p.id = ANY($3::uuid[]) ORDER BY p.name, t.expires_at NULLS LAST, t.batch_number LIMIT ${MAX_LINES}`, [tenantId, place.id, productIds]);
      if (!found.length) throw CountErrors.nothingToCount();
      await this.assertFree(m, tenantId, place.id, productIds);
      const [{ today }] = await m.query(`SELECT (now() AT TIME ZONE timezone)::date::text AS today FROM organisation_settings WHERE tenant_id = $1`, [tenantId]);
      const c = await m.save(m.create(StockCount, { tenantId, number: await this.sequences.next(tenantId, 'CNT', m), name: 'Surprise count', locationId: place.id, branchId: place.branchId, scope: 'products', blind: true, surprise: true, counterIds: [counterId], dueOn: today, note: null, createdBy: null }));
      await m.insert(StockCountLine, found.map((x, position) => ({ tenantId, countId: c.id, position, ...x })));
      await m.insert(StockCountEvent, { tenantId, countId: c.id, what: 'started', note: 'By Atlas, by chance', userId: null });
      return c;
    });
    await this.audit.record({ tenantId, actorUserId: null, action: 'stock_count.started', entityType: 'stock_count', entityId: c.id, details: { number: c.number, warehouse: place.name, surprise: true } });
    await this.notices.tell(tenantId, [counterId], { title: `Surprise count at ${place.name}: please count now`, detail: `Atlas picked you by chance. ${productIds.length === 1 ? 'One product' : `${productIds.length} products`}, straight away.`, href: countHref(c.id), email: true });
    return { id: c.id, number: c.number };
  }

  async start(user: AuthUser, dto: StartCountDto) {
    const place = await this.locations.assertActiveLocation(user.tenantId, dto.locationId, await this.access.requireScope(user, 'counts.start'));
    if (dto.counterIds.length) {
      const may = await this.holders(user.tenantId, 'counts.fill', place.branchId);
      if (dto.counterIds.some((id) => !may.includes(id))) throw CountErrors.person();
    }
    const id = await this.db.transaction(async (m) => {
      await m.query('SELECT 1 FROM locations WHERE id = $1 FOR UPDATE', [place.id]); // two sheets started at once can't both take a product
      const found: { productId: string; batchId: string | null }[] = await m.query(
        `SELECT p.id AS "productId", b.batch_id AS "batchId" FROM products p LEFT JOIN product_categories g ON g.id = p.category_id
           LEFT JOIN stock_balances b ON b.product_id = p.id AND b.tenant_id = p.tenant_id AND b.location_id = $2 AND (b.on_hand <> 0 OR b.reserved <> 0) LEFT JOIN batches t ON t.id = b.batch_id
         WHERE p.tenant_id = $1 AND (b.id IS NOT NULL OR ($4::uuid[] IS NOT NULL AND NOT p.is_batch_tracked)) AND ($3::uuid[] IS NULL OR p.category_id IN (WITH RECURSIVE x AS (SELECT id FROM product_categories WHERE tenant_id = $1 AND id = ANY($3) UNION SELECT k.id FROM product_categories k JOIN x ON k.parent_id = x.id) SELECT id FROM x)) AND ($4::uuid[] IS NULL OR p.id = ANY($4))
         ORDER BY g.name NULLS LAST, p.name, t.expires_at NULLS LAST, t.batch_number LIMIT ${MAX_LINES + 1}`,
        [user.tenantId, place.id, dto.scope === 'categories' ? dto.categoryIds : null, dto.scope === 'products' ? dto.productIds : null]);
      if (!found.length) throw CountErrors.nothingToCount();
      if (found.length > MAX_LINES) throw CountErrors.tooBig(found.length, MAX_LINES);
      await this.assertFree(m, user.tenantId, place.id, found.map((x) => x.productId));
      const c = await m.save(m.create(StockCount, {
        tenantId: user.tenantId, number: await this.sequences.next(user.tenantId, 'CNT', m), name: dto.name ?? null, locationId: place.id, branchId: place.branchId, scope: dto.scope, blind: dto.blind,
        counterIds: dto.counterIds, dueOn: dto.dueOn ?? null, note: dto.note ?? null, createdBy: user.userId,
      }));
      await m.insert(StockCountLine, found.map((x, position) => ({ tenantId: user.tenantId, countId: c.id, position, ...x })));
      await this.event(m, user, c.id, 'started');
      return c.id;
    });
    const c = await this.db.getRepository(StockCount).findOneByOrFail({ id });
    await this.record(user, 'started', c, { warehouse: place.name });
    await this.notices.tell(user.tenantId, c.counterIds.filter((x) => x !== user.userId), { title: `Stock to count: ${c.name ?? c.number}`, detail: `At ${place.name}${c.dueOn ? `, by ${plainDay(c.dueOn)}` : ''}.`, href: countHref(id), email: true });
    return this.after(user, id);
  }

  private async assertFree(m: EntityManager, tenantId: string, locationId: string, productIds: string[], except?: string) {
    const [taken] = await m.query(
      `SELECT p.name, c.number FROM stock_count_lines x JOIN stock_counts c ON c.id = x.count_id JOIN products p ON p.id = x.product_id
       WHERE c.tenant_id = $1 AND c.location_id = $2 AND c.status IN ('counting', 'submitted') AND x.product_id = ANY($3::uuid[]) AND ($4::uuid IS NULL OR c.id <> $4) LIMIT 1`, [tenantId, locationId, productIds, except ?? null]);
    if (taken) throw CountErrors.overlaps(taken.name, taken.number);
  }

  /** Whoever started a count may not be able to open it (no "View stock counts"): then its number is enough. */
  private async after(user: AuthUser, id: string) {
    return this.get(user, id).catch(async () => ({ id, number: (await this.db.getRepository(StockCount).findOneByOrFail({ id })).number }));
  }

  /** Runs one change while nobody else can change the same sheet. */
  private async change<T>(user: AuthUser, id: string, work: (m: EntityManager, c: StockCount, r: Rights) => Promise<T>): Promise<T> {
    return this.db.transaction(async (m) => {
      const { c, r } = await this.find(user, id, m, true);
      return work(m, c, r);
    });
  }
  private mayFill(c: StockCount, r: Rights) {
    if (c.status !== 'counting') throw CountErrors.notCounting(c.number);
    if (!r.fill) throw CountErrors.notCounter();
  }

  /** Saves what was counted, a few lines at a time. What the system says is noted at that moment. */
  async save(user: AuthUser, id: string, given: CountedLineDto[]) {
    return this.change(user, id, async (m, c, r) => {
      this.mayFill(c, r);
      const ids = given.map((x) => x.id);
      const known: { id: string; product: string; unit: string; whole: boolean }[] = await m.query(
        `SELECT x.id, p.name AS product, p.unit_code AS unit, NOT coalesce(u.allows_decimals, false) AS whole FROM stock_count_lines x JOIN products p ON p.id = x.product_id LEFT JOIN units u ON u.tenant_id = x.tenant_id AND u.code = p.unit_code WHERE x.count_id = $1 AND x.id = ANY($2::uuid[])`, [id, ids]);
      const of = new Map(known.map((k) => [k.id, k]));
      for (const x of given) {
        const k = of.get(x.id);
        if (!k) throw CountErrors.lineNotFound();
        if (x.counted !== null && k.whole && !Number.isInteger(x.counted)) throw CountErrors.wholeOnly(k.product, k.unit);
      }
      await this.write(m, user, c, given);
      const [t] = await m.query('SELECT count(*)::int AS lines, count(counted)::int AS counted, count(*) FILTER (WHERE recount)::int AS recount FROM stock_count_lines WHERE count_id = $1', [id]);
      return { saved: given.length, totals: t };
    });
  }

  private write(m: EntityManager, user: AuthUser, c: StockCount, given: CountedLineDto[]) {
    return m.query(
      `UPDATE stock_count_lines x SET counted = g.counted, note = CASE WHEN g.noted THEN g.note ELSE x.note END,
         expected = CASE WHEN g.counted IS NULL THEN NULL WHEN g.counted IS DISTINCT FROM x.counted THEN coalesce((SELECT b.on_hand FROM stock_balances b WHERE b.tenant_id = x.tenant_id AND b.product_id = x.product_id AND b.location_id = $3 AND b.batch_id IS NOT DISTINCT FROM x.batch_id), 0) ELSE x.expected END,
         counted_by = CASE WHEN g.counted IS NULL THEN NULL WHEN g.counted IS DISTINCT FROM x.counted THEN $4::uuid ELSE x.counted_by END,
         counted_at = CASE WHEN g.counted IS NULL THEN NULL WHEN g.counted IS DISTINCT FROM x.counted THEN now() ELSE x.counted_at END,
         recount = CASE WHEN g.counted IS NULL THEN jsonb_array_length(x.earlier) > 0 ELSE false END, updated_at = now()
       FROM jsonb_to_recordset($2::jsonb) AS g(id uuid, counted numeric, note text, noted boolean) WHERE x.id = g.id AND x.count_id = $1`,
      [c.id, JSON.stringify(given.map((x) => ({ id: x.id, counted: x.counted, note: x.note ?? null, noted: x.note !== undefined }))), c.locationId, user.userId]);
  }

  /** Something on the shelf that wasn't on the sheet. */
  async addLine(user: AuthUser, id: string, dto: AddLineDto) {
    await this.change(user, id, async (m, c, r) => {
      this.mayFill(c, r);
      const [p] = await m.query('SELECT name, is_batch_tracked AS batched FROM products WHERE id = $1 AND tenant_id = $2', [dto.productId, user.tenantId]);
      if (!p) throw CountErrors.lineNotFound();
      if (p.batched || dto.batchId) await this.adjustments.assertBatch(m, user.tenantId, dto.productId, dto.batchId ?? null);
      const same = await m.query('SELECT 1 FROM stock_count_lines WHERE count_id = $1 AND product_id = $2 AND batch_id IS NOT DISTINCT FROM $3', [id, dto.productId, dto.batchId ?? null]);
      if (same.length) throw CountErrors.onSheet(p.name);
      await m.query('SELECT 1 FROM locations WHERE id = $1 FOR UPDATE', [c.locationId]);
      await this.assertFree(m, user.tenantId, c.locationId, [dto.productId], id);
      const [{ last }] = await m.query('SELECT coalesce(max(position), -1)::int AS last FROM stock_count_lines WHERE count_id = $1', [id]);
      if (last + 2 > MAX_LINES) throw CountErrors.tooBig(last + 2, MAX_LINES);
      await m.insert(StockCountLine, { tenantId: user.tenantId, countId: id, position: last + 1, productId: dto.productId, batchId: dto.batchId ?? null, added: true });
    });
    return this.get(user, id);
  }
  async removeLine(user: AuthUser, id: string, lineId: string) {
    await this.change(user, id, async (m, c, r) => {
      this.mayFill(c, r);
      const line = await m.findOneBy(StockCountLine, { id: lineId, countId: id });
      if (!line) throw CountErrors.lineNotFound();
      if (!line.added || line.earlier.length) throw CountErrors.onlyAdded();
      await m.delete(StockCountLine, { id: lineId });
    });
    return this.get(user, id);
  }

  async submit(user: AuthUser, id: string, dto: SubmitCountDto) {
    const c = await this.change(user, id, async (m, c, r) => {
      this.mayFill(c, r);
      const [t] = await m.query('SELECT count(*)::int AS lines, count(counted)::int AS counted, count(*) FILTER (WHERE recount)::int AS recount FROM stock_count_lines WHERE count_id = $1', [id]);
      if (!t.counted) throw CountErrors.nothingCounted();
      if (t.recount) throw CountErrors.recountFirst(t.recount);
      if (t.counted < t.lines && !dto.partial) throw CountErrors.notFinished(t.lines - t.counted);
      await m.update(StockCount, { id }, { status: 'submitted', submittedBy: user.userId, submittedAt: new Date() });
      await this.event(m, user, id, 'submitted', dto.note);
      return c;
    });
    await this.record(user, 'submitted', c);
    const now = await this.db.getRepository(StockCount).findOneByOrFail({ id }), r = await this.rights(user, now);
    const names = await this.work.names(user.tenantId, [user.userId]);
    await this.notices.tell(user.tenantId, await this.deciders(user.tenantId, now, r.makers), { title: `${c.number} is counted and waits for you`, detail: `${names.get(user.userId) ?? 'Somebody'} counted ${c.name ?? 'the stock'}. Check the differences, then approve it or ask for a recount.`, href: countHref(id), email: true });
    return this.get(user, id);
  }

  /** Whoever sent it noticed a mistake before the decision. */
  async takeBack(user: AuthUser, id: string) {
    const c = await this.change(user, id, async (m, c) => {
      if (c.status !== 'submitted') throw CountErrors.notSubmitted(c.number);
      if (c.submittedBy !== user.userId) throw CountErrors.notYours();
      await m.update(StockCount, { id }, { status: 'counting', submittedBy: null, submittedAt: null });
      await this.event(m, user, id, 'taken_back');
      return c;
    });
    await this.record(user, 'taken_back', c);
    return this.get(user, id);
  }

  /** Sends lines back to be counted again. What was counted before is kept with the line. */
  async recount(user: AuthUser, id: string, dto: RecountDto) {
    const c = await this.change(user, id, async (m, c, r) => {
      this.mayDecide(user, c, r);
      const [, n] = await m.query(
        `UPDATE stock_count_lines SET earlier = earlier || jsonb_build_array(jsonb_build_object('counted', counted, 'expected', expected, 'by', counted_by, 'at', counted_at)), counted = NULL, expected = NULL, counted_by = NULL, counted_at = NULL, recount = true, updated_at = now()
         WHERE count_id = $1 AND id = ANY($2::uuid[]) AND counted IS NOT NULL`, [id, dto.lineIds]);
      if (n !== dto.lineIds.length) throw CountErrors.lineNotFound();
      await m.update(StockCount, { id }, { status: 'counting', submittedBy: null, submittedAt: null, recounts: c.recounts + 1 });
      await this.event(m, user, id, 'recount', `${lines(n)}: ${dto.note}`.slice(0, 500));
      return c;
    });
    await this.record(user, 'recount', c, { lines: dto.lineIds.length, note: dto.note });
    await this.notices.tell(user.tenantId, [c.submittedBy, ...c.counterIds], { title: `Please count again: ${lines(dto.lineIds.length)} of ${c.number}`, detail: dto.note, href: countHref(id), email: true });
    return this.after(user, id);
  }

  private mayDecide(user: AuthUser, c: StockCount, r: Rights) {
    if (c.status !== 'submitted') throw CountErrors.notSubmitted(c.number);
    if (r.decide) return;
    throw r.makers.has(user.userId) ? CountErrors.ownCount() : r.outside ? CountErrors.outsideOnly() : CountErrors.notDecider();
  }

  /** The only step that changes stock: each difference is put right, on top of whatever moved since. */
  async approve(user: AuthUser, id: string, note?: string | null) {
    const { c, changed } = await this.change(user, id, async (m, c, r) => {
      this.mayDecide(user, c, r);
      const counted = (await m.find(StockCountLine, { where: { countId: id }, order: { position: 'ASC' } })).filter((x) => x.counted !== null);
      const rows = counted.map((x) => ({ productId: x.productId, batchId: x.batchId, counted: x.counted!, change: round3(x.counted! - x.expected!) }));
      const adjustmentId = await this.adjustments.fromCount(m, user, { locationId: c.locationId, branchId: c.branchId, number: c.number, lines: rows }, ({ product, available, needed }) => CountErrors.heldForOrders(product.name, `${qty(needed)} ${product.unitCode}`, `${qty(available)} ${product.unitCode}`));
      await m.update(StockCount, { id }, { status: 'approved', decidedBy: user.userId, decidedAt: new Date(), adjustmentId });
      await this.event(m, user, id, 'approved', note);
      return { c, changed: rows.filter((x) => x.change !== 0).length };
    });
    await this.record(user, 'approved', c, { changed, ...(note && { note }) });
    await this.notices.tell(user.tenantId, [c.submittedBy, c.createdBy].filter((x) => x !== user.userId), { title: `${c.number} is approved`, detail: changed ? `Stock was put right on ${lines(changed)}.` : 'Everything matched. No stock changed.', href: countHref(id) });
    return this.get(user, id);
  }

  async cancel(user: AuthUser, id: string, reason: string) {
    const c = await this.change(user, id, async (m, c, r) => {
      if (!['counting', 'submitted'].includes(c.status)) throw CountErrors.closed(c.number);
      if (!r.start) throw CountErrors.notDecider();
      if (c.surprise && !(await ownersOf(m, user.tenantId)).includes(user.userId)) throw CountErrors.surpriseStays();
      await m.update(StockCount, { id }, { status: 'cancelled', decidedBy: user.userId, decidedAt: new Date() });
      await this.event(m, user, id, 'cancelled', reason);
      return c;
    });
    await this.record(user, 'cancelled', c, { reason });
    await this.notices.tell(user.tenantId, [c.submittedBy, ...c.counterIds].filter((x) => x !== user.userId), { title: `${c.number} is cancelled`, detail: reason, href: countHref(id) });
    return this.after(user, id);
  }

  private event(m: EntityManager, user: AuthUser, countId: string, what: StockCountEvent['what'], note?: string | null) {
    return m.insert(StockCountEvent, { tenantId: user.tenantId, countId, what, note: note ?? null, userId: user.userId });
  }
  private record(user: AuthUser, what: string, c: StockCount, details: Record<string, unknown> = {}) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: `stock_count.${what}`, entityType: 'stock_count', entityId: c.id, details: { number: c.number, ...details } });
  }
}
