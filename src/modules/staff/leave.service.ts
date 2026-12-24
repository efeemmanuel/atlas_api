/**
 * LeaveService: kinds of leave, how many days each person has, and requests from asking to coming back.
 *
 * Days are working days (weekends and public holidays don't count) and belong to a calendar year; leave over New Year counts
 * in both. Waiting requests already hold their days, so two requests can't use the same ones. Somebody else always decides;
 * only when nobody at all is above a person does their leave count at once.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SequencesService } from '../../common/sequences/sequences';
import { addDays, daysBetween } from '../billing/days';
import { NoticesService } from '../notices/notices.service';
import { auditOf, AwayService, mySpace, plainDay } from './away.service';
import { backOn, daysInYear, Week, workingDays, yearsOf } from './leave-days';
import { AskLeaveDto, CalendarQuery, LeaveRulesDto, LeaveTypeDto, ListLeaveQuery, PreviewQuery } from './staff.dto';
import { LeaveRequest, LeaveType, StaffAbsence, StaffProfile, StaffSettings } from './staff.entity';
import { StaffErrors } from './staff.errors';
import { Lines, Who, WorkplaceService } from './workplace.service';

export interface Balance { typeId: string; name: string; paid: boolean; allowance: number | null; own: boolean; used: number; waiting: number; left: number | null }
const count = (n: number) => (n === 1 ? '1 working day' : `${n} working days`);
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
export const leaveHref = (ws: string, id: string) => `${mySpace(ws).replace('/my-space', '')}/leave/requests/${id}`;

@Injectable()
export class LeaveService {
  constructor(
    private readonly db: DataSource,
    private readonly work: WorkplaceService,
    private readonly away: AwayService,
    private readonly notices: NoticesService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
  ) {}

  // ==================================================================== rules

  async setup(ws: string) {
    const { workDays, holidays, reliefRequired } = await this.work.rules(ws);
    return { workDays, holidays, reliefRequired, types: await this.types(ws) };
  }
  private types(ws: string) {
    return this.db.getRepository(LeaveType).find({ where: { tenantId: ws }, order: { position: 'ASC', name: 'ASC' } });
  }
  async saveRules(who: Who, dto: LeaveRulesDto) {
    const before = await this.work.rules(who.ws);
    const holidays = [...new Map(dto.holidays.map((h) => [h.date, { date: h.date, name: h.name }])).values()].sort((a, b) => a.date.localeCompare(b.date));
    const next = { workDays: [...new Set(dto.workDays)].sort(), holidays, reliefRequired: dto.reliefRequired };
    await this.db.getRepository(StaffSettings).update({ tenantId: who.ws }, next);
    await this.log(who, 'staff.leave_rules_changed', undefined, { before: { workDays: before.workDays, holidays: before.holidays, reliefRequired: before.reliefRequired }, after: next });
    return this.setup(who.ws);
  }
  async saveType(who: Who, id: string | null, dto: LeaveTypeDto) {
    await this.work.rules(who.ws);
    const all = await this.types(who.ws);
    const type = id ? all.find((t) => t.id === id) : this.db.getRepository(LeaveType).create({ tenantId: who.ws, position: all.length });
    if (!type) throw StaffErrors.typeNotFound();
    if (all.some((t) => t.id !== id && t.name.toLowerCase() === dto.name.toLowerCase())) throw StaffErrors.nameTaken(dto.name);
    const before = id ? { name: type.name, daysPerYear: type.daysPerYear, paid: type.paid, active: type.active } : null;
    Object.assign(type, { name: dto.name, daysPerYear: dto.daysPerYear ?? null, paid: dto.paid, active: dto.active ?? true });
    const saved = await this.db.getRepository(LeaveType).save(type);
    await this.log(who, id ? 'staff.leave_type_changed' : 'staff.leave_type_added', saved.id, { name: saved.name, before, after: { name: saved.name, daysPerYear: saved.daysPerYear, paid: saved.paid, active: saved.active } });
    return this.setup(who.ws);
  }

  // ================================================================= balances

  /** What a person has of each kind of leave in a year. */
  async balances(ws: string, userId: string, year: string, m: EntityManager = this.db.manager): Promise<Balance[]> {
    const week = await this.work.rules(ws);
    const types = await m.find(LeaveType, { where: { tenantId: ws }, order: { position: 'ASC', name: 'ASC' } });
    const profile = await m.findOneBy(StaffProfile, { tenantId: ws, userId });
    const taken: { typeId: string; a: string; b: string; status: string }[] = await m.query(
      `SELECT type_id AS "typeId", starts_on::text AS a, ends_on::text AS b, status FROM staff_leave WHERE tenant_id = $1 AND user_id = $2 AND status IN ('waiting', 'approved') AND starts_on <= $4 AND ends_on >= $3`, [ws, userId, `${year}-01-01`, `${year}-12-31`]);
    const sum = (typeId: string, status: string) => taken.filter((t) => t.typeId === typeId && t.status === status).reduce((n, t) => n + daysInYear(t.a, t.b, year, week), 0);
    return types.flatMap((t) => {
      const used = sum(t.id, 'approved'), waiting = sum(t.id, 'waiting'), own = profile?.allowances[t.id];
      if (!t.active && !used && !waiting) return [];
      const allowance = own ?? t.daysPerYear;
      return [{ typeId: t.id, name: t.name, paid: t.paid, allowance, own: own !== undefined, used, waiting, left: allowance === null ? null : allowance - used - waiting }];
    });
  }

  /** While filling in the form: how many days it is, what is left, and who else is away then. */
  async preview(who: Who, q: PreviewQuery) {
    this.work.self(who);
    this.checkDates(q.from, q.to);
    const week = await this.work.rules(who.ws), year = q.from.slice(0, 4);
    const [balances, others, covering] = await Promise.all([this.balances(who.ws, who.userId, year), this.othersAway(who.ws, who.userId, q.from, q.to), this.coversThen(who.ws, who.userId, q.from, q.to)]);
    const b = balances.find((x) => x.typeId === q.typeId);
    return { days: workingDays(q.from, q.to, week), left: b?.left ?? null, year, backOn: backOn(q.to, week), others, covering };
  }
  /** People of the same department who are away on some of those days. */
  private async othersAway(ws: string, userId: string, from: string, to: string): Promise<{ name: string; startsOn: string; endsOn: string | null }[]> {
    return this.db.query(
      `SELECT p.name, a.starts_on::text AS "startsOn", a.ends_on::text AS "endsOn" FROM staff_absences a JOIN ${this.work.people(ws)} p ON p.id = a.user_id JOIN staff_profiles x ON x.tenant_id = a.tenant_id AND x.user_id = a.user_id
       WHERE a.tenant_id = $1 AND a.closed_at IS NULL AND a.user_id <> $2 AND a.starts_on <= $4 AND (a.ends_on IS NULL OR a.ends_on >= $3) AND x.department_id = (SELECT department_id FROM staff_profiles WHERE tenant_id = $1 AND user_id = $2) ORDER BY a.starts_on LIMIT 10`,
      [ws, userId, from, to]);
  }
  /** People this person promised to take over for on some of those days. */
  private async coversThen(ws: string, userId: string, from: string, to: string): Promise<{ name: string; startsOn: string; endsOn: string | null }[]> {
    return this.db.query(
      `SELECT p.name, a.starts_on::text AS "startsOn", a.ends_on::text AS "endsOn" FROM staff_absences a JOIN ${this.work.people(ws)} p ON p.id = a.user_id
       WHERE a.tenant_id = $1 AND a.closed_at IS NULL AND a.relief_id = $2 AND a.starts_on <= $4 AND (a.ends_on IS NULL OR a.ends_on >= $3) ORDER BY a.starts_on LIMIT 10`, [ws, userId, from, to]);
  }
  private checkDates(from: string, to: string) {
    if (to < from) throw StaffErrors.datesBackwards();
    if (daysBetween(from, to) > 366) throw StaffErrors.tooLong();
  }

  // ================================================================= requests

  async ask(who: Who, dto: AskLeaveDto) {
    this.work.self(who);
    this.checkDates(dto.startsOn, dto.endsOn);
    const [week, today] = await Promise.all([this.work.rules(who.ws), this.work.today(who.ws)]);
    if (dto.startsOn < addDays(today, -30)) throw StaffErrors.tooFarBack();
    const days = workingDays(dto.startsOn, dto.endsOn, week);
    if (!days) throw StaffErrors.noWorkingDays();
    if (!dto.reliefId && week.reliefRequired) throw StaffErrors.reliefNeeded();
    const l = await this.work.lines(who.ws, today);
    const first = this.work.firstDeciders(l, who.userId), others = (await this.work.approvers(who.ws)).filter((id) => id !== who.userId);
    const deciders = first.length ? first : others;

    const { saved, type } = await this.db.transaction(async (m) => {
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`staff:${who.userId}`]); // one request at a time per person
      const type = await m.findOneBy(LeaveType, { tenantId: who.ws, id: dto.typeId, active: true });
      if (!type) throw StaffErrors.typeNotFound();
      const [clash] = await m.query(`SELECT number FROM staff_leave WHERE tenant_id = $1 AND user_id = $2 AND status IN ('waiting', 'approved') AND starts_on <= $4 AND ends_on >= $3 LIMIT 1`, [who.ws, who.userId, dto.startsOn, dto.endsOn]);
      if (clash) throw StaffErrors.overlaps(clash.number);
      for (const year of yearsOf(dto.startsOn, dto.endsOn)) {
        const left = (await this.balances(who.ws, who.userId, year, m)).find((b) => b.typeId === type.id)?.left ?? null, asked = daysInYear(dto.startsOn, dto.endsOn, year, week);
        if (left !== null && asked > left) throw StaffErrors.notEnough(type.name, left, asked, year);
      }
      await this.away.checkRelief(who.ws, who.userId, dto.reliefId, dto.startsOn, dto.endsOn, m);
      const saved = await m.save(m.create(LeaveRequest, {
        tenantId: who.ws, number: await this.sequences.next(who.ws, 'LV', m), userId: who.userId, typeId: type.id, startsOn: dto.startsOn, endsOn: dto.endsOn, days,
        reason: dto.reason ?? null, reliefId: dto.reliefId ?? null, passWork: dto.passWork ?? true, status: 'waiting' as const,
      }));
      await this.audit.record({ tenantId: auditOf(who.ws), actorUserId: who.userId, action: 'staff.leave_asked', entityType: 'leave', entityId: saved.id, details: { number: saved.number, type: type.name, startsOn: saved.startsOn, endsOn: saved.endsOn, days } }, m);
      if (!deciders.length) await this.settle(m, who, saved, true, 'Nobody is above them, so it counts at once.');
      return { saved, type };
    });
    if (deciders.length) {
      const names = await this.work.names(who.ws, [who.userId, saved.reliefId]);
      await this.notices.tell(who.ws, deciders, { title: `${names.get(who.userId)} asks for leave`, detail: `${type.name}, ${this.when(saved)}: ${count(days)}.${saved.reliefId ? ` ${names.get(saved.reliefId)} takes over.` : ''}`, href: leaveHref(who.ws, saved.id), email: true });
    } else await this.afterApproval(who, saved, type.name, false);
    return this.get(who, saved.id);
  }
  private when = (r: Pick<LeaveRequest, 'startsOn' | 'endsOn'>) => (r.startsOn === r.endsOn ? plainDay(r.startsOn) : `${plainDay(r.startsOn)} to ${plainDay(r.endsOn)}`);

  /** Only a waiting request changes, so two people deciding at once can't both win. */
  private async settle(m: EntityManager, who: Who, r: LeaveRequest, approve: boolean, note: string | null) {
    const status = approve ? 'approved' : 'declined';
    const done = await m.update(LeaveRequest, { id: r.id, tenantId: who.ws, status: 'waiting' }, { status, decidedBy: who.userId, decidedAt: new Date(), decisionNote: note });
    if (!done.affected) throw StaffErrors.decided();
    if (approve) await m.insert(StaffAbsence, { tenantId: who.ws, userId: r.userId, startsOn: r.startsOn, endsOn: r.endsOn, reliefId: r.reliefId, passWork: r.passWork, leaveId: r.id });
    await this.audit.record({ tenantId: auditOf(who.ws), actorUserId: who.userId, action: `staff.leave_${status}`, entityType: 'leave', entityId: r.id, details: { number: r.number, note } }, m);
  }
  private async afterApproval(who: Who, r: LeaveRequest, type: string, tellThem: boolean) {
    const names = await this.work.names(who.ws, [r.userId, r.reliefId, who.userId]), me = names.get(r.userId);
    if (tellThem) await this.notices.tell(who.ws, [r.userId], { title: 'Your leave is approved', detail: `${type}, ${this.when(r)}.${r.reliefId ? ` ${names.get(r.reliefId)} takes over.` : ''}`, href: leaveHref(who.ws, r.id), email: true });
    await this.notices.tell(who.ws, [r.reliefId], { title: `You take over for ${me}`, detail: `${this.when(r)}.${r.passWork ? ' Their open tasks come to you then.' : ''}`, href: mySpace(who.ws), email: true });
    await this.away.tick(who.ws);
  }

  async decide(who: Who, id: string, approve: boolean, note: string | null) {
    const r = await this.find(who.ws, id), l = await this.work.lines(who.ws, await this.work.today(who.ws));
    if (r.userId === who.userId) throw StaffErrors.ownRequest();
    if (!this.work.mayDecide(who, l, r.userId)) throw this.maySee(who, l, r) ? StaffErrors.notDecider() : StaffErrors.leaveNotFound();
    if (!approve && !note) throw StaffErrors.sayWhy();
    await this.db.transaction((m) => this.settle(m, who, r, approve, note));
    const type = await this.db.getRepository(LeaveType).findOneByOrFail({ id: r.typeId, tenantId: who.ws });
    if (approve) await this.afterApproval(who, r, type.name, true);
    else await this.notices.tell(who.ws, [r.userId], { title: 'Your leave was not approved', detail: `${type.name}, ${this.when(r)}. ${note}`, href: leaveHref(who.ws, r.id), email: true });
    return this.get(who, id);
  }

  /** Before it starts: called off. While it runs: they are back today. */
  async cancel(who: Who, id: string) {
    const r = await this.find(who.ws, id);
    if (r.userId !== who.userId) throw StaffErrors.notYours();
    const today = await this.work.today(who.ws), week = await this.work.rules(who.ws);
    if (r.status !== 'waiting' && r.status !== 'approved') throw StaffErrors.decided();
    if (r.status === 'approved' && r.endsOn < today) throw StaffErrors.over();
    const early = r.status === 'approved' && r.startsOn < today;
    const back = await this.db.transaction(async (m) => {
      const last = addDays(today, -1);
      const done = await m.update(LeaveRequest, { id, tenantId: who.ws, status: r.status, endsOn: r.endsOn }, early ? { endsOn: last, firstEndsOn: r.firstEndsOn ?? r.endsOn, days: workingDays(r.startsOn, last, week) } : { status: 'cancelled' });
      if (!done.affected) throw StaffErrors.decided();
      const absence = await m.findOneBy(StaffAbsence, { tenantId: who.ws, leaveId: id });
      const n = absence ? await this.away.close(who.ws, absence.id, m) : 0;
      await this.audit.record({ tenantId: auditOf(who.ws), actorUserId: who.userId, action: early ? 'staff.leave_ended_early' : 'staff.leave_cancelled', entityType: 'leave', entityId: id, details: { number: r.number } }, m);
      return n;
    });
    const l = await this.work.lines(who.ws, today), names = await this.work.names(who.ws, [who.userId]);
    const tell = [...this.work.firstDeciders(l, who.userId), ...(r.status === 'approved' ? [r.decidedBy, r.reliefId] : [])].filter((x) => x !== who.userId);
    await this.notices.tell(who.ws, tell, { title: early ? `${names.get(who.userId)} is back early` : `${names.get(who.userId)} called off their leave`, detail: `${this.when(r)}.`, href: leaveHref(who.ws, id), email: true });
    return { ...(await this.get(who, id)), tasksBack: back };
  }

  /** The "I'm back" button: ends whatever keeps them out today. */
  async back(who: Who) {
    this.work.self(who);
    const today = await this.work.today(who.ws);
    const open: { id: string; leaveId: string | null }[] = await this.db.query(`SELECT id, leave_id AS "leaveId" FROM staff_absences WHERE tenant_id = $1 AND user_id = $2 AND closed_at IS NULL AND starts_on <= $3`, [who.ws, who.userId, today]);
    if (!open.length) throw StaffErrors.notOut();
    let tasksBack = 0;
    for (const a of open) {
      if (a.leaveId) tasksBack += (await this.cancel(who, a.leaveId)).tasksBack;
      else tasksBack += await this.away.close(who.ws, a.id);
    }
    await this.log(who, 'staff.back', who.userId, { tasksBack });
    return { ...(await this.away.now(who)), tasksBack };
  }

  private async find(ws: string, id: string) {
    const r = await this.db.getRepository(LeaveRequest).findOneBy({ tenantId: ws, id });
    if (!r) throw StaffErrors.leaveNotFound();
    return r;
  }
  private maySee(who: Who, l: Lines, r: Pick<LeaveRequest, 'userId' | 'reliefId'>) {
    return r.userId === who.userId || r.reliefId === who.userId || who.can('leave.view') || this.work.mayDecide(who, l, r.userId);
  }

  async get(who: Who, id: string) {
    const r = await this.find(who.ws, id), today = await this.work.today(who.ws), l = await this.work.lines(who.ws, today);
    if (!this.maySee(who, l, r)) throw StaffErrors.leaveNotFound();
    const decides = this.work.mayDecide(who, l, r.userId), mine = r.userId === who.userId, sees = mine || decides, week = await this.work.rules(who.ws);
    const asked = r.status === 'waiting' ? this.work.firstDeciders(l, r.userId) : [];
    const [names, type, balances, others] = await Promise.all([
      this.work.names(who.ws, [r.userId, r.reliefId, r.decidedBy, ...asked]),
      this.db.getRepository(LeaveType).findOneBy({ id: r.typeId, tenantId: who.ws }),
      sees || who.can('leave.view') ? this.balances(who.ws, r.userId, r.startsOn.slice(0, 4)) : [],
      sees ? this.othersAway(who.ws, r.userId, r.startsOn, r.endsOn) : [],
    ]);
    const person = (x: string | null) => (x ? { id: x, name: names.get(x) ?? 'Somebody who left' } : null);
    return {
      id: r.id, number: r.number, person: person(r.userId), type: type?.name ?? '', paid: type?.paid ?? true, startsOn: r.startsOn, endsOn: r.endsOn, firstEndsOn: r.firstEndsOn, days: r.days, backOn: backOn(r.endsOn, week),
      relief: person(r.reliefId), passWork: r.passWork, status: r.status, now: r.status === 'approved' ? (today < r.startsOn ? 'coming' : today > r.endsOn ? 'over' : 'away') : null,
      reason: sees ? r.reason : null, reasonHidden: !sees && !!r.reason, decidedBy: person(r.decidedBy), decidedAt: r.decidedAt, decisionNote: sees ? r.decisionNote : null, askedAt: r.createdAt,
      waitingFor: asked.map((x) => names.get(x)).filter(Boolean), balance: balances.find((b) => b.typeId === r.typeId) ?? null, others,
      mine, canDecide: decides && r.status === 'waiting', canCancel: mine && (r.status === 'waiting' || (r.status === 'approved' && r.endsOn >= today)),
    };
  }

  // ==================================================================== lists

  private readonly rowSql = (ws: string) => `
    FROM staff_leave r JOIN ${this.work.people(ws)} p ON p.id = r.user_id JOIN staff_leave_types t ON t.id = r.type_id
    LEFT JOIN staff_profiles x ON x.tenant_id = r.tenant_id AND x.user_id = r.user_id LEFT JOIN staff_departments d ON d.id = x.department_id
    LEFT JOIN ${this.work.people(ws)} f ON f.id = r.relief_id LEFT JOIN ${this.work.people(ws)} b ON b.id = r.decided_by
    WHERE r.tenant_id = $1`;
  private readonly rowFields = `r.id, r.number, r.user_id AS "userId", p.name, x.job_title AS "jobTitle", d.name AS department, t.name AS type, r.starts_on::text AS "startsOn", r.ends_on::text AS "endsOn", r.days, r.status,
    f.name AS relief, b.name AS "decidedByName", r.decided_at AS "decidedAt", r.created_at AS "askedAt"`;

  async list(who: Who, q: ListLeaveQuery) {
    const today = await this.work.today(who.ws), params: unknown[] = [who.ws], where: string[] = [];
    const p = (v: unknown) => `$${params.push(v)}`;
    if (q.q) { const x = p(like(q.q)); where.push(`(p.name ILIKE ${x} OR r.number ILIKE ${x} OR t.name ILIKE ${x})`); }
    if (q.show === 'away') { const d = p(today); where.push(`r.status = 'approved' AND r.starts_on <= ${d} AND r.ends_on >= ${d}`); }
    else if (q.show === 'coming') where.push(`r.status = 'approved' AND r.starts_on > ${p(today)}`);
    else if (q.show) where.push(`r.status = ${p(q.show)}`);
    if (q.typeId) where.push(`r.type_id = ${p(q.typeId)}`);
    if (q.departmentId) where.push(`x.department_id = ${p(q.departmentId)}`);
    if (q.branchId) where.push(`x.branch_id = ${p(q.branchId)}`);
    if (q.userId) where.push(`r.user_id = ${p(q.userId)}`);
    if (q.from) where.push(`r.ends_on >= ${p(q.from)}`);
    if (q.to) where.push(`r.starts_on <= ${p(q.to)}`);
    const sql = `${this.rowSql(who.ws)}${where.map((w) => ` AND ${w}`).join('')}`;
    const order = { newest: 'r.created_at DESC', starts: 'r.starts_on DESC, r.number', longest: 'r.days DESC, r.number' }[q.sort];
    const [data, [{ n }]] = await Promise.all([
      this.db.query(`SELECT ${this.rowFields} ${sql} ORDER BY ${order}, r.id LIMIT ${Number(q.limit)} OFFSET ${(q.page - 1) * q.limit}`, params),
      this.db.query(`SELECT count(*)::int AS n ${sql}`, params),
    ]);
    return { data, total: n as number, page: q.page, limit: q.limit };
  }

  async summary(who: Who, branchId?: string) {
    const today = await this.work.today(who.ws);
    const [row] = await this.db.query(
      `SELECT count(*) FILTER (WHERE r.status = 'waiting')::int AS waiting, count(*) FILTER (WHERE r.status = 'approved' AND r.starts_on <= $2 AND r.ends_on >= $2)::int AS away,
              count(*) FILTER (WHERE r.status = 'approved' AND r.starts_on > $2)::int AS coming, count(*) FILTER (WHERE r.status = 'approved' AND r.starts_on > $2 AND r.starts_on <= $2::date + 7)::int AS week,
              count(*) FILTER (WHERE r.status = 'approved')::int AS approved, count(*) FILTER (WHERE r.status = 'declined')::int AS declined, count(*) FILTER (WHERE r.status = 'cancelled')::int AS cancelled, count(*)::int AS total,
              coalesce(sum(r.days) FILTER (WHERE r.status = 'approved' AND r.starts_on >= date_trunc('year', $2::date)), 0)::int AS days
       ${this.rowSql(who.ws)} AND ($3::uuid IS NULL OR x.branch_id = $3)`, [who.ws, today, branchId ?? null]);
    return row;
  }

  /** Who is away when. Without "View everyone's leave": yourself and the people under you. Kind of leave only for those who may know. */
  async calendar(who: Who, q: CalendarQuery) {
    this.checkDates(q.from, q.to);
    const all = who.can('leave.view');
    if (!all) this.work.self(who);
    const mine = all ? null : [who.userId, ...this.work.under(await this.work.lines(who.ws, await this.work.today(who.ws)), who.userId)];
    const [rows, week] = await Promise.all([
      this.db.query(
        `SELECT ${this.rowFields} ${this.rowSql(who.ws)} AND r.status IN ('waiting', 'approved') AND r.starts_on <= $3 AND r.ends_on >= $2 AND ($4::uuid[] IS NULL OR r.user_id = ANY($4)) AND ($5::uuid IS NULL OR x.department_id = $5) AND ($6::uuid IS NULL OR x.branch_id = $6)
         ORDER BY p.name, r.starts_on LIMIT 1000`, [who.ws, q.from, q.to, mine, q.departmentId ?? null, q.branchId ?? null]),
      this.work.rules(who.ws) as Promise<Week>,
    ]);
    return { leave: rows, workDays: week.workDays, holidays: week.holidays.filter((h) => h.date >= q.from && h.date <= q.to) };
  }

  /** Requests this person can decide now, oldest first. */
  async toDecide(who: Who, l: Lines) {
    const rows: { id: string; userId: string }[] = await this.db.query(`SELECT ${this.rowFields} ${this.rowSql(who.ws)} AND r.status = 'waiting' AND r.user_id <> $2 ORDER BY r.starts_on, r.created_at LIMIT 500`, [who.ws, who.userId]);
    return rows.filter((r) => this.work.mayDecide(who, l, r.userId));
  }
  history(ws: string, userId: string, limit = 50) {
    return this.db.query(`SELECT ${this.rowFields} ${this.rowSql(ws)} AND r.user_id = $2 ORDER BY r.starts_on DESC LIMIT ${Number(limit)}`, [ws, userId]);
  }

  private log(who: Who, action: string, entityId: string | undefined, details: Record<string, unknown>) {
    return this.audit.record({ tenantId: auditOf(who.ws), actorUserId: who.userId, action, entityType: 'staff', entityId, details });
  }
}
