/**
 * TasksService: follow-ups between people.
 *
 * Who sees a task: the person it is given to, the person who made it, and anyone with tasks.view
 * for its branch (a task with no branch is shared across the business).
 * Who changes it: tasks.manage changes anything; the person it is given to may move its status.
 * "Today" is the business's own date (its time zone), so "overdue" is right in Lagos and in Accra.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, DataSource, Repository, SelectQueryBuilder } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { AccessService, BranchScope } from '../access/access.service';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import { CreateTaskDto, ListTasksQuery, UpdateTaskDto } from './dto/task.dto';
import { Task, TaskPriority, TaskStatus } from './task.entity';
import { TaskErrors } from './tasks.errors';

const PRIORITY_ORDER = `CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END`;
const list = (v?: string) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : []);

export interface TaskSummary {
  mine: number;
  overdue: number;
  dueToday: number;
  highPriority: number;
  unassigned: number;
  done7d: number;
  byStatus: Record<TaskStatus, number>;
}

@Injectable()
export class TasksService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Task) private readonly tasks: Repository<Task>,
    private readonly access: AccessService,
    private readonly sequences: SequencesService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly notices: NoticesService,
  ) {}

  /** The business's date today, as YYYY-MM-DD. */
  async today(tenantId: string): Promise<string> {
    const tz = (await this.settings.getOrganisation(tenantId)).timezone || 'Africa/Lagos';
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  }

  private async scope(user: AuthUser): Promise<BranchScope | null> {
    return (await this.access.getAccess(user.tenantId, user.userId)).get('tasks.view') ?? null;
  }

  /** Limits a query to the tasks this person may see. */
  private visible(qb: SelectQueryBuilder<Task>, user: AuthUser, scope: BranchScope | null) {
    qb.andWhere('t.tenant_id = :tenantId', { tenantId: user.tenantId });
    qb.andWhere(
      new Brackets((w) => {
        w.where('t.assignee_id = :me', { me: user.userId }).orWhere('t.created_by = :me', { me: user.userId });
        if (scope === 'all') w.orWhere('TRUE');
        else if (scope) w.orWhere('t.branch_id IS NULL').orWhere('t.branch_id = ANY(:mine)', { mine: scope });
      }),
    );
    return qb;
  }

  async list(user: AuthUser, q: ListTasksQuery) {
    const [scope, today] = await Promise.all([this.scope(user), this.today(user.tenantId)]);
    const qb = this.visible(this.tasks.createQueryBuilder('t'), user, scope);
    this.filter(qb, user, q, today);
    if (q.sort === 'newest') qb.orderBy('t.created_at', 'DESC');
    else if (q.sort === 'updated') qb.orderBy('t.updated_at', 'DESC');
    else if (q.sort === 'priority') qb.orderBy(PRIORITY_ORDER, 'ASC').addOrderBy('t.due_date', 'ASC', 'NULLS LAST');
    else qb.orderBy("CASE WHEN t.status = 'done' THEN 1 ELSE 0 END", 'ASC').addOrderBy('t.due_date', 'ASC', 'NULLS LAST').addOrderBy(PRIORITY_ORDER, 'ASC');
    qb.addOrderBy('t.number', 'DESC').skip((q.page - 1) * q.limit).take(q.limit);
    const [rows, total] = await qb.getManyAndCount();
    return { data: await this.withNames(user.tenantId, rows), total, page: q.page, limit: q.limit, today };
  }

  private filter(qb: SelectQueryBuilder<Task>, user: AuthUser, q: ListTasksQuery, today: string) {
    if (q.q) {
      const text = `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      qb.andWhere('(t.title ILIKE :text OR t.number ILIKE :text OR t.description ILIKE :text OR t.record_label ILIKE :text)', { text });
    }
    const statuses = list(q.status).filter((s) => (Object.values(TaskStatus) as string[]).includes(s));
    if (statuses.length) qb.andWhere('t.status IN (:...statuses)', { statuses });
    const priorities = list(q.priority).filter((p) => (Object.values(TaskPriority) as string[]).includes(p));
    if (priorities.length) qb.andWhere('t.priority IN (:...priorities)', { priorities });
    if (q.assignee === 'me') qb.andWhere('t.assignee_id = :me', { me: user.userId });
    else if (q.assignee === 'none') qb.andWhere('t.assignee_id IS NULL');
    else if (q.assignee && /^[0-9a-f-]{36}$/i.test(q.assignee)) qb.andWhere('t.assignee_id = :who', { who: q.assignee });
    if (q.due === 'overdue') qb.andWhere("t.due_date < :today AND t.status <> 'done'", { today });
    else if (q.due === 'today') qb.andWhere('t.due_date = :today', { today });
    else if (q.due === 'week') qb.andWhere("t.due_date BETWEEN :today AND (:today::date + 6)", { today });
    else if (q.due === 'none') qb.andWhere('t.due_date IS NULL');
    if (q.dueFrom) qb.andWhere('t.due_date >= :dueFrom', { dueFrom: q.dueFrom });
    if (q.dueTo) qb.andWhere('t.due_date <= :dueTo', { dueTo: q.dueTo });
    if (q.recordType) qb.andWhere('t.record_type = :recordType', { recordType: q.recordType });
    if (q.recordId) qb.andWhere('t.record_id = :recordId', { recordId: q.recordId });
    if (q.branchId) qb.andWhere('t.branch_id = :branchId', { branchId: q.branchId });
    if (q.mine === 'true') qb.andWhere('t.created_by = :me', { me: user.userId });
  }

  /** Adds assigneeName and createdByName to each task. */
  private async withNames(tenantId: string, rows: Task[]) {
    const ids = [...new Set(rows.flatMap((t) => [t.assigneeId, t.createdBy]).filter(Boolean))];
    const people: { id: string; name: string }[] = ids.length ? await this.dataSource.query(`SELECT id, full_name AS name FROM users WHERE tenant_id = $1 AND id = ANY($2) UNION ALL SELECT id, 'Platform admin (' || full_name || ')' FROM platform_admins WHERE id = ANY($2)`, [tenantId, ids]) : [];
    const name = new Map(people.map((p) => [p.id, p.name]));
    return rows.map((t) => ({ ...t, assigneeName: t.assigneeId ? (name.get(t.assigneeId) ?? null) : null, createdByName: t.createdBy ? (name.get(t.createdBy) ?? null) : null }));
  }

  /** Counts for the chips and stat cards, over the tasks this person may see. */
  async summary(user: AuthUser, branchId?: string): Promise<TaskSummary> {
    const [scope, today] = await Promise.all([this.scope(user), this.today(user.tenantId)]);
    const qb = this.visible(this.tasks.createQueryBuilder('t'), user, scope);
    if (branchId) qb.andWhere('t.branch_id = :branchId', { branchId });
    const open = "t.status <> 'done'";
    const row = await qb
      .select(`COUNT(*) FILTER (WHERE t.assignee_id = :me AND ${open})`, 'mine')
      .addSelect(`COUNT(*) FILTER (WHERE t.due_date < :today AND ${open})`, 'overdue')
      .addSelect(`COUNT(*) FILTER (WHERE t.due_date = :today AND ${open})`, 'dueToday')
      .addSelect(`COUNT(*) FILTER (WHERE t.priority IN ('high','urgent') AND ${open})`, 'highPriority')
      .addSelect(`COUNT(*) FILTER (WHERE t.assignee_id IS NULL AND ${open})`, 'unassigned')
      .addSelect(`COUNT(*) FILTER (WHERE t.completed_at >= now() - interval '7 days')`, 'done7d')
      .addSelect(`COUNT(*) FILTER (WHERE t.status = 'todo')`, 'todo')
      .addSelect(`COUNT(*) FILTER (WHERE t.status = 'in_progress')`, 'inProgress')
      .addSelect(`COUNT(*) FILTER (WHERE t.status = 'done')`, 'done')
      .setParameter('today', today)
      .getRawOne();
    const n = (k: string) => Number(row?.[k] ?? 0);
    return {
      mine: n('mine'),
      overdue: n('overdue'),
      dueToday: n('dueToday'),
      highPriority: n('highPriority'),
      unassigned: n('unassigned'),
      done7d: n('done7d'),
      byStatus: { todo: n('todo'), in_progress: n('inProgress'), done: n('done') },
    };
  }

  async get(user: AuthUser, id: string): Promise<Task> {
    const task = await this.visible(this.tasks.createQueryBuilder('t'), user, await this.scope(user)).andWhere('t.id = :id', { id }).getOne();
    if (!task) throw TaskErrors.notFound();
    return task;
  }

  /** Active people of this business, for the assignee picker. */
  async people(tenantId: string, q?: string, limit = 30) {
    const params: unknown[] = [tenantId];
    let where = `tenant_id = $1 AND status = 'active'`;
    if (q) {
      params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      where += ` AND (full_name ILIKE $2 OR email ILIKE $2)`;
    }
    return this.dataSource.query(`SELECT id, full_name AS "fullName", email FROM users WHERE ${where} ORDER BY full_name LIMIT ${Math.min(Math.max(1, Math.trunc(limit) || 30), 50)}`, params);
  }

  private async checkAssignee(tenantId: string, id: string | null | undefined) {
    if (!id) return;
    const [row] = await this.dataSource.query(`SELECT 1 FROM users WHERE tenant_id = $1 AND id = $2 AND status = 'active'`, [tenantId, id]);
    if (!row) throw TaskErrors.assigneeNotFound();
  }

  private async checkBranch(user: AuthUser, branchId: string | null | undefined) {
    if (!branchId) return;
    const scope = await this.access.requireScope(user, 'tasks.manage');
    if (scope !== 'all' && !scope.includes(branchId)) throw TaskErrors.branchNotAllowed();
  }

  async create(user: AuthUser, dto: CreateTaskDto): Promise<Task> {
    if (!!dto.recordType !== !!dto.recordId) throw TaskErrors.recordIncomplete();
    await Promise.all([this.checkAssignee(user.tenantId, dto.assigneeId), this.checkBranch(user, dto.branchId)]);
    const task = await this.dataSource.transaction(async (m) => {
      const number = await this.sequences.next(user.tenantId, 'TSK', m);
      const status = dto.status ?? TaskStatus.TODO;
      const saved = await m.getRepository(Task).save(
        m.getRepository(Task).create({
          tenantId: user.tenantId,
          number,
          title: dto.title,
          description: dto.description ?? null,
          priority: dto.priority ?? TaskPriority.NORMAL,
          status,
          dueDate: dto.dueDate ?? null,
          assigneeId: dto.assigneeId ?? null,
          branchId: dto.branchId ?? null,
          recordType: dto.recordType ?? null,
          recordId: dto.recordId ?? null,
          recordLabel: dto.recordLabel ?? null,
          createdBy: user.userId,
          completedAt: status === TaskStatus.DONE ? new Date() : null,
          completedBy: status === TaskStatus.DONE ? user.userId : null,
        }),
      );
      await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'task.created', entityType: 'task', entityId: saved.id, details: { number, assigneeId: saved.assigneeId } }, m);
      return saved;
    });
    await this.tellAssignee(user, task);
    return task;
  }

  /** The person a task is given to hears of it, unless they gave it to themselves. */
  private async tellAssignee(user: AuthUser, task: Task) {
    if (!task.assigneeId || task.assigneeId === user.userId || task.status === TaskStatus.DONE) return;
    const staff = await this.settings.isModuleEnabled(user.tenantId, 'staff');
    await this.notices.tell(user.tenantId, [task.assigneeId], { title: `Task for you: ${task.title}`, detail: `${task.number}${task.dueDate ? `, due ${task.dueDate}` : ''}`, href: staff ? '/my-space' : '/dashboard' });
  }

  async update(user: AuthUser, id: string, dto: UpdateTaskDto): Promise<Task> {
    const task = await this.get(user, id);
    const manage = (await this.access.getAccess(user.tenantId, user.userId)).has('tasks.manage');
    const onlyStatus = Object.keys(dto).every((k) => k === 'status');
    if (!manage && !(onlyStatus && task.assigneeId === user.userId)) throw TaskErrors.onlyStatus();
    if (dto.assigneeId !== undefined) await this.checkAssignee(user.tenantId, dto.assigneeId);
    if (dto.branchId !== undefined) await this.checkBranch(user, dto.branchId);

    const before = { status: task.status, assigneeId: task.assigneeId };
    Object.assign(task, Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)));
    if (dto.status && dto.status !== before.status) {
      task.completedAt = dto.status === TaskStatus.DONE ? new Date() : null;
      task.completedBy = dto.status === TaskStatus.DONE ? user.userId : null;
    }
    // Given to somebody by hand: it stays there, whoever is out of office.
    if (dto.assigneeId !== undefined && dto.assigneeId !== before.assigneeId) task.passedFromId = null;
    const saved = await this.tasks.save(task);
    if (saved.assigneeId !== before.assigneeId) await this.tellAssignee(user, saved);
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'task.updated', entityType: 'task', entityId: id, details: { changed: Object.keys(dto), before } });
    return saved;
  }

  async remove(user: AuthUser, id: string): Promise<{ id: string }> {
    const task = await this.get(user, id);
    await this.tasks.delete({ id, tenantId: user.tenantId });
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'task.deleted', entityType: 'task', entityId: id, details: { number: task.number, title: task.title } });
    return { id };
  }
}
