/**
 * RunsService: real jobs that follow a process.
 *   Steps go in order: the first one that isn't finished is the current one.
 *   A step tied to a real event (the order is confirmed, the goods left...) finishes by itself, even ahead of its turn.
 *   People finish the others. A step that needs a check waits for a second person.
 *   Everything that happens is kept in the job's history and in the audit log.
 */
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { AccessService, BranchScope } from '../access/access.service';
import { SettingsService } from '../settings/settings.service';
import { actualsOf, Facts, factsOf, shipmentsOf } from './facts';
import { ChangeRunDto, EstimateDto, LinkDto, ListRunsQuery, PlacesQuery, RecordsQuery, StartRunDto, StepActionDto } from './process.dto';
import { LinkType, PlannedGoods, Process, ProcessRun, ProcessRunEvent, ProcessRunLink, ProcessRunStep, ProcessVersion, RunEventKind, StepDef } from './process.entity';
import { openCounts } from './goods.book';
import { ProcessCount, ProcessGoods } from './goods.entity';
import { goodsView, onlyCounts } from './goods.view';
import { ProcessErrors } from './processes.errors';
import { PlansService, TimedStep } from './plans.service';
import { namesOf, othersCan, othersCanApprove, ProcessesService } from './processes.service';

const MINUTE = 60_000;
/** Where each kind of record lives, who may see it, and the lines to plan the goods from. */
const RECORDS: Record<LinkType, { table: string; permission: string; module: string; branches: string[]; lines?: [table: string, key: string, quantity: string]; only?: string }> = {
  order: { table: 'orders', permission: 'orders.view', module: 'orders', branches: ['branch_id'], lines: ['order_lines', 'order_id', 'quantity'] },
  shipment: { table: 'shipments', permission: 'shipments.view', module: 'shipments', branches: ['branch_id'], lines: ['shipment_lines', 'shipment_id', 'quantity_planned'] },
  transfer: { table: 'transfers', permission: 'transfers.view', module: 'transfers', branches: ['source_branch_id', 'destination_branch_id'], lines: ['transfer_lines', 'transfer_id', 'quantity_requested'] },
  goods_receipt: { table: 'goods_receipts', permission: 'inventory.view', module: 'stock_records', branches: ['branch_id'] },
  production: { table: 'production_receipts', permission: 'production.view', module: 'production', branches: ['branch_id'] },
  handover: { table: 'handovers', permission: 'handovers.make', module: 'production', branches: ['branch_id'], only: `stage::text = 'production'` },
};
/** Not ended: planned for later, or running. */
const ACTIVE = `r.status IN ('planned','running')`;
const open = (s: ProcessRunStep) => s.status !== 'done' && s.status !== 'skipped';
const LATE = `(r.status = 'running' AND (r.due_on < (now() AT TIME ZONE os.timezone)::date OR EXISTS (SELECT 1 FROM process_run_steps x WHERE x.run_id = r.id AND x.status IN ('active','checking') AND x.planned_at < now())))`;
const PROBLEM = `(r.status = 'running' AND EXISTS (SELECT 1 FROM process_run_steps x WHERE x.run_id = r.id AND x.problem IS NOT NULL))`;
const CHECKING = `(r.status = 'running' AND EXISTS (SELECT 1 FROM process_run_steps x WHERE x.run_id = r.id AND x.status = 'checking'))`;
const COUNTS = (status: string) => `(r.status = 'running' AND EXISTS (SELECT 1 FROM process_counts c WHERE c.run_id = r.id AND c.status = '${status}'))`;
const SHOW: Record<string, string> = { open: ACTIVE, to_count: COUNTS('open'), to_approve: COUNTS('counted'), planned: `r.status = 'planned'`, running: `r.status = 'running'`, late: LATE, problem: PROBLEM, checking: CHECKING, done: `r.status = 'done'`, cancelled: `r.status = 'cancelled'` };

@Injectable()
export class RunsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly plans: PlansService,
    private readonly processes: ProcessesService,
  ) {}

  // ==================================================================== seeing

  private filter(tenantId: string, scope: BranchScope, branchId?: string) {
    const params: unknown[] = [tenantId];
    const where = ['r.tenant_id = $1'];
    const add = (sql: (n: string) => string, value: unknown) => where.push(sql(`$${params.push(value)}`));
    // Goods on their way to a branch are its business too.
    if (scope !== 'all') add((n) => `(r.branch_id = ANY(${n}) OR EXISTS (SELECT 1 FROM process_counts c WHERE c.run_id = r.id AND c.branch_id = ANY(${n})))`, scope);
    if (branchId) add((n) => `(r.branch_id = ${n} OR EXISTS (SELECT 1 FROM process_counts c WHERE c.run_id = r.id AND c.branch_id = ${n}))`, branchId);
    return { params, where, add };
  }

  async list(user: AuthUser, q: ListRunsQuery, scope: BranchScope) {
    const tenantId = user.tenantId;
    const { params, where, add } = this.filter(tenantId, scope, q.branchId);
    if (q.q) add((n) => `(r.title ILIKE ${n} OR r.number ILIKE ${n} OR p.name ILIKE ${n} OR EXISTS (SELECT 1 FROM process_run_links k WHERE k.run_id = r.id AND k.label ILIKE ${n}))`, `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    if (q.processId) add((n) => `r.process_id = ${n}`, q.processId);
    if (q.recordType && q.recordId) {
      const type = `$${params.push(q.recordType)}`;
      add((n) => `EXISTS (SELECT 1 FROM process_run_links k WHERE k.run_id = r.id AND k.record_type = ${type} AND k.record_id = ${n})`, q.recordId);
    }
    if (q.show) where.push(SHOW[q.show]);
    const from = `FROM process_runs r JOIN processes p ON p.id = r.process_id JOIN organisation_settings os ON os.tenant_id = r.tenant_id WHERE ${where.join(' AND ')}`;
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${from}`, params);
    const data = await this.db.query(
      `SELECT r.id, r.number, r.title, r.status, r.branch_id AS "branchId", coalesce(r.starts_on, (r.created_at AT TIME ZONE os.timezone)::date)::text AS "startsOn", r.due_on::text AS "dueOn",
              (SELECT (max(x.planned_at) AT TIME ZONE os.timezone)::date::text FROM process_run_steps x WHERE x.run_id = r.id) AS "endsOn", coalesce(r.begun_at, r.created_at) AS "startedAt", r.finished_at AS "finishedAt", p.name AS process, r.has_goods AS "hasGoods", r.started_by AS "startedBy", EXISTS (SELECT 1 FROM process_counts c WHERE c.run_id = r.id AND c.kind = 'in' AND c.status = 'open') AS "comingIn", r.goods,
              ${COUNTS('open')} AS "toCount", ${COUNTS('counted')} AS "toApprove",
              ${LATE} AS late, ${PROBLEM} AS problem, ${CHECKING} AS checking,
              (SELECT count(*)::int FROM process_run_steps x WHERE x.run_id = r.id) AS steps,
              (SELECT count(*)::int FROM process_run_steps x WHERE x.run_id = r.id AND x.status IN ('done','skipped')) AS finished,
              (SELECT x.name FROM process_run_steps x WHERE x.run_id = r.id AND x.status IN ('active','checking') ORDER BY x.position LIMIT 1) AS step
         ${from} ORDER BY ${ACTIVE} DESC, CASE WHEN ${ACTIVE} THEN r.due_on END, r.created_at DESC, r.id LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`,
      params,
    );
    // How many should come isn't told to whoever may still count them.
    const held = await this.access.getAccess(tenantId, user.userId), counts = held.has('processes.count');
    const rows = data.map(({ comingIn, startedBy, ...r }: any) => ({ ...r, goods: (comingIn && counts && startedBy !== user.userId) || onlyCounts(user, held, { ...r, startedBy }) ? r.goods.map((g: PlannedGoods) => ({ ...g, planned: null })) : r.goods }));
    return { data: rows, total, page: q.page, limit: q.limit };
  }

  /** Every approved count, line by line: what should have been there, what was, who counted and who agreed. For the file. */
  async counts(user: AuthUser, q: ListRunsQuery, scope: BranchScope) {
    const { params, where, add } = this.filter(user.tenantId, scope, q.branchId);
    if (q.q) add((n) => `(r.title ILIKE ${n} OR r.number ILIKE ${n})`, `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    if (q.processId) add((n) => `r.process_id = ${n}`, q.processId);
    if (q.show) where.push(SHOW[q.show]);
    const from = `FROM process_counts c JOIN process_runs r ON r.id = c.run_id JOIN process_run_steps s ON s.id = c.step_id JOIN organisation_settings os ON os.tenant_id = r.tenant_id CROSS JOIN LATERAL jsonb_array_elements(c.lines) l WHERE c.status = 'approved' AND ${where.join(' AND ')}`;
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${from}`, params);
    const rows: { countId: string; gap: number; reason: string | null; payer: string | null }[] = await this.db.query(
      `SELECT c.id AS "countId", r.number, r.title, s.name AS step, c.branch_id AS "branchId", c.location_id AS "locationId", (SELECT number FROM orders WHERE id = c.order_id AND tenant_id = c.tenant_id) AS "order", l->>'name' AS product, l->>'unit' AS unit, (l->>'expected')::float8 AS expected, (l->>'counted')::float8 AS counted,
              round((l->>'counted')::numeric - (l->>'expected')::numeric, 3)::float8 AS gap, (SELECT full_name FROM users WHERE id = c.counted_by) AS "countedBy", c.counted_at AS "countedAt", (SELECT full_name FROM users WHERE id = c.approved_by) AS "approvedBy", c.approved_at AS "approvedAt",
              jsonb_array_length(c.rounds) + 1 AS times, c.gap_reason AS reason, c.payer, c.payer_name AS "payerName", c.pay_amount::float8 AS "payAmount", c.paid_at AS "paidAt"
         ${from} ORDER BY c.approved_at DESC, c.id, l->>'name' LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, params);
    // Reason and payer belong to what differs, never to goods that were all there. One amount covers a whole count, so it is written once.
    const paid = new Set<string>();
    const data = rows.map(({ countId, ...x }) => {
      const first = x.gap < 0 && !paid.has(countId);
      if (first) paid.add(countId);
      return { ...x, ...(!x.gap && { reason: null }), ...(x.gap >= 0 && { payer: null, payerName: null, paidAt: null }), ...(!first && { payAmount: null }) };
    });
    return { data, total, page: q.page, limit: q.limit };
  }

  async summary(tenantId: string, branchId: string | undefined, scope: BranchScope) {
    const { params, where } = this.filter(tenantId, scope, branchId);
    const [row] = await this.db.query(
      `SELECT count(*) FILTER (WHERE r.status = 'planned')::int AS planned, count(*) FILTER (WHERE r.status = 'running')::int AS running, count(*) FILTER (WHERE ${LATE})::int AS late, count(*) FILTER (WHERE ${PROBLEM})::int AS problem,
              count(*) FILTER (WHERE ${CHECKING})::int AS checking, count(*) FILTER (WHERE ${COUNTS('open')})::int AS "toCount", count(*) FILTER (WHERE ${COUNTS('counted')})::int AS "toApprove", count(*) FILTER (WHERE r.status = 'done' AND r.finished_at > now() - interval '30 days')::int AS "done30"
         FROM process_runs r JOIN organisation_settings os ON os.tenant_id = r.tenant_id WHERE ${where.join(' AND ')}`,
      params,
    );
    return row;
  }

  /** For the bell: problems and steps to check, in the branches this person may act in. */
  /** For the bell: counts this person can make, or approve. */
  async counting(user: AuthUser, count: BranchScope | null, approve: BranchScope | null): Promise<{ id: string; countId: string; title: string; step: string; status: string; at: Date }[]> {
    if (!count && !approve) return [];
    const branches = (s: BranchScope | null) => (s === 'all' ? null : (s ?? []));
    return this.db.query(
      `SELECT r.id, c.id AS "countId", r.title, s.name AS step, c.status, c.updated_at AS at FROM process_counts c JOIN process_runs r ON r.id = c.run_id JOIN process_run_steps s ON s.id = c.step_id
        WHERE c.tenant_id = $1 AND r.status = 'running' AND (
              (c.status = 'open' AND ($3::uuid[] IS NULL OR c.branch_id = ANY($3)) AND NOT (c.kind = 'in' AND r.started_by IS NOT DISTINCT FROM $2)
                AND NOT (c.kind = 'arrive' AND EXISTS (SELECT 1 FROM process_counts x WHERE x.run_id = c.run_id AND x.kind = 'send' AND x.record_id = c.record_id AND x.counted_by = $2)))
           OR (c.status = 'counted' AND c.counted_by IS DISTINCT FROM $2 AND ($4::uuid[] IS NULL OR c.branch_id = ANY($4))))
        ORDER BY c.updated_at DESC LIMIT 20`,
      [user.tenantId, user.userId, branches(count), branches(approve)],
    );
  }

  async needing(tenantId: string, scope: BranchScope, checks: BranchScope | null, userId: string): Promise<{ id: string; stepId: string; title: string; step: string; problem: string | null; at: Date }[]> {
    return this.db.query(
      `SELECT r.id, x.id AS "stepId", r.title, x.name AS step, x.problem, coalesce(x.problem_at, x.done_at, x.updated_at) AS at
         FROM process_run_steps x JOIN process_runs r ON r.id = x.run_id
        WHERE r.tenant_id = $1 AND r.status = 'running' AND ($2::uuid[] IS NULL OR r.branch_id = ANY($2))
          AND (x.problem IS NOT NULL OR ($3 AND x.status = 'checking' AND x.done_by IS DISTINCT FROM $5 AND ($4::uuid[] IS NULL OR r.branch_id = ANY($4))))
        ORDER BY at DESC LIMIT 20`,
      [tenantId, scope === 'all' ? null : scope, checks !== null, checks === 'all' ? null : checks, userId],
    );
  }

  async get(user: AuthUser, id: string, scope: BranchScope) {
    const m = this.db.manager;
    await this.look(m, user.tenantId, id, scope);
    await this.syncOne(id);
    const run = await this.look(m, user.tenantId, id, scope);
    const held = await this.access.getAccess(user.tenantId, user.userId);
    const [steps, links, events, version, process, actual, lone, shipments] = await Promise.all([
      m.find(ProcessRunStep, { where: { runId: id }, order: { position: 'ASC' } }),
      m.find(ProcessRunLink, { where: { runId: id }, order: { createdAt: 'ASC' } }),
      m.find(ProcessRunEvent, { where: { runId: id }, order: { at: 'ASC' } }),
      m.findOneByOrFail(ProcessVersion, { id: run.versionId }),
      m.findOneByOrFail(Process, { id: run.processId }),
      actualsOf(m, id),
      othersCanApprove(m, user.tenantId, user.userId, run.branchId).then((others) => !others),
      held.has('shipments.view') ? shipmentsOf(m, id) : [],
    ]);
    const name = await namesOf(m, user.tenantId, [run.startedBy, ...steps.map((s) => s.doneBy), ...events.map((e) => e.actorId)]);
    const goods = await goodsView(m, user, run, held, steps);
    const hides = !!goods?.hidesPlanned;
    const place = run.locationId ? await m.query(`SELECT name FROM locations WHERE id = $1 AND tenant_id = $2`, [run.locationId, user.tenantId]) : [];
    return {
      id, number: run.number, title: run.title, status: run.status, branchId: run.branchId, startsOn: run.startsOn, dueOn: run.dueOn, note: run.note, startedAt: run.begunAt ?? run.createdAt, startedBy: name(run.startedBy), finishedAt: run.finishedAt,
      process: { id: process.id, name: version.name, version: version.version },
      location: run.locationId ? { id: run.locationId, name: place[0]?.name ?? null } : null,
      vehicles: { planned: run.plannedVehicles, actual: actual.vehicles },
      hasGoods: run.hasGoods, counting: goods,
      goods: run.goods.map((g) => ({ ...g, planned: hides ? null : g.planned, ...(actual.goods.find((a) => a.productId === g.productId && (g.productId || a.name === g.name)) ?? { made: 0, received: 0, left: 0, delivered: 0 }), ...(goods && !goods.flow && { made: null, received: null, left: null, delivered: null }), productId: g.productId, name: g.name })),
      steps: steps.map((s) => ({
        id: s.id, name: s.name, help: s.help, minutes: s.minutes, doneWhen: s.doneWhen, needsCheck: s.needsCheck, goods: s.goods, shared: s.shared, status: s.status, plannedAt: s.plannedAt, startedAt: s.startedAt, doneAt: s.doneAt,
        doneBy: name(s.doneBy), automatic: s.automatic, problem: s.problem, problemAt: s.problemAt,
        late: !!s.plannedAt && s.status !== 'skipped' && (s.doneAt ?? (run.status === 'running' ? new Date() : s.plannedAt)) > s.plannedAt,
        /** Checking your own step is only possible when nobody else can. */
        mayCheck: s.status === 'checking' && (s.doneBy !== user.userId || lone),
      })),
      /** What drives for it: linked, or of a linked order or transfer. */
      shipments,
      links: links.map((l) => ({ id: l.id, recordType: l.recordType, recordId: l.recordId, label: l.label })),
      history: events.map((e) => ({ id: e.id, kind: e.kind, about: e.about, note: (hides && e.kind === 'changed') || (goods && !goods.flow && e.kind === 'approved') ? null : e.note, by: name(e.actorId), at: e.at })),
      shareUrl: run.shareToken && this.shareUrl(run.shareToken),
    };
  }
  private shareUrl(token: string) {
    return `${(this.config.get<string>('WEB_APP_URL') ?? '').replace(/\/$/, '')}/r/${token}`;
  }

  /** What a customer sees on the shared page: only the steps marked for them, no names, notes or amounts. */
  async shared(token: string) {
    const run = /^[\w-]{20,40}$/.test(token) ? await this.db.manager.findOneBy(ProcessRun, { shareToken: token }) : null;
    if (!run) throw ProcessErrors.shareClosed();
    await this.syncOne(run.id);
    const [[b], steps, now] = await Promise.all([
      this.db.query(`SELECT o.trading_name AS name, o.logo_url AS "logoUrl", o.brand_color AS "brandColor", o.contact_phone AS phone, o.contact_email AS email, o.timezone, t.status FROM organisation_settings o JOIN tenants t ON t.id = o.tenant_id WHERE o.tenant_id = $1`, [run.tenantId]),
      this.db.manager.find(ProcessRunStep, { where: { runId: run.id, shared: true }, order: { position: 'ASC' } }),
      this.db.manager.findOneByOrFail(ProcessRun, { id: run.id }),
    ]);
    if (b?.status === 'suspended') throw ProcessErrors.shareClosed();
    const { status: _, ...business } = b;
    return { business, number: run.number, title: run.title, status: now.status, dueOn: run.dueOn, steps: steps.filter((s) => s.status !== 'skipped').map((s) => ({ name: s.name, status: s.status === 'done' ? 'done' : s.status === 'waiting' ? 'waiting' : 'active', at: s.doneAt && s.status === 'done' ? s.doneAt : null })) };
  }

  // =================================================================== starting

  async start(user: AuthUser, dto: StartRunDto, scope: BranchScope) {
    if (scope !== 'all' && !scope.includes(dto.branchId)) throw ProcessErrors.branch();
    const [branch] = await this.db.query(`SELECT 1 FROM branches WHERE id = $1 AND tenant_id = $2 AND status = 'active'`, [dto.branchId, user.tenantId]);
    if (!branch) throw ProcessErrors.branch();
    if (dto.locationId) await this.assertPlace(user.tenantId, dto.locationId);
    const { links, goods } = await this.about(user, dto);
    if (dto.startsOn && dto.dueOn && dto.dueOn < dto.startsOn) throw ProcessErrors.endsBeforeStart();
    const today = await this.plans.today(user.tenantId);
    const later = !!dto.startsOn && dto.startsOn > today;
    const processId = dto.processId ?? (await this.processes.fromTemplate(user, dto.template));

    const p = await this.db.manager.findOneBy(Process, { id: processId, tenantId: user.tenantId });
    if (!p) throw ProcessErrors.notFound();
    const v = await this.version(this.db.manager, p);
    const plan = await this.plans.estimate(user, { branchId: dto.branchId, goods, steps: v.steps, versionId: v.id, startsOn: dto.startsOn ?? null, dueOn: dto.dueOn ?? null });

    const counted = v.steps.some((s) => s.goods);
    if (counted && !dto.locationId) throw ProcessErrors.placeNeeded();
    if (dto.supplierPartnerId && !(await this.db.query(`SELECT 1 FROM partners WHERE id = $1 AND tenant_id = $2 AND is_supplier`, [dto.supplierPartnerId, user.tenantId])).length) throw ProcessErrors.recordNotFound();
    // With goods it is a draft first: somebody else opens it.
    const waits = later || counted;

    const id = await this.db.transaction(async (m) => {
      const run = await m.save(ProcessRun, m.create(ProcessRun, {
        tenantId: user.tenantId, number: await this.sequences.next(user.tenantId, 'RUN', m), processId: p.id, versionId: v.id, branchId: dto.branchId, title: dto.title,
        status: waits ? 'planned' : 'running', startsOn: dto.startsOn ?? today, begunAt: waits ? null : new Date(), hasGoods: counted, comesFrom: dto.comesFrom ?? 'bought', supplierPartnerId: dto.supplierPartnerId ?? null, dueOn: dto.dueOn ?? null, goods, locationId: dto.locationId ?? null, plannedVehicles: dto.plannedVehicles ?? null, note: dto.note ?? null, startedBy: user.userId,
      }));
      await m.save(ProcessRunStep, plan.steps.map(({ from: _, ...s }, position) => m.create(ProcessRunStep, { tenantId: user.tenantId, runId: run.id, position, ...s })));
      if (links.length) await m.save(ProcessRunLink, links.map((l) => m.create(ProcessRunLink, { tenantId: user.tenantId, runId: run.id, recordType: l.recordType, recordId: l.recordId, label: l.label })));
      await this.note(m, run, waits ? 'planned' : 'started', null, null, user.userId);
      await this.log(m, user, waits ? 'process_run.planned' : 'process_run.started', run, { process: p.number, version: v.version });
      if (!waits) await this.moveOn(m, run, (await factsOf(m, [run.id])).get(run.id));
      return run.id;
    });
    return this.get(user, id, 'all');
  }

  /** What a plan would need, before it is made. */
  async estimate(user: AuthUser, dto: EstimateDto, scope: BranchScope) {
    if (scope !== 'all' && !scope.includes(dto.branchId)) throw ProcessErrors.branch();
    const { goods } = await this.about(user, dto);
    let steps: StepDef[], versionId: string | null = null;
    if (dto.processId) {
      const p = await this.db.manager.findOneBy(Process, { id: dto.processId, tenantId: user.tenantId });
      if (!p) throw ProcessErrors.notFound();
      const v = await this.version(this.db.manager, p);
      [steps, versionId] = [v.steps, v.id];
    } else steps = (await this.processes.template(user.tenantId, dto.template)).steps;
    return this.plans.estimate(user, { branchId: dto.branchId, goods, steps, versionId, startsOn: dto.startsOn ?? null, dueOn: dto.dueOn ?? null });
  }

  /** What an open plan still needs: what was already made, or already left, isn't asked for again. */
  async needs(user: AuthUser, id: string, scope: BranchScope) {
    const m = this.db.manager;
    const run = await this.find(m, user.tenantId, id, scope);
    // One with goods has its own figures (goods.view.ts), and what is still to come may be hidden.
    if ((run.status !== 'planned' && run.status !== 'running') || run.hasGoods) return null;
    const [steps, actual] = await Promise.all([m.find(ProcessRunStep, { where: { runId: id }, order: { position: 'ASC' } }), actualsOf(m, id)]);
    // Only what is still ahead: goods that were made need no materials, goods that left need no vehicle.
    const ahead = steps.filter(open);
    const making = ahead.some((s) => s.doneWhen === 'goods_made');
    const goods = run.goods.flatMap((g) => {
      const has = actual.goods.find((a) => a.productId === g.productId && (g.productId || a.name === g.name));
      const left = Math.round((g.planned - ((making ? has?.made : has?.left) ?? 0)) * 1000) / 1000;
      return left > 0 ? [{ ...g, planned: left }] : [];
    });
    const { makes, goods: asked, materials, load, money } = await this.plans.estimate(user, { branchId: run.branchId, goods, steps: ahead, versionId: null, startsOn: null, dueOn: null });
    return { makes, goods: asked, materials, load, money };
  }

  async change(user: AuthUser, runId: string, dto: ChangeRunDto, scope: BranchScope) {
    if (dto.locationId) await this.assertPlace(user.tenantId, dto.locationId);
    const goods = dto.goods ? await this.goods(user.tenantId, dto.goods) : [];
    const today = await this.plans.today(user.tenantId);
    const now = await this.find(this.db.manager, user.tenantId, runId, scope);
    // Other goods or another day: the times are worked out again, before anything is locked.
    let steps: TimedStep[] = [];
    if (now.status === 'planned') {
      const v = await this.db.manager.findOneByOrFail(ProcessVersion, { id: now.versionId });
      steps = (await this.plans.estimate(user, { branchId: now.branchId, goods, steps: v.steps, versionId: v.id, startsOn: dto.startsOn ?? today, dueOn: dto.dueOn ?? null })).steps;
    }
    await this.db.transaction(async (m) => {
      const run = await this.going(m, user, runId, scope);
      const same = (a: PlannedGoods[], b: PlannedGoods[]) => a.length === b.length && a.every((g) => b.some((x) => x.productId === g.productId && x.planned === g.planned));
      if (run.hasGoods && !dto.locationId) throw ProcessErrors.placeNeeded();
      if (run.hasGoods && run.status === 'running' && (!same(run.goods, goods) || run.locationId !== dto.locationId)) throw ProcessErrors.goodsFixed();
      // The day it started is history.
      const startsOn = run.status === 'planned' ? (dto.startsOn ?? today) : run.startsOn;
      if (startsOn && dto.dueOn && dto.dueOn < startsOn) throw ProcessErrors.endsBeforeStart();
      const before = { title: run.title, startsOn: run.startsOn, dueOn: run.dueOn, goods: run.goods.map((g) => `${g.planned} ${g.unit} ${g.name}`.trim()) };
      Object.assign(run, { title: dto.title, startsOn, dueOn: dto.dueOn ?? null, goods, locationId: dto.locationId ?? null, plannedVehicles: dto.plannedVehicles ?? null, note: dto.note ?? null });
      if (run.hasGoods && run.status === 'planned') Object.assign(run, { comesFrom: dto.comesFrom ?? run.comesFrom, supplierPartnerId: dto.supplierPartnerId ?? null, startedBy: user.userId });
      await m.save(ProcessRun, run);
      if (run.status === 'planned') for (const [position, s] of steps.entries()) await m.update(ProcessRunStep, { runId, position }, { minutes: s.minutes, plannedAt: s.plannedAt });
      const after = { title: run.title, startsOn, dueOn: run.dueOn, goods: goods.map((g) => `${g.planned} ${g.unit} ${g.name}`.trim()) };
      const said = [
        before.title !== after.title && `Name: ${after.title}`,
        before.startsOn !== after.startsOn && `Starts ${after.startsOn}`,
        before.dueOn !== after.dueOn && (after.dueOn ? `Finish by ${after.dueOn}, was ${before.dueOn ?? 'not set'}` : 'No longer has a day to finish by'),
        String(before.goods) !== String(after.goods) && `Goods: ${after.goods.join(', ') || 'none'}, was ${before.goods.join(', ') || 'none'}`,
      ].filter(Boolean).join('. ');
      await this.note(m, run, 'changed', null, said.slice(0, 500) || null, user.userId);
      await this.log(m, user, 'process_run.changed', run, { before, after });
      if (run.status === 'planned' && !run.hasGoods && startsOn && startsOn <= today) await this.beginIn(m, run, user);
      else if (run.status === 'running') await this.moveOn(m, run, (await factsOf(m, [runId])).get(runId));
    });
    return this.get(user, runId, scope);
  }

  /** Starts a planned one before its day. */
  async begin(user: AuthUser, runId: string, scope: BranchScope) {
    await this.db.transaction(async (m) => {
      const run = await this.find(m, user.tenantId, runId, scope, true);
      if (run.status !== 'planned') throw ProcessErrors.begun();
      if (run.hasGoods) await this.mayOpen(m, user, run);
      else { const may = await this.access.requireScope(user, 'processes.start'); if (may !== 'all' && !may.includes(run.branchId)) throw ProcessErrors.branch(); }
      await this.beginIn(m, run, user);
    });
    return this.get(user, runId, scope);
  }

  /** It starts now, so its times count from now. `user` null: its day came. */
  /** Opening a process with goods is agreeing with what somebody else wrote down. */
  private async mayOpen(m: EntityManager, user: AuthUser, run: ProcessRun) {
    const scope = await this.access.requireScope(user, 'processes.open');
    if (scope !== 'all' && !scope.includes(run.branchId)) throw ProcessErrors.branch();
    if (run.startedBy === user.userId && (await othersCan(m, user.tenantId, user.userId, 'processes.open', run.branchId))) throw ProcessErrors.ownDraft();
    if (!run.locationId) throw ProcessErrors.placeNeeded();
    if (!run.goods.length && !(await m.exists(ProcessGoods, { where: { runId: run.id } }))) throw ProcessErrors.goodsNeeded();
  }

  private async beginIn(m: EntityManager, run: ProcessRun, user: AuthUser | null) {
    Object.assign(run, { status: 'running', begunAt: new Date(), startsOn: await this.plans.today(run.tenantId, m) });
    await m.save(ProcessRun, run);
    let at = +run.begunAt!;
    for (const s of await m.find(ProcessRunStep, { where: { runId: run.id }, order: { position: 'ASC' } })) if (s.minutes) await m.update(ProcessRunStep, s.id, { plannedAt: new Date((at += s.minutes * MINUTE)) });
    await this.note(m, run, 'started', null, null, user?.userId ?? null);
    if (user) await this.log(m, user, 'process_run.started', run);
    await this.moveOn(m, run, (await factsOf(m, [run.id])).get(run.id));
  }

  /** Any warehouse of the business: goods can go to another branch, which counts what arrives. */
  async places(tenantId: string, { q = '', branchId, limit }: PlacesQuery, scope: 'all' | string[]): Promise<{ data: { id: string; name: string; code: string; branchId: string }[] }> {
    return { data: await this.db.query(
      `SELECT id, name, code, branch_id AS "branchId" FROM locations WHERE tenant_id = $1 AND status = 'active' AND ($2::uuid IS NULL OR branch_id = $2) AND (name ILIKE $3 OR code ILIKE $3) AND ($5::uuid[] IS NULL OR branch_id = ANY($5)) ORDER BY name, id LIMIT $4`,
      [tenantId, branchId ?? null, `%${q.replace(/[\\%_]/g, '\\$&')}%`, limit, scope === 'all' ? null : scope]) };
  }

  private async version(m: EntityManager, p: Process) {
    if (!p.isActive) throw ProcessErrors.inactive();
    if (!p.currentVersionId) throw ProcessErrors.notApproved();
    return m.findOneByOrFail(ProcessVersion, { id: p.currentVersionId });
  }
  async assertPlace(tenantId: string, id: string) {
    if (!(await this.db.query(`SELECT 1 FROM locations WHERE id = $1 AND tenant_id = $2`, [id, tenantId])).length) throw ProcessErrors.locationNotFound();
  }
  private async about(user: AuthUser, dto: EstimateDto) {
    const links: (LinkDto & { label: string })[] = [];
    for (const l of dto.links ?? []) links.push({ ...l, label: await this.record(user, l) });
    return { links, goods: dto.goods?.length ? await this.goods(user.tenantId, dto.goods) : await this.goodsFrom(user.tenantId, links) };
  }

  /** Records this person may link, newest first. */
  async records(user: AuthUser, q: RecordsQuery): Promise<{ data: { id: string; number: string; status: string }[] }> {
    const r = RECORDS[q.type];
    const scope = (await this.access.getAccess(user.tenantId, user.userId)).get(r.permission);
    if (!scope || !(await this.settings.isModuleEnabled(user.tenantId, r.module))) return { data: [] };
    const data = await this.db.query(
      `SELECT id, number, status FROM ${r.table} WHERE tenant_id = $1 AND ${r.only ?? 'true'} AND ($2::uuid[] IS NULL OR ${r.branches.map((b) => `${b} = ANY($2)`).join(' OR ')}) AND status::text NOT IN ('cancelled','voided') AND number ILIKE $3 ORDER BY created_at DESC LIMIT ${q.limit}`,
      [user.tenantId, scope === 'all' ? null : scope, `%${(q.q ?? '').replace(/[\\%_]/g, (c) => `\\${c}`)}%`],
    );
    return { data };
  }

  /** The number of a record this person may see, or an error. */
  private async record(user: AuthUser, l: LinkDto): Promise<string> {
    const r = RECORDS[l.recordType];
    const scope = (await this.access.getAccess(user.tenantId, user.userId)).get(r.permission);
    if (!scope || !(await this.settings.isModuleEnabled(user.tenantId, r.module))) throw ProcessErrors.recordNotFound();
    const [row] = await this.db.query(
      `SELECT number FROM ${r.table} WHERE id = $1 AND tenant_id = $2 AND ${r.only ?? 'true'} AND ($3::uuid[] IS NULL OR ${r.branches.map((b) => `${b} = ANY($3)`).join(' OR ')})`,
      [l.recordId, user.tenantId, scope === 'all' ? null : scope],
    );
    if (!row) throw ProcessErrors.recordNotFound();
    return row.number;
  }

  private async goods(tenantId: string, given: { productId: string; planned: number }[]): Promise<PlannedGoods[]> {
    const planned = new Map<string, number>();
    for (const g of given) planned.set(g.productId, Math.round(((planned.get(g.productId) ?? 0) + Number(g.planned)) * 1000) / 1000);
    const rows: { id: string; name: string; unit: string }[] = await this.db.query(`SELECT id, name, unit_code AS unit FROM products WHERE tenant_id = $1 AND id = ANY($2) ORDER BY name`, [tenantId, [...planned.keys()]]);
    if (rows.length !== planned.size) throw ProcessErrors.productNotFound();
    return rows.map((r) => ({ productId: r.id, name: r.name, unit: r.unit, planned: planned.get(r.id)! }));
  }
  /** Planned goods come from the first linked order, shipment or transfer, so an order and its shipment don't count twice. */
  private async goodsFrom(tenantId: string, links: LinkDto[]): Promise<PlannedGoods[]> {
    const type = (['order', 'transfer', 'shipment'] as const).find((t) => links.some((l) => l.recordType === t));
    if (!type) return [];
    const [table, key, quantity] = RECORDS[type].lines!;
    const ids = links.filter((l) => l.recordType === type).map((l) => l.recordId);
    const rows = await this.db.query(`SELECT product_id AS "productId", ${quantity}::float AS planned FROM ${table} WHERE tenant_id = $1 AND ${key} = ANY($2) AND product_id IS NOT NULL`, [tenantId, ids]);
    // Direct deliveries say what they carry in words.
    const worded: PlannedGoods[] = type === 'shipment' ? await this.db.query(`SELECT NULL AS "productId", description AS name, '' AS unit, sum(quantity_planned)::float AS planned FROM shipment_lines WHERE tenant_id = $1 AND shipment_id = ANY($2) AND product_id IS NULL GROUP BY description ORDER BY min(line_number)`, [tenantId, ids]) : [];
    return [...(rows.length ? await this.goods(tenantId, rows) : []), ...worded];
  }

  // ===================================================================== moving

  async act(user: AuthUser, runId: string, stepId: string, dto: StepActionDto, scope: BranchScope) {
    const { action, note = null } = dto;
    await this.db.transaction(async (m) => {
      const run = await this.find(m, user.tenantId, runId, scope, true);
      if (run.status === 'planned') throw ProcessErrors.notStarted();
      if (run.status !== 'running') throw ProcessErrors.ended();
      const steps = await m.find(ProcessRunStep, { where: { runId }, order: { position: 'ASC' } });
      const s = steps.find((x) => x.id === stepId);
      if (!s) throw ProcessErrors.stepNotFound();
      const now = new Date();
      const say = (kind: RunEventKind) => this.note(m, run, kind, s.name, note, user.userId);
      const need = (ok: boolean) => { if (!ok) throw ProcessErrors.notNow(); };
      if (['send_back', 'skip', 'reopen', 'problem', 'note'].includes(action) && !note) throw ProcessErrors.noteNeeded();

      const counts = s.goods ? (await m.findBy(ProcessCount, { runId, stepId })).filter((c) => c.status !== 'cancelled') : [];
      const waiting = counts.some((c) => c.status !== 'approved');

      if (action === 'done') {
        need(s.status === 'active');
        if (s.goods === 'in' || s.goods === 'count' || (s.goods && !counts.length)) throw ProcessErrors.byCounting();
        if (waiting) throw ProcessErrors.countOpen();
        if (s.doneWhen && !note) throw ProcessErrors.noteNeeded(); // moved ahead of the real record: say why
        await m.update(ProcessRunStep, s.id, { status: s.needsCheck ? 'checking' : 'done', doneAt: now, doneBy: user.userId, automatic: false });
        await say('done');
      } else if (action === 'check' || action === 'send_back') {
        need(s.status === 'checking');
        if (s.doneBy === user.userId && (await othersCanApprove(m, user.tenantId, user.userId, run.branchId))) throw ProcessErrors.ownStep();
        await m.update(ProcessRunStep, s.id, action === 'check' ? { status: 'done' } : { status: 'active', doneAt: null, doneBy: null, automatic: false });
        await say(action === 'check' ? 'checked' : 'sent_back');
      } else if (action === 'skip') {
        need(open(s) && s.status !== 'checking');
        // Goods on the road, or counted already, can't be passed by.
        if (counts.some((c) => c.status === 'counted' || (c.status === 'open' && (c.kind === 'arrive' || c.rounds.length)))) throw ProcessErrors.countOpen();
        if (s.goods === 'in' && !counts.some((c) => c.status === 'approved') && !(await m.exists(ProcessGoods, { where: { runId } }))) throw ProcessErrors.goodsNeeded();
        if (waiting) await m.update(ProcessCount, { runId, stepId, status: 'open' }, { status: 'cancelled' });
        await m.update(ProcessRunStep, s.id, { status: 'skipped', doneAt: now, doneBy: user.userId, problem: null, problemAt: null });
        await say('skipped');
      } else if (action === 'reopen') {
        need(!open(s));
        if (s.automatic) throw ProcessErrors.followsRecord();
        await m.update(ProcessRunStep, s.id, { status: 'waiting', startedAt: null, doneAt: null, doneBy: null });
        // Whatever was current behind it waits its turn again.
        if (run.hasGoods && (await m.exists(ProcessCount, { where: [{ runId, status: 'open' }, { runId, status: 'counted' }] }))) throw ProcessErrors.countOpen();
        for (const later of steps.filter((x) => x.position > s.position && x.status === 'active')) await m.update(ProcessRunStep, later.id, { status: 'waiting', startedAt: null });
        await say('reopened');
      } else if (action === 'problem') {
        need(open(s));
        await m.update(ProcessRunStep, s.id, { problem: note, problemAt: now });
        await say('problem');
      } else if (action === 'solved') {
        need(!!s.problem);
        await m.update(ProcessRunStep, s.id, { problem: null, problemAt: null });
        await say('solved');
      } else await say('note');
      await this.log(m, user, `process_run.step_${action}`, run, { step: s.name, note });
      await this.moveOn(m, run, (await factsOf(m, [runId])).get(runId));
    });
    return this.get(user, runId, scope);
  }

  /** Finishes steps whose real event happened, then makes the first open step the current one, or ends the job. */
  async moveOn(m: EntityManager, run: ProcessRun, facts: Facts = {}) {
    const steps = await m.find(ProcessRunStep, { where: { runId: run.id }, order: { position: 'ASC' } });
    let changed = false;
    for (const s of steps) {
      const at = s.doneWhen && (s.status === 'waiting' || s.status === 'active') ? facts[s.doneWhen] : undefined;
      if (!at) continue;
      Object.assign(s, { status: s.needsCheck ? 'checking' : 'done', doneAt: at, doneBy: null, automatic: true, problem: null, problemAt: null });
      if (s.startedAt && s.startedAt > at) s.startedAt = at;
      await m.save(ProcessRunStep, s);
      await this.note(m, run, 'done', s.name, null, null);
      changed = true;
    }
    const next = steps.find(open);
    if (next?.status === 'waiting') {
      next.startedAt = new Date();
      await m.update(ProcessRunStep, next.id, { status: 'active', startedAt: next.startedAt });
      changed = true;
    }
    if (next?.goods && (await openCounts(m, run, next)).length) changed = true;
    // One with goods stays open until somebody closes it.
    if (!next && !run.hasGoods) {
      await m.update(ProcessRun, run.id, { status: 'done', finishedAt: new Date() });
      await this.note(m, run, 'finished', null, null, null);
      changed = true;
    }
    return changed;
  }

  async syncOne(runId: string) {
    const facts = (await factsOf(this.db, [runId])).get(runId);
    if (!facts) return false;
    // Most looks change nothing: find out before locking anything.
    const waiting: { w: string }[] = await this.db.query(`SELECT s.done_when AS w FROM process_run_steps s JOIN process_runs r ON r.id = s.run_id WHERE s.run_id = $1 AND r.status = 'running' AND s.status IN ('waiting','active') AND s.done_when IS NOT NULL`, [runId]);
    if (!waiting.some((s) => facts[s.w as keyof Facts])) return false;
    return this.db.transaction(async (m) => {
      const run = await m.findOne(ProcessRun, { where: { id: runId, status: 'running' }, lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' } });
      return !!run && this.moveOn(m, run, facts);
    });
  }

  /** Every minute: plans whose day came, and those whose real records moved. */
  async syncAll() {
    const due: { id: string }[] = await this.db.query(`SELECT r.id FROM process_runs r JOIN organisation_settings os ON os.tenant_id = r.tenant_id WHERE r.status = 'planned' AND NOT r.has_goods AND r.starts_on <= (now() AT TIME ZONE os.timezone)::date`);
    for (const d of due) await this.db.transaction(async (m) => {
      const run = await m.findOne(ProcessRun, { where: { id: d.id, status: 'planned' }, lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' } });
      if (run) await this.beginIn(m, run, null);
    });
    const rows: { id: string }[] = await this.db.query(
      `SELECT DISTINCT r.id FROM process_runs r JOIN process_run_steps s ON s.run_id = r.id JOIN process_run_links k ON k.run_id = r.id WHERE r.status = 'running' AND s.status IN ('waiting','active') AND s.done_when IS NOT NULL`,
    );
    let moved = 0;
    for (const r of rows) if (await this.syncOne(r.id)) moved++;
    return moved;
  }

  // =========================================================== links, share, stop

  async link(user: AuthUser, runId: string, dto: LinkDto, scope: BranchScope) {
    const label = await this.record(user, dto);
    await this.db.transaction(async (m) => {
      const run = await this.going(m, user, runId, scope);
      const added = await m.createQueryBuilder().insert().into(ProcessRunLink).values({ tenantId: user.tenantId, runId, recordType: dto.recordType, recordId: dto.recordId, label }).orIgnore().returning('id').execute();
      if (!added.raw.length) throw ProcessErrors.alreadyLinked();
      if (!run.goods.length) await m.update(ProcessRun, runId, { goods: await this.goodsFrom(user.tenantId, [dto]) });
      await this.note(m, run, 'linked', label, null, user.userId);
      await this.log(m, user, 'process_run.linked', run, { record: label });
      if (run.status === 'running') await this.moveOn(m, run, (await factsOf(m, [runId])).get(runId));
    });
    return this.get(user, runId, scope);
  }

  async unlink(user: AuthUser, runId: string, linkId: string, scope: BranchScope) {
    await this.db.transaction(async (m) => {
      const run = await this.going(m, user, runId, scope);
      const l = await m.findOneBy(ProcessRunLink, { id: linkId, runId });
      if (!l) throw ProcessErrors.recordNotFound();
      await m.delete(ProcessRunLink, l.id);
      await this.note(m, run, 'unlinked', l.label, null, user.userId);
      await this.log(m, user, 'process_run.unlinked', run, { record: l.label });
    });
    return this.get(user, runId, scope);
  }

  async share(user: AuthUser, runId: string, on: boolean, scope: BranchScope) {
    await this.db.transaction(async (m) => {
      const run = await this.find(m, user.tenantId, runId, scope, true);
      if (on === !!run.shareToken) return;
      if (on && !(await m.exists(ProcessRunStep, { where: { runId, shared: true } }))) throw ProcessErrors.nothingShared();
      await m.update(ProcessRun, runId, { shareToken: on ? randomBytes(18).toString('base64url') : null });
      await this.note(m, run, on ? 'shared' : 'unshared', null, null, user.userId);
      await this.log(m, user, on ? 'process_run.shared' : 'process_run.unshared', run);
    });
    return this.get(user, runId, scope);
  }

  async cancel(user: AuthUser, runId: string, reason: string, scope: BranchScope) {
    await this.db.transaction(async (m) => {
      const run = await this.going(m, user, runId, scope);
      if (run.hasGoods && (await m.exists(ProcessGoods, { where: { runId } }))) throw ProcessErrors.goodsMoved();
      await m.update(ProcessCount, { runId }, { status: 'cancelled' });
      await m.update(ProcessRun, runId, { status: 'cancelled', finishedAt: new Date() });
      await this.note(m, run, 'cancelled', null, reason, user.userId);
      await this.log(m, user, 'process_run.cancelled', run, { reason });
    });
    return this.get(user, runId, scope);
  }

  // ==================================================================== helpers

  /** For looking only: also for whoever has to count goods of it in their own branch. */
  private async look(m: EntityManager, tenantId: string, id: string, scope: BranchScope) {
    const run = await this.find(m, tenantId, id, 'all');
    if (scope !== 'all' && !scope.includes(run.branchId) && !(await m.exists(ProcessCount, { where: { runId: id, branchId: In(scope) } }))) throw ProcessErrors.runNotFound();
    return run;
  }
  async find(m: EntityManager, tenantId: string, id: string, scope: BranchScope, lock = false) {
    const run = await m.findOne(ProcessRun, { where: { id, tenantId }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!run || (scope !== 'all' && !scope.includes(run.branchId))) throw ProcessErrors.runNotFound();
    return run;
  }
  /** Planned or running, and locked. */
  private async going(m: EntityManager, user: AuthUser, id: string, scope: BranchScope) {
    const run = await this.find(m, user.tenantId, id, scope, true);
    if (run.status !== 'planned' && run.status !== 'running') throw ProcessErrors.ended();
    return run;
  }
  /** clock_timestamp keeps the order of things that happen in one go. */
  note(m: EntityManager, run: ProcessRun, kind: RunEventKind, about: string | null, note: string | null, actorId: string | null) {
    return m.query(`INSERT INTO process_run_events (tenant_id, run_id, kind, about, note, actor_id, at) VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp())`, [run.tenantId, run.id, kind, about, note, actorId]);
  }
  log(m: EntityManager, user: AuthUser, action: string, run: ProcessRun, details: Record<string, unknown> = {}) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'process_run', entityId: run.id, details: { number: run.number, ...details } }, m);
  }
}
