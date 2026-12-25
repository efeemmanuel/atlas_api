/**
 * ProcessesService: the ways of working themselves, and changes to them.
 * Where a second person approves everything (access/approvals.ts), a new process and every change waits until somebody else with processes.approve agrees;
 * elsewhere it is in use at once. Jobs already running keep the version they started with. When nobody else can approve, the maker may, and the history says so.
 */
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { needsSecond } from '../access/approvals';
import { SequencesService } from '../../common/sequences/sequences';
import { ListProcessesQuery, SaveProcessDto } from './process.dto';
import { MOMENTS, Process, ProcessVersion, StepDef, VersionStatus } from './process.entity';
import { GOODS_KINDS } from './goods.entity';
import { ProcessErrors } from './processes.errors';
import { Template, TEMPLATES } from './templates';

/** Names of people, platform admins included. */
export async function namesOf(db: DataSource | EntityManager, tenantId: string, ids: (string | null)[]): Promise<(id: string | null) => string | null> {
  const want = [...new Set(ids.filter(Boolean))];
  const rows: { id: string; name: string }[] = want.length
    ? await db.query(`SELECT id, full_name AS name FROM users WHERE tenant_id = $1 AND id = ANY($2) UNION ALL SELECT id, 'Platform admin (' || full_name || ')' FROM platform_admins WHERE id = ANY($2)`, [tenantId, want])
    : [];
  const by = new Map(rows.map((r) => [r.id, r.name]));
  return (id) => (id && by.get(id)) || null;
}

/** Is there an active person, other than this one, who may approve (for this branch)? */
export async function othersCan(db: DataSource | EntityManager, tenantId: string, userId: string, permission: string, branchId: string | null = null): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 FROM users u JOIN role_assignments a ON a.user_id = u.id AND a.tenant_id = u.tenant_id JOIN roles r ON r.id = a.role_id
      WHERE u.tenant_id = $1 AND u.id <> $2 AND u.status = 'active' AND (r.is_system OR r.permissions ? $4)
        AND ($3::uuid IS NULL OR a.scope_type = 'tenant' OR $3::uuid = ANY(a.branch_ids)) LIMIT 1`,
    [tenantId, userId, branchId, permission],
  );
  return rows.length > 0;
}
/** Does this have to wait for somebody else? Only where the business wants a second person for it, and there is one. */
export const needsOther = async (db: DataSource | EntityManager, tenantId: string, userId: string, permission: string, branchId: string | null, what: 'routine' | 'important') =>
  (await needsSecond(db, tenantId, userId, what)) && othersCan(db, tenantId, userId, permission, branchId);

@Injectable()
export class ProcessesService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
  ) {}

  /** What the form offers: ready-made processes and what can finish a step by itself, for the features this business has. */
  async options(tenantId: string) {
    const has = await this.modules(tenantId);
    const moments = MOMENTS.filter((m) => has.has(m.module)).map(({ key, name }) => ({ key, name }));
    const goods = GOODS_KINDS.filter((g) => has.has(g.module) && has.has('inventory')).map(({ key, name }) => ({ key, name }));
    return { moments, goods, templates: TEMPLATES.filter((t) => t.needs.every((k) => has.has(k))) };
  }
  /** A ready-made process this business can use. */
  async template(tenantId: string, key: string | undefined): Promise<Template> {
    if (!key) throw ProcessErrors.chooseProcess();
    const t = (await this.options(tenantId)).templates.find((x) => x.key === key);
    if (!t) throw ProcessErrors.notFound();
    return t;
  }

  /** How a plan can go: the business's own processes, then the ready-made ones it hasn't used yet. */
  async ways(tenantId: string, q = '', limit = 30): Promise<{ data: { processId: string | null; template: string | null; name: string; description: string | null; steps: StepDef[] }[] }> {
    const own: { processId: string; template: string | null; name: string; description: string | null; steps: StepDef[]; ready: boolean }[] = await this.db.query(
      `SELECT p.id AS "processId", p.template_key AS template, p.name, p.description, v.steps, p.is_active AND v.id IS NOT NULL AS ready FROM processes p LEFT JOIN process_versions v ON v.id = p.current_version_id WHERE p.tenant_id = $1 ORDER BY p.name, p.id`, [tenantId]);
    const taken = new Set(own.flatMap((p) => [p.template, p.name]));
    const fits = (x: { name: string; description: string | null }) => `${x.name} ${x.description ?? ''}`.toLowerCase().includes(q.toLowerCase());
    return {
      data: [
        ...own.filter((p) => p.ready).map(({ ready: _, ...p }) => ({ ...p, template: null })),
        ...(await this.options(tenantId)).templates.filter((t) => !taken.has(t.key) && !taken.has(t.name)).map((t) => ({ processId: null, template: t.key, name: t.name, description: t.description, steps: t.steps })),
      ].filter(fits).slice(0, limit),
    };
  }

  /** The business's own copy of a ready-made process. Atlas wrote it, so nobody has to approve it; a change to it does need a second person. */
  async fromTemplate(user: AuthUser, key: string | undefined): Promise<string> {
    const t = await this.template(user.tenantId, key);
    return this.db.transaction(async (m) => {
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`template:${user.tenantId}:${t.key}`]); // two people starting at once
      const has = await m.findOneBy(Process, { tenantId: user.tenantId, templateKey: t.key });
      if (has) return has.id;
      const p = await m.save(Process, m.create(Process, { tenantId: user.tenantId, templateKey: t.key, number: await this.sequences.next(user.tenantId, 'PRC', m), name: t.name, description: t.description }));
      const v = await m.save(ProcessVersion, m.create(ProcessVersion, { tenantId: user.tenantId, processId: p.id, version: 1, name: t.name, description: t.description, steps: t.steps, status: 'approved', createdBy: user.userId, decidedAt: new Date(), decisionNote: 'Ready-made by Atlas, used as it is.' }));
      await m.update(Process, p.id, { currentVersionId: v.id });
      await this.record(m, user, 'process.adopted', p.id, { number: p.number, name: p.name });
      return p.id;
    });
  }
  private async modules(tenantId: string) {
    const rows: { k: string }[] = await this.db.query(`SELECT module_key AS k FROM tenant_modules WHERE tenant_id = $1 AND enabled`, [tenantId]);
    return new Set(rows.map((r) => r.k));
  }

  async list(tenantId: string, q: ListProcessesQuery) {
    const params: unknown[] = [tenantId];
    let where = 'p.tenant_id = $1';
    if (q.q) {
      params.push(`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      where += ` AND (p.name ILIKE $2 OR p.number ILIKE $2 OR p.description ILIKE $2)`;
    }
    if (q.show === 'ready' || q.show === 'plain') where += ' AND p.is_active AND p.current_version_id IS NOT NULL';
    if (q.show === 'plain') where += ` AND NOT EXISTS (SELECT 1 FROM process_versions v, jsonb_array_elements(v.steps) s WHERE v.id = p.current_version_id AND s->>'goods' IS NOT NULL)`;
    if (q.show === 'waiting') where += ' AND w.id IS NOT NULL';
    if (q.show === 'off') where += ' AND NOT p.is_active';
    const from = `FROM processes p LEFT JOIN process_versions v ON v.id = p.current_version_id LEFT JOIN process_versions w ON w.process_id = p.id AND w.status = 'waiting' WHERE ${where}`;
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${from}`, params);
    const data = await this.db.query(
      `SELECT p.id, p.number, p.name, p.description, p.is_active AS "isActive", v.version, jsonb_array_length(coalesce(v.steps, w.steps, '[]')) AS steps, w.id IS NOT NULL AS waiting,
              (SELECT count(*)::int FROM process_runs r WHERE r.process_id = p.id AND r.status = 'running') AS running, p.updated_at AS "updatedAt"
         ${from} ORDER BY p.is_active DESC, p.name, p.id LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`,
      params,
    );
    return { data, total, page: q.page, limit: q.limit };
  }

  async get(user: AuthUser, id: string) {
    const p = await this.db.manager.findOne(Process, { where: { id, tenantId: user.tenantId } });
    if (!p) throw ProcessErrors.notFound();
    const versions = await this.db.manager.find(ProcessVersion, { where: { processId: id, tenantId: user.tenantId }, order: { version: 'DESC' } });
    const name = await namesOf(this.db, user.tenantId, versions.flatMap((v) => [v.createdBy, v.decidedBy]));
    const waiting = versions.find((v) => v.status === 'waiting');
    const times: { position: number; minutes: number; times: number }[] = p.currentVersionId
      ? await this.db.query(
          `SELECT s.position, round(avg(extract(epoch FROM s.done_at - s.started_at) / 60))::int AS minutes, count(*)::int AS times
             FROM process_run_steps s JOIN process_runs r ON r.id = s.run_id
            WHERE r.version_id = $1 AND r.tenant_id = $2 AND r.status <> 'cancelled' AND s.status = 'done' AND s.done_at > s.started_at GROUP BY s.position`,
          [p.currentVersionId, user.tenantId],
        )
      : [];
    return {
      id: p.id, number: p.number, name: p.name, description: p.description, isActive: p.isActive, currentVersionId: p.currentVersionId,
      versions: versions.map((v) => ({ id: v.id, version: v.version, name: v.name, description: v.description, steps: v.steps, status: v.status, note: v.note, by: name(v.createdBy), at: v.createdAt, decidedBy: name(v.decidedBy), decidedAt: v.decidedAt, decisionNote: v.decisionNote })),
      /** How long each step of the version in use really takes. */
      times,
      mine: waiting?.createdBy === user.userId,
      /** False when it is this person's own change and somebody else can decide. */
      mayDecide: !!waiting && (waiting.createdBy !== user.userId || !(await needsOther(this.db, user.tenantId, user.userId, 'processes.approve', null, 'routine'))),
    };
  }

  /** Changes waiting for this person's yes (for the bell). */
  waitingFor(user: AuthUser): Promise<{ id: string; processId: string; name: string; version: number; at: Date }[]> {
    return this.db.query(
      `SELECT v.id, v.process_id AS "processId", v.name, v.version, v.created_at AS at FROM process_versions v WHERE v.tenant_id = $1 AND v.status = 'waiting' AND v.created_by IS DISTINCT FROM $2 ORDER BY v.created_at DESC LIMIT 20`,
      [user.tenantId, user.userId],
    );
  }

  private async steps(tenantId: string, dto: SaveProcessDto): Promise<StepDef[]> {
    const has = await this.modules(tenantId);
    const first = dto.steps.find((s) => s.goods);
    if (first && first.goods !== 'in') throw ProcessErrors.goodsFirst();
    return dto.steps.map((s) => {
      const kind = GOODS_KINDS.find((g) => g.key === s.goods);
      if (kind && !(has.has(kind.module) && has.has('inventory'))) throw ProcessErrors.momentOff(kind.name);
      // Counting and approving is how such a step ends.
      if (kind) return { name: s.name, help: s.help ?? null, minutes: s.minutes ?? null, doneWhen: null, needsCheck: false, shared: !!s.shared, goods: kind.key };
      const moment = MOMENTS.find((m) => m.key === s.doneWhen);
      if (moment && !has.has(moment.module)) throw ProcessErrors.momentOff(moment.name);
      return { name: s.name, help: s.help ?? null, minutes: s.minutes ?? null, doneWhen: s.doneWhen ?? null, needsCheck: !!s.needsCheck, shared: !!s.shared };
    });
  }

  async create(user: AuthUser, dto: SaveProcessDto) {
    const steps = await this.steps(user.tenantId, dto);
    const id = await this.db.transaction(async (m) => {
      const p = await m.save(Process, m.create(Process, { tenantId: user.tenantId, number: await this.sequences.next(user.tenantId, 'PRC', m), name: dto.name, description: dto.description ?? null }));
      const v = await m.save(ProcessVersion, m.create(ProcessVersion, { tenantId: user.tenantId, processId: p.id, version: 1, name: dto.name, description: dto.description ?? null, steps, note: dto.note ?? null, createdBy: user.userId }));
      await this.record(m, user, 'process.created', p.id, { number: p.number, name: p.name });
      if (!(await needsSecond(m, user.tenantId, user.userId, 'routine'))) await this.use(m, user, p, v);
      return p.id;
    });
    return this.get(user, id);
  }

  /** Where a second person approves everything, nothing changes until then. */
  async change(user: AuthUser, id: string, dto: SaveProcessDto) {
    const steps = await this.steps(user.tenantId, dto);
    await this.db.transaction(async (m) => {
      const p = await this.lock(m, user.tenantId, id);
      if (await m.exists(ProcessVersion, { where: { processId: id, status: 'waiting' } })) throw ProcessErrors.changeWaiting();
      const version = (await m.maximum(ProcessVersion, 'version', { processId: id }))! + 1;
      const v = await m.save(ProcessVersion, m.create(ProcessVersion, { tenantId: user.tenantId, processId: id, version, name: dto.name, description: dto.description ?? null, steps, note: dto.note ?? null, createdBy: user.userId }));
      await this.record(m, user, 'process.change_asked', id, { number: p.number, version, note: dto.note });
      if (!(await needsSecond(m, user.tenantId, user.userId, 'routine'))) await this.use(m, user, p, v);
    });
    return this.get(user, id);
  }

  async decide(user: AuthUser, id: string, versionId: string, approve: boolean, note: string | null) {
    if (!approve && !note) throw ProcessErrors.noteNeeded();
    await this.db.transaction(async (m) => {
      const { p, v } = await this.waiting(m, user.tenantId, id, versionId);
      if (v.createdBy === user.userId && (await needsOther(m, user.tenantId, user.userId, 'processes.approve', null, 'routine'))) throw ProcessErrors.ownChange();
      if (approve) await this.use(m, user, p, v, note);
      else await this.settle(m, user, v, 'refused', note);
      await this.record(m, user, approve ? 'process.approved' : 'process.refused', id, { number: p.number, version: v.version, note, ownChange: v.createdBy === user.userId || undefined });
    });
    return this.get(user, id);
  }

  async withdraw(user: AuthUser, id: string, versionId: string) {
    await this.db.transaction(async (m) => {
      const { p, v } = await this.waiting(m, user.tenantId, id, versionId);
      if (v.createdBy !== user.userId) throw ProcessErrors.notYours();
      await this.settle(m, user, v, 'withdrawn', null);
      await this.record(m, user, 'process.change_withdrawn', id, { number: p.number, version: v.version });
    });
    return this.get(user, id);
  }

  /** Off: nothing new starts from it. Running jobs carry on. */
  async setActive(user: AuthUser, id: string, isActive: boolean) {
    await this.db.transaction(async (m) => {
      const p = await this.lock(m, user.tenantId, id);
      if (p.isActive === isActive) return;
      await m.update(Process, id, { isActive });
      await this.record(m, user, isActive ? 'process.switched_on' : 'process.switched_off', id, { number: p.number });
    });
    return this.get(user, id);
  }

  private async lock(m: EntityManager, tenantId: string, id: string) {
    const p = await m.findOne(Process, { where: { id, tenantId }, lock: { mode: 'pessimistic_write' } });
    if (!p) throw ProcessErrors.notFound();
    return p;
  }
  private async waiting(m: EntityManager, tenantId: string, id: string, versionId: string) {
    const p = await this.lock(m, tenantId, id);
    const v = await m.findOne(ProcessVersion, { where: { id: versionId, processId: id, tenantId } });
    if (v?.status !== 'waiting') throw ProcessErrors.notWaiting();
    return { p, v };
  }
  /** From now on new jobs follow this version. */
  private async use(m: EntityManager, user: AuthUser, p: Process, v: ProcessVersion, note: string | null = null) {
    if (p.currentVersionId) await m.update(ProcessVersion, p.currentVersionId, { status: 'replaced' });
    await m.update(Process, p.id, { currentVersionId: v.id, name: v.name, description: v.description });
    await this.settle(m, user, v, 'approved', note);
  }
  private settle(m: EntityManager, user: AuthUser, v: ProcessVersion, status: VersionStatus, decisionNote: string | null) {
    return m.update(ProcessVersion, v.id, { status, decidedBy: user.userId, decidedAt: new Date(), decisionNote });
  }
  private record(m: EntityManager, user: AuthUser, action: string, entityId: string, details: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'process', entityId, details }, m);
  }
}
