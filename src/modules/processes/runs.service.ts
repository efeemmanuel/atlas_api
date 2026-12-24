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
import { DataSource, EntityManager } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { AccessService, BranchScope } from '../access/access.service';
import { SettingsService } from '../settings/settings.service';
import { actualsOf, Facts, factsOf } from './facts';
import { LinkDto, ListRunsQuery, RecordsQuery, StartRunDto, StepActionDto } from './process.dto';
import { LinkType, PlannedGoods, Process, ProcessRun, ProcessRunEvent, ProcessRunLink, ProcessRunStep, ProcessVersion, RunEventKind } from './process.entity';
import { ProcessErrors } from './processes.errors';
import { namesOf, othersCanApprove } from './processes.service';

const MINUTE = 60_000;
/** Where each kind of record lives, who may see it, and the lines to plan the goods from. */
const RECORDS: Record<LinkType, { table: string; permission: string; module: string; branches: string[]; lines?: [table: string, key: string, quantity: string] }> = {
  order: { table: 'orders', permission: 'orders.view', module: 'orders', branches: ['branch_id'], lines: ['order_lines', 'order_id', 'quantity'] },
  shipment: { table: 'shipments', permission: 'shipments.view', module: 'shipments', branches: ['branch_id'], lines: ['shipment_lines', 'shipment_id', 'quantity_planned'] },
  transfer: { table: 'transfers', permission: 'transfers.view', module: 'transfers', branches: ['source_branch_id', 'destination_branch_id'], lines: ['transfer_lines', 'transfer_id', 'quantity_requested'] },
  goods_receipt: { table: 'goods_receipts', permission: 'inventory.view', module: 'inventory', branches: ['branch_id'] },
  production: { table: 'production_receipts', permission: 'production.view', module: 'production', branches: ['branch_id'] },
};
const open = (s: ProcessRunStep) => s.status !== 'done' && s.status !== 'skipped';
const LATE = `(r.status = 'running' AND (r.due_on < (now() AT TIME ZONE os.timezone)::date OR EXISTS (SELECT 1 FROM process_run_steps x WHERE x.run_id = r.id AND x.status IN ('active','checking') AND x.planned_at < now())))`;
const PROBLEM = `(r.status = 'running' AND EXISTS (SELECT 1 FROM process_run_steps x WHERE x.run_id = r.id AND x.problem IS NOT NULL))`;
const CHECKING = `(r.status = 'running' AND EXISTS (SELECT 1 FROM process_run_steps x WHERE x.run_id = r.id AND x.status = 'checking'))`;
const SHOW: Record<string, string> = { running: `r.status = 'running'`, late: LATE, problem: PROBLEM, checking: CHECKING, done: `r.status = 'done'`, cancelled: `r.status = 'cancelled'` };

@Injectable()
export class RunsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  // ==================================================================== seeing

  private filter(tenantId: string, scope: BranchScope, branchId?: string) {
    const params: unknown[] = [tenantId];
    const where = ['r.tenant_id = $1'];
    const add = (sql: (n: string) => string, value: unknown) => where.push(sql(`$${params.push(value)}`));
    if (scope !== 'all') add((n) => `r.branch_id = ANY(${n})`, scope);
    if (branchId) add((n) => `r.branch_id = ${n}`, branchId);
    return { params, where, add };
  }

  async list(tenantId: string, q: ListRunsQuery, scope: BranchScope) {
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
      `SELECT r.id, r.number, r.title, r.status, r.branch_id AS "branchId", r.due_on::text AS "dueOn", r.created_at AS "startedAt", r.finished_at AS "finishedAt", p.name AS process,
              ${LATE} AS late, ${PROBLEM} AS problem, ${CHECKING} AS checking,
              (SELECT count(*)::int FROM process_run_steps x WHERE x.run_id = r.id) AS steps,
              (SELECT count(*)::int FROM process_run_steps x WHERE x.run_id = r.id AND x.status IN ('done','skipped')) AS finished,
              (SELECT x.name FROM process_run_steps x WHERE x.run_id = r.id AND x.status IN ('active','checking') ORDER BY x.position LIMIT 1) AS step
         ${from} ORDER BY (r.status = 'running') DESC, r.created_at DESC, r.id LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`,
      params,
    );
    return { data, total, page: q.page, limit: q.limit };
  }

  async summary(tenantId: string, branchId: string | undefined, scope: BranchScope) {
    const { params, where } = this.filter(tenantId, scope, branchId);
    const [row] = await this.db.query(
      `SELECT count(*) FILTER (WHERE r.status = 'running')::int AS running, count(*) FILTER (WHERE ${LATE})::int AS late, count(*) FILTER (WHERE ${PROBLEM})::int AS problem,
              count(*) FILTER (WHERE ${CHECKING})::int AS checking, count(*) FILTER (WHERE r.status = 'done' AND r.finished_at > now() - interval '30 days')::int AS "done30"
         FROM process_runs r JOIN organisation_settings os ON os.tenant_id = r.tenant_id WHERE ${where.join(' AND ')}`,
      params,
    );
    return row;
  }

  /** For the bell: problems and steps to check, in the branches this person may act in. */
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
    await this.find(m, user.tenantId, id, scope);
    await this.syncOne(id);
    const run = await this.find(m, user.tenantId, id, scope);
    const [steps, links, events, version, process, actual, lone] = await Promise.all([
      m.find(ProcessRunStep, { where: { runId: id }, order: { position: 'ASC' } }),
      m.find(ProcessRunLink, { where: { runId: id }, order: { createdAt: 'ASC' } }),
      m.find(ProcessRunEvent, { where: { runId: id }, order: { at: 'ASC' } }),
      m.findOneByOrFail(ProcessVersion, { id: run.versionId }),
      m.findOneByOrFail(Process, { id: run.processId }),
      actualsOf(m, id),
      othersCanApprove(m, user.tenantId, user.userId, run.branchId).then((others) => !others),
    ]);
    const name = await namesOf(m, user.tenantId, [run.startedBy, ...steps.map((s) => s.doneBy), ...events.map((e) => e.actorId)]);
    const place = run.locationId ? await m.query(`SELECT name FROM locations WHERE id = $1 AND tenant_id = $2`, [run.locationId, user.tenantId]) : [];
    return {
      id, number: run.number, title: run.title, status: run.status, branchId: run.branchId, dueOn: run.dueOn, note: run.note, startedAt: run.createdAt, startedBy: name(run.startedBy), finishedAt: run.finishedAt,
      process: { id: process.id, name: version.name, version: version.version },
      location: run.locationId ? { id: run.locationId, name: place[0]?.name ?? null } : null,
      vehicles: { planned: run.plannedVehicles, actual: actual.vehicles },
      goods: run.goods.map((g) => ({ ...g, ...(actual.goods.find((a) => a.productId === g.productId && (g.productId || a.name === g.name)) ?? { made: 0, received: 0, left: 0, delivered: 0 }), productId: g.productId, name: g.name })),
      steps: steps.map((s) => ({
        id: s.id, name: s.name, help: s.help, minutes: s.minutes, doneWhen: s.doneWhen, needsCheck: s.needsCheck, shared: s.shared, status: s.status, plannedAt: s.plannedAt, startedAt: s.startedAt, doneAt: s.doneAt,
        doneBy: name(s.doneBy), automatic: s.automatic, problem: s.problem, problemAt: s.problemAt,
        late: !!s.plannedAt && s.status !== 'skipped' && (s.doneAt ?? (run.status === 'running' ? new Date() : s.plannedAt)) > s.plannedAt,
        /** Checking your own step is only possible when nobody else can. */
        mayCheck: s.status === 'checking' && (s.doneBy !== user.userId || lone),
      })),
      links: links.map((l) => ({ id: l.id, recordType: l.recordType, recordId: l.recordId, label: l.label })),
      history: events.map((e) => ({ id: e.id, kind: e.kind, about: e.about, note: e.note, by: name(e.actorId), at: e.at })),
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
    if (dto.locationId && !(await this.db.query(`SELECT 1 FROM locations WHERE id = $1 AND tenant_id = $2`, [dto.locationId, user.tenantId])).length) throw ProcessErrors.locationNotFound();
    const links: (LinkDto & { label: string })[] = [];
    for (const l of dto.links ?? []) links.push({ ...l, label: await this.record(user, l) });
    const goods = dto.goods?.length ? await this.goods(user.tenantId, dto.goods) : await this.goodsFrom(user.tenantId, links);

    const id = await this.db.transaction(async (m) => {
      const p = await m.findOne(Process, { where: { id: dto.processId, tenantId: user.tenantId }, lock: { mode: 'pessimistic_read' } });
      if (!p) throw ProcessErrors.notFound();
      if (!p.isActive) throw ProcessErrors.inactive();
      if (!p.currentVersionId) throw ProcessErrors.notApproved();
      const v = await m.findOneByOrFail(ProcessVersion, { id: p.currentVersionId });
      const run = await m.save(ProcessRun, m.create(ProcessRun, {
        tenantId: user.tenantId, number: await this.sequences.next(user.tenantId, 'RUN', m), processId: p.id, versionId: v.id, branchId: dto.branchId, title: dto.title,
        dueOn: dto.dueOn ?? null, goods, locationId: dto.locationId ?? null, plannedVehicles: dto.plannedVehicles ?? null, note: dto.note ?? null, startedBy: user.userId,
      }));
      let at = Date.now();
      await m.save(ProcessRunStep, v.steps.map((s, position) => m.create(ProcessRunStep, { tenantId: user.tenantId, runId: run.id, position, ...s, plannedAt: s.minutes ? new Date((at += s.minutes * MINUTE)) : null })));
      if (links.length) await m.save(ProcessRunLink, links.map((l) => m.create(ProcessRunLink, { tenantId: user.tenantId, runId: run.id, recordType: l.recordType, recordId: l.recordId, label: l.label })));
      await this.note(m, run, 'started', null, null, user.userId);
      await this.log(m, user, 'process_run.started', run, { process: p.number, version: v.version });
      await this.moveOn(m, run, (await factsOf(m, [run.id])).get(run.id));
      return run.id;
    });
    return this.get(user, id, 'all');
  }

  /** Records this person may link, newest first. */
  async records(user: AuthUser, q: RecordsQuery): Promise<{ data: { id: string; number: string; status: string }[] }> {
    const r = RECORDS[q.type];
    const scope = (await this.access.getAccess(user.tenantId, user.userId)).get(r.permission);
    if (!scope || !(await this.settings.isModuleEnabled(user.tenantId, r.module))) return { data: [] };
    const data = await this.db.query(
      `SELECT id, number, status FROM ${r.table} WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR ${r.branches.map((b) => `${b} = ANY($2)`).join(' OR ')}) AND status::text NOT IN ('cancelled','voided') AND number ILIKE $3 ORDER BY created_at DESC LIMIT ${q.limit}`,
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
      `SELECT number FROM ${r.table} WHERE id = $1 AND tenant_id = $2 AND ($3::uuid[] IS NULL OR ${r.branches.map((b) => `${b} = ANY($3)`).join(' OR ')})`,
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
      if (run.status !== 'running') throw ProcessErrors.ended();
      const steps = await m.find(ProcessRunStep, { where: { runId }, order: { position: 'ASC' } });
      const s = steps.find((x) => x.id === stepId);
      if (!s) throw ProcessErrors.stepNotFound();
      const now = new Date();
      const say = (kind: RunEventKind) => this.note(m, run, kind, s.name, note, user.userId);
      const need = (ok: boolean) => { if (!ok) throw ProcessErrors.notNow(); };
      if (['send_back', 'skip', 'reopen', 'problem', 'note'].includes(action) && !note) throw ProcessErrors.noteNeeded();

      if (action === 'done') {
        need(s.status === 'active');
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
        await m.update(ProcessRunStep, s.id, { status: 'skipped', doneAt: now, doneBy: user.userId, problem: null, problemAt: null });
        await say('skipped');
      } else if (action === 'reopen') {
        need(!open(s));
        if (s.automatic) throw ProcessErrors.followsRecord();
        await m.update(ProcessRunStep, s.id, { status: 'waiting', startedAt: null, doneAt: null, doneBy: null });
        // Whatever was current behind it waits its turn again.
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
  private async moveOn(m: EntityManager, run: ProcessRun, facts: Facts = {}) {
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
      await m.update(ProcessRunStep, next.id, { status: 'active', startedAt: new Date() });
      changed = true;
    }
    if (!next) {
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

  /** Every minute: jobs whose real records moved. */
  async syncAll() {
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
      const run = await this.running(m, user, runId, scope);
      const added = await m.createQueryBuilder().insert().into(ProcessRunLink).values({ tenantId: user.tenantId, runId, recordType: dto.recordType, recordId: dto.recordId, label }).orIgnore().returning('id').execute();
      if (!added.raw.length) throw ProcessErrors.alreadyLinked();
      if (!run.goods.length) await m.update(ProcessRun, runId, { goods: await this.goodsFrom(user.tenantId, [dto]) });
      await this.note(m, run, 'linked', label, null, user.userId);
      await this.log(m, user, 'process_run.linked', run, { record: label });
      await this.moveOn(m, run, (await factsOf(m, [runId])).get(runId));
    });
    return this.get(user, runId, scope);
  }

  async unlink(user: AuthUser, runId: string, linkId: string, scope: BranchScope) {
    await this.db.transaction(async (m) => {
      const run = await this.running(m, user, runId, scope);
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
      const run = await this.running(m, user, runId, scope);
      await m.update(ProcessRun, runId, { status: 'cancelled', finishedAt: new Date() });
      await this.note(m, run, 'cancelled', null, reason, user.userId);
      await this.log(m, user, 'process_run.cancelled', run, { reason });
    });
    return this.get(user, runId, scope);
  }

  // ==================================================================== helpers

  private async find(m: EntityManager, tenantId: string, id: string, scope: BranchScope, lock = false) {
    const run = await m.findOne(ProcessRun, { where: { id, tenantId }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!run || (scope !== 'all' && !scope.includes(run.branchId))) throw ProcessErrors.runNotFound();
    return run;
  }
  private async running(m: EntityManager, user: AuthUser, id: string, scope: BranchScope) {
    const run = await this.find(m, user.tenantId, id, scope, true);
    if (run.status !== 'running') throw ProcessErrors.ended();
    return run;
  }
  /** clock_timestamp keeps the order of things that happen in one go. */
  private note(m: EntityManager, run: ProcessRun, kind: RunEventKind, about: string | null, note: string | null, actorId: string | null) {
    return m.query(`INSERT INTO process_run_events (tenant_id, run_id, kind, about, note, actor_id, at) VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp())`, [run.tenantId, run.id, kind, about, note, actorId]);
  }
  private log(m: EntityManager, user: AuthUser, action: string, run: ProcessRun, details: Record<string, unknown> = {}) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'process_run', entityId: run.id, details: { number: run.number, ...details } }, m);
  }
}
