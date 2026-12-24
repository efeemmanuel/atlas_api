/** StaffService: the directory. Who works here, in which department and teams, under whom; and each person's own space. */
import { Injectable } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { ATLAS } from '../notices/notice.entity';
import { NoticesService } from '../notices/notices.service';
import { auditOf, AwayService, mySpace } from './away.service';
import { LeaveService } from './leave.service';
import { DepartmentDto, ListStaffQuery, PlaceDto, TeamDto } from './staff.dto';
import { LeaveType, StaffDepartment, StaffProfile, StaffTeam } from './staff.entity';
import { StaffErrors } from './staff.errors';
import { Lines, Who, WorkplaceService } from './workplace.service';

const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const OUT = `(SELECT DISTINCT ON (user_id) user_id, starts_on, ends_on, relief_id FROM staff_absences WHERE tenant_id = $1 AND closed_at IS NULL AND starts_on <= $2 AND (ends_on IS NULL OR ends_on >= $2) ORDER BY user_id, ends_on DESC NULLS FIRST)`;

export interface PersonRow { id: string; name: string; email: string; phone: string | null; jobTitle: string | null; staffNumber: string | null; startedOn: string | null; branchId: string | null; departmentId: string | null; department: string | null; teams: { id: string; name: string }[]; managerId: string | null; manager: string | null; reports: number; away: { until: string | null; relief: string | null } | null }

@Injectable()
export class StaffService {
  constructor(
    private readonly db: DataSource,
    private readonly work: WorkplaceService,
    private readonly leave: LeaveService,
    private readonly away: AwayService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
  ) {}

  // =================================================================== people

  private from(ws: string) {
    return `FROM ${this.work.people(ws)} p LEFT JOIN staff_profiles x ON x.tenant_id = $1 AND x.user_id = p.id LEFT JOIN staff_departments d ON d.id = x.department_id
      LEFT JOIN ${this.work.people(ws)} b ON b.id = x.manager_id AND b.active LEFT JOIN ${OUT} o ON o.user_id = p.id LEFT JOIN ${this.work.people(ws)} f ON f.id = o.relief_id WHERE p.active`;
  }
  private readonly fields = `p.id, p.name, p.email, p.phone, x.job_title AS "jobTitle", x.staff_number AS "staffNumber", x.started_on::text AS "startedOn", x.branch_id AS "branchId", x.department_id AS "departmentId", d.name AS department,
    coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) ORDER BY t.name) FROM staff_teams t WHERE t.tenant_id = $1 AND t.id = ANY(x.team_ids)), '[]') AS teams,
    b.id AS "managerId", b.name AS manager, (SELECT count(*)::int FROM staff_profiles r JOIN PEOPLE q ON q.id = r.user_id AND q.active WHERE r.tenant_id = $1 AND r.manager_id = p.id) AS reports,
    CASE WHEN o.user_id IS NULL THEN NULL ELSE jsonb_build_object('until', o.ends_on, 'relief', f.name) END AS away`;
  private select = (ws: string) => `SELECT ${this.fields.replace('PEOPLE', this.work.people(ws))} ${this.from(ws)}`;

  async list(who: Who, q: ListStaffQuery): Promise<{ data: PersonRow[]; total: number; page: number; limit: number }> {
    const params: unknown[] = [who.ws, await this.work.today(who.ws)], where: string[] = [];
    const p = (v: unknown) => `$${params.push(v)}`;
    if (q.q) { const x = p(like(q.q)); where.push(`(p.name ILIKE ${x} OR x.job_title ILIKE ${x} OR x.staff_number ILIKE ${x})`); }
    if (q.departmentId) where.push(`x.department_id = ${p(q.departmentId)}`);
    if (q.teamId) where.push(`${p(q.teamId)}::uuid = ANY(x.team_ids)`);
    if (q.managerId) where.push(`x.manager_id = ${p(q.managerId)}`);
    if (q.branchId) where.push(`x.branch_id = ${p(q.branchId)}`);
    if (q.show) where.push({ away: 'o.user_id IS NOT NULL', in: 'o.user_id IS NULL', no_department: 'x.department_id IS NULL', no_manager: 'b.id IS NULL' }[q.show]);
    const more = where.map((w) => ` AND ${w}`).join('');
    const order = { name: 'p.name', department: 'd.name NULLS LAST, p.name', newest: 'coalesce(x.started_on, p.joined::date) DESC, p.name' }[q.sort];
    const [data, [{ n }]] = await Promise.all([
      this.db.query(`${this.select(who.ws)}${more} ORDER BY ${order}, p.id LIMIT ${Number(q.limit)} OFFSET ${(q.page - 1) * q.limit}`, params),
      this.db.query(`SELECT count(*)::int AS n ${this.from(who.ws)}${more}`, params),
    ]);
    return { data, total: n, page: q.page, limit: q.limit };
  }

  async summary(who: Who, branchId?: string) {
    const [row] = await this.db.query(
      `SELECT count(*)::int AS people, count(o.user_id)::int AS away, count(*) FILTER (WHERE x.department_id IS NULL)::int AS "noDepartment", count(*) FILTER (WHERE b.id IS NULL)::int AS "noManager" ${this.from(who.ws)} AND ($3::uuid IS NULL OR x.branch_id = $3)`,
      [who.ws, await this.work.today(who.ws), branchId ?? null]);
    const [made] = await this.db.query(`SELECT (SELECT count(*)::int FROM staff_departments WHERE tenant_id = $1) AS departments, (SELECT count(*)::int FROM staff_teams WHERE tenant_id = $1) AS teams`, [who.ws]);
    return { ...row, ...made };
  }

  /** Everyone at once, for the chart of who reports to whom. */
  async chart(who: Who) {
    const data: PersonRow[] = await this.db.query(`${this.select(who.ws)} ORDER BY p.name LIMIT 2000`, [who.ws, await this.work.today(who.ws)]);
    return data.map(({ id, name, jobTitle, department, managerId, away }) => ({ id, name, jobTitle, department, managerId, away }));
  }

  /** Names to choose from (a relief, a line manager…). Everyone who works here may see these. */
  async colleagues(who: Who, q?: string, me = false, limit = 30) {
    const params: unknown[] = [who.ws, await this.work.today(who.ws)];
    let where = '';
    if (!me) where += ` AND p.id <> $${params.push(who.userId)}`;
    if (q) { const n = params.push(like(q)); where += ` AND (p.name ILIKE $${n} OR x.job_title ILIKE $${n})`; }
    const rows: PersonRow[] = await this.db.query(`${this.select(who.ws)}${where} ORDER BY p.name LIMIT $${params.push(limit)}`, params);
    return { data: rows.map((r) => ({ id: r.id, name: r.name, jobTitle: r.jobTitle, department: r.department, away: r.away })), total: rows.length };
  }

  private async person(ws: string, id: string): Promise<PersonRow> {
    const [row] = await this.db.query(`${this.select(ws)} AND p.id = $3`, [ws, await this.work.today(ws), id]);
    if (!row) throw StaffErrors.personNotFound();
    return row;
  }

  /** One person: for themselves, anyone above them, and people who may see the directory. Leave only for the first two and with "View everyone's leave". */
  async get(who: Who, id: string) {
    const l = await this.work.lines(who.ws, await this.work.today(who.ws));
    const close = id === who.userId || (!who.guest && this.work.above(l, id).includes(who.userId)), seesLeave = close || who.can('leave.view');
    if (!close && !who.can('staff.view') && !seesLeave) throw StaffErrors.personNotFound();
    const p = await this.person(who.ws, id);
    const [reports, balances, history, heads] = await Promise.all([
      this.reportsOf(who.ws, id, l),
      seesLeave ? this.leave.balances(who.ws, id, (await this.work.today(who.ws)).slice(0, 4)) : null,
      seesLeave ? this.leave.history(who.ws, id) : null,
      this.db.query(`SELECT name, 'Head of department' AS what FROM staff_departments WHERE tenant_id = $1 AND head_id = $2 UNION ALL SELECT name, 'Team lead' FROM staff_teams WHERE tenant_id = $1 AND lead_id = $2 ORDER BY 1`, [who.ws, id]),
    ]);
    return { ...p, reportsList: reports, balances, leave: history, heads, isMe: id === who.userId };
  }
  private async reportsOf(ws: string, id: string, l: Lines) {
    const rows: PersonRow[] = await this.db.query(`${this.select(ws)} AND x.manager_id = $3 ORDER BY p.name`, [ws, await this.work.today(ws), id]);
    return rows.map((r) => ({ id: r.id, name: r.name, jobTitle: r.jobTitle, department: r.department, away: r.away, under: this.work.under(l, r.id).length }));
  }

  async place(who: Who, id: string, dto: PlaceDto) {
    const before = await this.person(who.ws, id);
    if (dto.departmentId) await this.department(who.ws, dto.departmentId);
    if (dto.teamIds?.length && (await this.db.getRepository(StaffTeam).countBy({ tenantId: who.ws, id: In(dto.teamIds) })) !== new Set(dto.teamIds).size) throw StaffErrors.teamNotFound();
    if (dto.branchId && (who.ws === ATLAS || !(await this.db.query(`SELECT 1 FROM branches WHERE tenant_id = $1 AND id = $2`, [who.ws, dto.branchId])).length)) throw StaffErrors.branchNotFound();
    await this.db.transaction(async (m) => {
      if (dto.managerId) {
        // One change of line managers at a time, so two together can't close a circle.
        await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`lines:${who.ws}`]);
        if (dto.managerId === id) throw StaffErrors.ownManager();
        const name = await this.work.assertActive(who.ws, dto.managerId);
        if (this.work.above(await this.work.lines(who.ws, await this.work.today(who.ws), m), dto.managerId).includes(id)) throw StaffErrors.managerLoop(name);
      }
      await m.query(`INSERT INTO staff_profiles (tenant_id, user_id) VALUES ($1, $2) ON CONFLICT (tenant_id, user_id) DO NOTHING`, [who.ws, id]);
      const changes = Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined));
      if (changes.teamIds) changes.teamIds = [...new Set(dto.teamIds)];
      if (Object.keys(changes).length) await m.update(StaffProfile, { tenantId: who.ws, userId: id }, changes);
    });
    const after = await this.person(who.ws, id);
    const pick = (p: PersonRow) => ({ jobTitle: p.jobTitle, staffNumber: p.staffNumber, startedOn: p.startedOn, department: p.department, teams: p.teams.map((t) => t.name), manager: p.manager });
    await this.log(who, 'staff.placed', id, { name: after.name, before: pick(before), after: pick(after) });
    if (after.managerId && after.managerId !== before.managerId) {
      await this.notices.tell(who.ws, [after.managerId], { title: `${after.name} now reports to you`, detail: 'You will hear when they ask for leave or are out of office.', href: mySpace(who.ws), email: true });
      await this.notices.tell(who.ws, [id], { title: `${after.manager} is your line manager now`, detail: 'Your leave requests go to them.', href: mySpace(who.ws) });
    }
    return this.get(who, id);
  }

  async allowances(who: Who, id: string, given: Record<string, number>) {
    const p = await this.person(who.ws, id), types = await this.db.getRepository(LeaveType).findBy({ tenantId: who.ws });
    const next: Record<string, number> = {};
    for (const [typeId, n] of Object.entries(given)) {
      if (!types.some((t) => t.id === typeId) || !Number.isInteger(n) || n < 0 || n > 366) throw StaffErrors.typeNotFound();
      next[typeId] = n;
    }
    await this.db.query(`INSERT INTO staff_profiles (tenant_id, user_id, allowances) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, user_id) DO UPDATE SET allowances = excluded.allowances, updated_at = now()`, [who.ws, id, JSON.stringify(next)]);
    await this.log(who, 'staff.allowance_changed', id, { name: p.name, days: Object.fromEntries(Object.entries(next).map(([k, n]) => [types.find((t) => t.id === k)!.name, n])) });
    return this.get(who, id);
  }

  // ==================================================== departments and teams

  async departments(ws: string) {
    const [departments, teams] = await Promise.all([
      this.db.query(
        `SELECT d.id, d.name, d.description, h.id AS "headId", h.name AS head, (SELECT count(*)::int FROM staff_profiles x JOIN ${this.work.people(ws)} p ON p.id = x.user_id AND p.active WHERE x.department_id = d.id) AS people,
                (SELECT count(*)::int FROM staff_profiles x JOIN ${OUT} o ON o.user_id = x.user_id WHERE x.department_id = d.id) AS away
         FROM staff_departments d LEFT JOIN ${this.work.people(ws)} h ON h.id = d.head_id AND h.active WHERE d.tenant_id = $1 ORDER BY d.name`, [ws, await this.work.today(ws)]),
      this.db.query(
        `SELECT t.id, t.name, t.description, t.department_id AS "departmentId", h.id AS "leadId", h.name AS lead,
                coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) ORDER BY p.name) FROM staff_profiles x JOIN ${this.work.people(ws)} p ON p.id = x.user_id AND p.active WHERE x.tenant_id = $1 AND t.id = ANY(x.team_ids)), '[]') AS members
         FROM staff_teams t LEFT JOIN ${this.work.people(ws)} h ON h.id = t.lead_id AND h.active WHERE t.tenant_id = $1 ORDER BY t.name`, [ws]),
    ]);
    return { departments, teams };
  }
  private async department(ws: string, id: string) {
    const d = await this.db.getRepository(StaffDepartment).findOneBy({ tenantId: ws, id });
    if (!d) throw StaffErrors.departmentNotFound();
    return d;
  }
  private async nameFree(ws: string, table: 'staff_departments' | 'staff_teams', name: string, id: string | null) {
    const [taken] = await this.db.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1 AND lower(name) = lower($2) AND id IS DISTINCT FROM $3::uuid`, [ws, name, id]);
    if (taken) throw StaffErrors.nameTaken(name);
  }

  async saveDepartment(who: Who, id: string | null, dto: DepartmentDto) {
    const row = id ? await this.department(who.ws, id) : this.db.getRepository(StaffDepartment).create({ tenantId: who.ws });
    await this.nameFree(who.ws, 'staff_departments', dto.name, id);
    if (dto.headId && dto.headId !== row.headId) await this.work.assertActive(who.ws, dto.headId);
    const before = id ? { name: row.name, description: row.description } : null;
    const saved = await this.db.getRepository(StaffDepartment).save(Object.assign(row, { name: dto.name, description: dto.description ?? null, headId: dto.headId ?? null }));
    await this.log(who, id ? 'staff.department_changed' : 'staff.department_added', saved.id, { name: saved.name, before });
    return this.departments(who.ws);
  }
  async removeDepartment(who: Who, id: string) {
    const d = await this.department(who.ws, id);
    const [{ n }] = await this.db.query(`SELECT count(*)::int AS n FROM staff_profiles x JOIN ${this.work.people(who.ws)} p ON p.id = x.user_id AND p.active WHERE x.tenant_id = $1 AND x.department_id = $2`, [who.ws, id]);
    if (n) throw StaffErrors.departmentInUse(n);
    await this.db.transaction(async (m) => {
      await m.update(StaffTeam, { tenantId: who.ws, departmentId: id }, { departmentId: null });
      await m.update(StaffProfile, { tenantId: who.ws, departmentId: id }, { departmentId: null }); // people who left
      await m.delete(StaffDepartment, { tenantId: who.ws, id });
    });
    await this.log(who, 'staff.department_deleted', id, { name: d.name });
    return this.departments(who.ws);
  }

  async saveTeam(who: Who, id: string | null, dto: TeamDto) {
    const repo = this.db.getRepository(StaffTeam);
    const row = id ? await repo.findOneBy({ tenantId: who.ws, id }) : repo.create({ tenantId: who.ws });
    if (!row) throw StaffErrors.teamNotFound();
    await this.nameFree(who.ws, 'staff_teams', dto.name, id);
    if (dto.departmentId) await this.department(who.ws, dto.departmentId);
    if (dto.leadId && dto.leadId !== row.leadId) await this.work.assertActive(who.ws, dto.leadId);
    const members = dto.memberIds && [...new Set(dto.memberIds)];
    if (members?.length) {
      const [{ n }] = await this.db.query(`SELECT count(*)::int AS n FROM ${this.work.people(who.ws)} p WHERE active AND id = ANY($2::uuid[])`, [who.ws, members]);
      if (n !== members.length) throw StaffErrors.notActive();
    }
    const before = id ? { name: row.name } : null;
    const saved = await this.db.transaction(async (m) => {
      const team = await m.save(Object.assign(row, { name: dto.name, description: dto.description ?? null, departmentId: dto.departmentId ?? null, leadId: dto.leadId ?? null }));
      if (members) {
        await m.query(`UPDATE staff_profiles SET team_ids = array_remove(team_ids, $2::uuid) WHERE tenant_id = $1 AND $2::uuid = ANY(team_ids) AND NOT user_id = ANY($3::uuid[])`, [who.ws, team.id, members]);
        await m.query(
          `INSERT INTO staff_profiles (tenant_id, user_id, team_ids) SELECT $1, u, ARRAY[$2::uuid] FROM unnest($3::uuid[]) u
           ON CONFLICT (tenant_id, user_id) DO UPDATE SET team_ids = CASE WHEN $2::uuid = ANY(staff_profiles.team_ids) THEN staff_profiles.team_ids ELSE staff_profiles.team_ids || $2::uuid END`, [who.ws, team.id, members]);
      }
      return team;
    });
    await this.log(who, id ? 'staff.team_changed' : 'staff.team_added', saved.id, { name: saved.name, before, ...(members && { members: members.length }) });
    return this.departments(who.ws);
  }
  async removeTeam(who: Who, id: string) {
    const team = await this.db.getRepository(StaffTeam).findOneBy({ tenantId: who.ws, id });
    if (!team) throw StaffErrors.teamNotFound();
    await this.db.transaction(async (m) => {
      await m.query(`UPDATE staff_profiles SET team_ids = array_remove(team_ids, $2::uuid) WHERE tenant_id = $1 AND $2::uuid = ANY(team_ids)`, [who.ws, id]);
      await m.delete(StaffTeam, { tenantId: who.ws, id });
    });
    await this.log(who, 'staff.team_deleted', id, { name: team.name });
    return this.departments(who.ws);
  }

  // ================================================================= my space

  async mine(who: Who) {
    this.work.self(who);
    const today = await this.work.today(who.ws), l = await this.work.lines(who.ws, today);
    const [me, now, balances, leave, toDecide, reports, near, coming, tasks] = await Promise.all([
      this.person(who.ws, who.userId), this.away.now(who), this.leave.balances(who.ws, who.userId, today.slice(0, 4)), this.leave.history(who.ws, who.userId, 20), this.leave.toDecide(who, l), this.reportsOf(who.ws, who.userId, l),
      // Who in my department is out today: names only, not why.
      this.db.query(`${this.select(who.ws)} AND o.user_id IS NOT NULL AND p.id <> $3 AND x.department_id = (SELECT department_id FROM staff_profiles WHERE tenant_id = $1 AND user_id = $3) ORDER BY p.name LIMIT 20`, [who.ws, today, who.userId]) as Promise<PersonRow[]>,
      this.db.query(`SELECT starts_on::text AS "startsOn", ends_on::text AS "endsOn", leave_id AS "leaveId", id FROM staff_absences WHERE tenant_id = $1 AND user_id = $2 AND closed_at IS NULL AND starts_on > $3 ORDER BY starts_on LIMIT 5`, [who.ws, who.userId, today]),
      who.ws === ATLAS ? [] : this.db.query(
        `SELECT t.id, t.number, t.title, t.priority, t.status, t.due_date::text AS "dueDate", f.full_name AS "passedFrom" FROM tasks t LEFT JOIN users f ON f.id = t.passed_from_id
         WHERE t.tenant_id = $1 AND t.assignee_id = $2 AND t.status <> 'done' ORDER BY t.due_date NULLS LAST, t.created_at LIMIT 50`, [who.ws, who.userId]),
    ]);
    return { me, now, balances, leave, toDecide, reports, under: this.work.under(l, who.userId).length, awayNear: near.map((p) => ({ id: p.id, name: p.name, away: p.away })), coming, tasks, today };
  }

  /** An absence that has not started yet, set by hand. */
  async dropOut(who: Who, id: string) {
    this.work.self(who);
    const [row] = await this.db.query(`SELECT id FROM staff_absences WHERE tenant_id = $1 AND user_id = $2 AND id = $3 AND leave_id IS NULL AND closed_at IS NULL`, [who.ws, who.userId, id]);
    if (!row) throw StaffErrors.notOut();
    await this.away.close(who.ws, id);
    await this.log(who, 'staff.back', who.userId, {});
    return this.away.now(who);
  }

  private log(who: Who, action: string, entityId: string, details: Record<string, unknown>) {
    return this.audit.record({ tenantId: auditOf(who.ws), actorUserId: who.userId, action, entityType: 'staff', entityId, details });
  }
}
