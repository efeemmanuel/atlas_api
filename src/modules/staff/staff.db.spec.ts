/** Staff management against a real Postgres database (atlas_test_staff). */
import { DataSource, IsNull } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { PLATFORM_CAN_KEY } from '../../common/decorators/platform.decorator';
import { Role } from '../access/entities/role.entity';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { PERMISSION_KEYS } from '../access/permissions.catalog';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { addDays, todayIn } from '../billing/days';
import { Branch } from '../branches/entities/branch.entity';
import { ATLAS, Notice } from '../notices/notice.entity';
import { NoticesService } from '../notices/notices.service';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { PlatformRole } from '../platform/entities/platform-role.entity';
import { PLATFORM_KEYS } from '../platform/platform-permissions';
import { Task } from '../tasks/task.entity';
import { AwayService } from './away.service';
import { workingDays } from './leave-days';
import { LeaveService } from './leave.service';
import { StaffRoutes } from './staff.controller';
import { LeaveType, STAFF_ENTITIES, StaffAbsence, StaffProfile } from './staff.entity';
import { StaffService } from './staff.service';
import { Who, WorkplaceService } from './workplace.service';

jest.setTimeout(60_000);
const code = (c: string) => ({ response: { code: c } });
const today = todayIn('Africa/Lagos'), nextYear = String(Number(today.slice(0, 4)) + 1);
/** The first Monday at least n days from now, so counts don't depend on the day the test runs. */
const monday = (n: number) => { let d = addDays(today, n); while (new Date(`${d}T00:00:00Z`).getUTCDay() !== 1) d = addDays(d, 1); return d; };

describe('Staff management (real database)', () => {
  let db: DataSource, work: WorkplaceService, staff: StaffService, leave: LeaveService, away: AwayService;
  let T: string, OTHER: string, n = 0, moduleOn = true, rights: Record<string, string[]>;
  let amaka: string, kemi: string, musa: string, bisi: string, tunde: string, stranger: string;
  const repo = (e: any) => db.getRepository<any>(e);
  const mail: { to: string; subject: string }[] = [];
  const who = (userId: string, ws = T, guest = false): Who => ({ ws, userId, guest, can: (k) => !!rights[userId]?.includes(k) });
  const person = async (tenantId: string, fullName: string) => (await repo(User).save({ tenantId, fullName, email: `${fullName.split(' ')[0].toLowerCase()}${++n}@example.com`, passwordHash: 'x', status: 'active' })).id as string;
  const task = async (assigneeId: string, title: string, more = {}) => (await repo(Task).save({ tenantId: T, number: `TSK-${++n}`, title, assigneeId, ...more })).id as string;
  const holder = async (id: string) => (await repo(Task).findOneBy({ id })).assigneeId;
  const notices = async (userId: string) => (await repo(Notice).find({ where: { userId }, order: { createdAt: 'DESC' } })).map((x: Notice) => x.title);
  const type = async (name = 'Annual leave', ws = T) => (await leave.setup(ws)).types.find((t) => t.name === name)!.id;
  const ask = async (user: string, startsOn: string, endsOn: string, more = {}) => leave.ask(who(user), { typeId: await type(), startsOn, endsOn, ...more });

  beforeAll(async () => {
    db = await openTestDb('atlas_test_staff', [Tenant, User, Role, RoleAssignment, PlatformAdmin, PlatformRole, Branch, Task, Notice, TenantSequence, ...STAFF_ENTITIES]);
    [T, OTHER] = await Promise.all(['Eze Foods', 'Okoro Riders'].map(async (name) => (await repo(Tenant).save({ name, slug: name.toLowerCase().replace(' ', '-'), country: 'NG' })).id));
    const settings: any = { getOrganisation: async () => ({ timezone: 'Africa/Lagos' }), isModuleEnabled: async () => moduleOn };
    const messaging: any = { emailLater: async (_t: string, to: string, subject: string) => { mail.push({ to, subject }); return { sent: true }; } };
    const audit: any = { record: async () => undefined };
    work = new WorkplaceService(db, {} as any, settings);
    const told = new NoticesService(db, messaging, { get: () => undefined } as any);
    away = new AwayService(db, work, told, settings, audit);
    leave = new LeaveService(db, work, away, told, new SequencesService(db), audit);
    staff = new StaffService(db, work, leave, away, told, audit);
  });
  afterAll(() => db?.destroy());

  beforeEach(async () => {
    for (const t of ['staff_leave', 'staff_absences', 'staff_profiles', 'staff_teams', 'staff_departments', 'staff_leave_types', 'staff_settings', 'tasks', 'notices', 'role_assignments', 'roles', 'users']) await db.query(`DELETE FROM ${t}`);
    moduleOn = true; mail.length = 0;
    amaka = await person(T, 'Amaka Eze'); kemi = await person(T, 'Kemi Ade'); musa = await person(T, 'Musa Bello'); bisi = await person(T, 'Bisi Cole'); tunde = await person(T, 'Tunde Ojo'); stranger = await person(OTHER, 'Bola Okoro');
    const role = await repo(Role).save({ tenantId: T, name: 'Administrator', isSystem: true });
    await repo(RoleAssignment).save({ tenantId: T, userId: amaka, roleId: role.id });
    rights = { [amaka]: PERMISSION_KEYS };
    // Amaka > Kemi > Musa and Bisi. Tunde has no line manager.
    await staff.place(who(amaka), kemi, { managerId: amaka, jobTitle: 'Operations manager' });
    await staff.place(who(amaka), musa, { managerId: kemi });
    await staff.place(who(amaka), bisi, { managerId: kemi });
    await db.query('DELETE FROM notices'); mail.length = 0;
  });

  describe('the directory', () => {
    it('places people, and finds them by department, team, line manager and what is missing', async () => {
      const [ops] = (await staff.saveDepartment(who(amaka), null, { name: 'Operations', headId: kemi })).departments;
      const { teams: [night] } = await staff.saveTeam(who(amaka), null, { name: 'Night shift', departmentId: ops.id, leadId: musa, memberIds: [musa, bisi] });
      const p = await staff.place(who(amaka), musa, { departmentId: ops.id, jobTitle: 'Driver', startedOn: '2025-02-03' });
      expect(p).toMatchObject({ name: 'Musa Bello', department: 'Operations', manager: 'Kemi Ade', teams: [{ name: 'Night shift' }], startedOn: '2025-02-03' });
      const q = (more: object) => staff.list(who(amaka), { sort: 'name', page: 1, limit: 20, ...more } as any).then((r) => r.data.map((x) => x.name));
      expect(await q({})).toHaveLength(5);
      expect(await q({ departmentId: ops.id })).toEqual(['Musa Bello']);
      expect(await q({ teamId: night.id })).toEqual(['Bisi Cole', 'Musa Bello']);
      expect(await q({ managerId: kemi })).toEqual(['Bisi Cole', 'Musa Bello']);
      expect(await q({ show: 'no_manager' })).toEqual(['Amaka Eze', 'Tunde Ojo']);
      expect(await q({ q: 'driver' })).toEqual(['Musa Bello']);
      expect(await q({ q: '%' })).toEqual([]);
      expect(await staff.summary(who(amaka))).toMatchObject({ people: 5, away: 0, noDepartment: 4, noManager: 2, departments: 1, teams: 1 });
      expect((await staff.departments(T)).departments[0]).toMatchObject({ head: 'Kemi Ade', people: 1 });
    });

    it('never lets line managers go round in a circle, and keeps to the business', async () => {
      await expect(staff.place(who(amaka), amaka, { managerId: musa })).rejects.toMatchObject(code('MANAGER_LOOP'));
      await expect(staff.place(who(amaka), kemi, { managerId: kemi })).rejects.toMatchObject(code('OWN_MANAGER'));
      await expect(staff.place(who(amaka), tunde, { managerId: stranger })).rejects.toMatchObject(code('PERSON_NOT_ACTIVE'));
      await expect(staff.place(who(amaka), stranger, { jobTitle: 'x' })).rejects.toMatchObject(code('PERSON_NOT_FOUND'));
      const theirs = (await staff.saveDepartment({ ...who(amaka), ws: OTHER }, null, { name: 'Riders' })).departments[0];
      await expect(staff.place(who(amaka), tunde, { departmentId: theirs.id })).rejects.toMatchObject(code('DEPARTMENT_NOT_FOUND'));
      expect((await staff.departments(T)).departments).toEqual([]);
    });
    it('two changes at once cannot close a circle either', async () => {
      const both = await Promise.allSettled([staff.place(who(amaka), tunde, { managerId: amaka }), staff.place(who(amaka), amaka, { managerId: tunde })]);
      expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    });

    it('a department with people in it stays; teams can go', async () => {
      const [ops] = (await staff.saveDepartment(who(amaka), null, { name: 'Operations' })).departments;
      await expect(staff.saveDepartment(who(amaka), null, { name: 'operations' })).rejects.toMatchObject(code('NAME_TAKEN'));
      await staff.place(who(amaka), musa, { departmentId: ops.id });
      await expect(staff.removeDepartment(who(amaka), ops.id)).rejects.toMatchObject(code('DEPARTMENT_IN_USE'));
      await staff.place(who(amaka), musa, { departmentId: null });
      expect((await staff.removeDepartment(who(amaka), ops.id)).departments).toEqual([]);
      const { teams: [t] } = await staff.saveTeam(who(amaka), null, { name: 'Riders', memberIds: [musa, tunde] });
      expect((await staff.saveTeam(who(amaka), t.id, { name: 'Riders', memberIds: [tunde] })).teams[0].members.map((m: any) => m.name)).toEqual(['Tunde Ojo']);
      await staff.removeTeam(who(amaka), t.id);
      expect((await repo(StaffProfile).findOneBy({ userId: tunde })).teamIds).toEqual([]);
    });

    it('line managers see their own people and nobody else', async () => {
      expect((await staff.get(who(kemi), musa)).balances).not.toBeNull();
      expect((await staff.get(who(musa), musa)).isMe).toBe(true);
      await expect(staff.get(who(musa), bisi)).rejects.toMatchObject(code('PERSON_NOT_FOUND'));
      await expect(staff.get(who(kemi), amaka)).rejects.toMatchObject(code('PERSON_NOT_FOUND'));
      rights[tunde] = ['staff.view'];
      expect(await staff.get(who(tunde), musa)).toMatchObject({ name: 'Musa Bello', balances: null, leave: null });
      const mine = await staff.mine(who(kemi));
      expect(mine.reports.map((r: any) => r.name)).toEqual(['Bisi Cole', 'Musa Bello']);
      await expect(staff.mine(who(amaka, T, true))).rejects.toMatchObject(code('NOT_STAFF'));
    });
  });

  describe('leave', () => {
    const start = monday(10), end = addDays(start, 4);

    it('goes to the line manager by bell and email, who decides; days are held and then used', async () => {
      const r = await ask(musa, start, end, { reliefId: bisi, reason: 'My brother is getting married' });
      expect(r).toMatchObject({ days: 5, status: 'waiting', waitingFor: ['Kemi Ade'], canDecide: false, canCancel: true, balance: { waiting: 5, left: 15 } });
      expect(await notices(kemi)).toEqual(['Musa Bello asks for leave']);
      expect(mail.map((m) => m.subject)).toEqual(['Musa Bello asks for leave']);
      expect(await notices(amaka)).toEqual([]);
      expect((await staff.mine(who(kemi))).toDecide).toHaveLength(1);

      await expect(leave.decide(who(musa), r.id, true, null)).rejects.toMatchObject(code('OWN_REQUEST'));
      await expect(leave.decide(who(tunde), r.id, true, null)).rejects.toMatchObject(code('LEAVE_NOT_FOUND'));
      await expect(leave.decide(who(bisi), r.id, true, null)).rejects.toMatchObject(code('NOT_DECIDER'));
      await expect(leave.decide(who(kemi), r.id, false, null)).rejects.toMatchObject(code('SAY_WHY'));
      expect(await leave.decide(who(kemi), r.id, true, null)).toMatchObject({ status: 'approved', now: 'coming', decidedBy: { name: 'Kemi Ade' }, balance: { used: 5, waiting: 0, left: 15 } });
      await expect(leave.decide(who(amaka), r.id, false, 'No')).rejects.toMatchObject(code('LEAVE_DECIDED'));
      expect(await notices(musa)).toEqual(['Your leave is approved']);
      expect(await notices(bisi)).toEqual(['You take over for Musa Bello']);
    });

    it('two people deciding at once: only one wins, and there is one absence', async () => {
      const r = await ask(musa, start, end);
      const both = await Promise.allSettled([leave.decide(who(kemi), r.id, true, null), leave.decide(who(amaka), r.id, false, 'Too busy')]);
      expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(await repo(StaffAbsence).count()).toBeLessThanOrEqual(1);
    });

    it('reasons stay with those who decide', async () => {
      const r = await ask(musa, start, end, { reason: 'Operation at the hospital' });
      expect((await leave.get(who(kemi), r.id)).reason).toBe('Operation at the hospital');
      rights[tunde] = ['leave.view'];
      expect(await leave.get(who(tunde), r.id)).toMatchObject({ reason: null, reasonHidden: true, canDecide: false });
      expect(JSON.stringify(await leave.list(who(tunde), { sort: 'newest', page: 1, limit: 20 } as any))).not.toContain('hospital');
      await expect(leave.get(who(stranger, OTHER), r.id)).rejects.toMatchObject(code('LEAVE_NOT_FOUND'));
    });

    it('refuses what does not fit', async () => {
      await expect(ask(musa, end, start)).rejects.toMatchObject(code('DATES_BACKWARDS'));
      await expect(ask(musa, addDays(start, 5), addDays(start, 6))).rejects.toMatchObject(code('NO_WORKING_DAYS'));
      await expect(ask(musa, addDays(today, -40), today)).rejects.toMatchObject(code('LEAVE_TOO_FAR_BACK'));
      await expect(ask(musa, start, end, { reliefId: musa })).rejects.toMatchObject(code('RELIEF_SELF'));
      await expect(ask(musa, start, end, { reliefId: stranger })).rejects.toMatchObject(code('PERSON_NOT_ACTIVE'));
      await ask(musa, start, end);
      await expect(ask(musa, end, addDays(end, 3))).rejects.toMatchObject(code('LEAVE_OVERLAPS'));
      await expect(ask(bisi, `${nextYear}-03-01`, `${nextYear}-03-31`)).rejects.toMatchObject(code('LEAVE_NOT_ENOUGH'));
      await expect(leave.ask(who(musa), { typeId: await type('Annual leave', OTHER), startsOn: start, endsOn: end })).rejects.toMatchObject(code('LEAVE_TYPE_NOT_FOUND'));
      await expect(leave.ask(who(amaka, T, true), { typeId: await type(), startsOn: start, endsOn: end })).rejects.toMatchObject(code('NOT_STAFF'));
    });
    it('the same request sent twice at once is kept once', async () => {
      const both = await Promise.allSettled([ask(musa, start, end), ask(musa, start, end)]);
      expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    });
    it('a person can have more days than the rest', async () => {
      const id = await type();
      await staff.allowances(who(amaka), bisi, { [id]: 25 });
      const days = workingDays(`${nextYear}-03-01`, `${nextYear}-03-31`, await work.rules(T)); // 21 to 23, so more than the usual 20
      expect((await ask(bisi, `${nextYear}-03-01`, `${nextYear}-03-31`)).balance).toMatchObject({ allowance: 25, own: true, left: 25 - days });
      expect((await leave.balances(T, musa, nextYear)).find((b) => b.typeId === id)).toMatchObject({ allowance: 20, own: false });
    });

    it('while the line manager is out, whoever covers for them decides too', async () => {
      await away.setOut(who(kemi), { startsOn: today, reliefId: tunde });
      const r = await ask(musa, start, end);
      expect(r.waitingFor.sort()).toEqual(['Kemi Ade', 'Tunde Ojo']);
      expect(await leave.decide(who(tunde), r.id, true, null)).toMatchObject({ status: 'approved' });
    });
    it('the one who covers cannot decide about their own', async () => {
      await away.setOut(who(kemi), { startsOn: today, reliefId: musa });
      const r = await ask(musa, start, end);
      expect(r.waitingFor).toEqual(['Kemi Ade']);
      await expect(leave.decide(who(musa), r.id, true, null)).rejects.toMatchObject(code('OWN_REQUEST'));
    });

    it('without a line manager it goes to whoever may approve; with nobody above it counts at once', async () => {
      await ask(tunde, start, end);
      expect(await notices(amaka)).toEqual(['Tunde Ojo asks for leave']);
      expect(await ask(amaka, start, end)).toMatchObject({ status: 'approved', decisionNote: 'Nobody is above them, so it counts at once.' });
    });

    it('can be called off before, and ended early while away', async () => {
      const r = await ask(musa, start, end, { reliefId: bisi });
      await leave.decide(who(kemi), r.id, true, null);
      await expect(leave.cancel(who(kemi), r.id)).rejects.toMatchObject(code('NOT_YOURS'));
      expect(await leave.cancel(who(musa), r.id)).toMatchObject({ status: 'cancelled', balance: { used: 0, left: 20 } });
      expect(await repo(StaffAbsence).countBy({ closedAt: IsNull() })).toBe(0);

      const a = await ask(musa, addDays(today, -10), addDays(today, 10));
      await leave.decide(who(kemi), a.id, true, null);
      expect((await away.now(who(musa))).out).toMatchObject({ onLeave: true });
      expect((await leave.back(who(musa))).out).toBeNull();
      expect(await leave.get(who(musa), a.id)).toMatchObject({ status: 'approved', endsOn: addDays(today, -1), firstEndsOn: addDays(today, 10), now: 'over' });
    });

    it('the calendar shows everyone only to those who may see it', async () => {
      await ask(musa, start, end); await ask(tunde, start, end);
      const names = async (u: string) => (await leave.calendar(who(u), { from: start, to: end })).leave.map((x: any) => x.name);
      expect(await names(amaka)).toEqual(['Musa Bello', 'Tunde Ojo']);
      expect(await names(kemi)).toEqual(['Musa Bello']);
      expect(await names(bisi)).toEqual([]);
    });
  });

  describe('out of office', () => {
    it('passes open tasks to the relief, new ones too, and brings unfinished ones back', async () => {
      const [a, b, done] = [await task(musa, 'Call the customer'), await task(musa, 'Check the papers'), await task(musa, 'Old', { status: 'done' })];
      const now = await away.setOut(who(musa), { startsOn: today, reliefId: bisi, note: 'Keys are with Tunde' });
      expect(now.out).toMatchObject({ relief: { name: 'Bisi Cole' }, onLeave: false });
      expect([await holder(a), await holder(b), await holder(done)]).toEqual([bisi, bisi, musa]);
      expect(await notices(kemi)).toEqual(['Musa Bello is out of office']);
      expect((await away.now(who(bisi))).covering).toMatchObject([{ name: 'Musa Bello' }]);
      const late = await task(musa, 'Came in later');
      await away.tick();
      expect(await holder(late)).toBe(bisi);
      expect((await staff.mine(who(bisi))).tasks.map((t: any) => t.passedFrom)).toEqual(['Musa Bello', 'Musa Bello', 'Musa Bello']);
      await repo(Task).update({ id: b }, { status: 'done' });
      expect(await leave.back(who(musa))).toMatchObject({ out: null, tasksBack: 2 });
      expect([await holder(a), await holder(b), await holder(late)]).toEqual([musa, bisi, musa]);
      await expect(leave.back(who(musa))).rejects.toMatchObject(code('NOT_OUT'));
    });

    it('when the relief is out too, the next one takes over, and the first owner still gets it back', async () => {
      const t = await task(musa, 'Call the customer');
      await away.setOut(who(musa), { startsOn: today, reliefId: bisi });
      await expect(away.setOut(who(bisi), { startsOn: today, reliefId: musa })).rejects.toMatchObject(code('RELIEF_AWAY'));
      await away.setOut(who(bisi), { startsOn: today, reliefId: tunde });
      expect(await holder(t)).toBe(tunde);
      await leave.back(who(bisi));
      await leave.back(who(musa));
      expect(await holder(t)).toBe(musa);
    });

    it('ends by itself after the last day', async () => {
      const t = await task(musa, 'Call the customer');
      await away.setOut(who(musa), { startsOn: today, endsOn: today, reliefId: bisi });
      await repo(StaffAbsence).update({ userId: musa }, { startsOn: addDays(today, -3), endsOn: addDays(today, -1) });
      await away.tick();
      expect(await holder(t)).toBe(musa);
      expect((await notices(musa))[0]).toBe('Welcome back');
    });

    it('with the feature disconnected nothing new is passed on, but work still comes back and the data stays', async () => {
      const t = await task(musa, 'Call the customer');
      await away.setOut(who(musa), { startsOn: today, endsOn: today, reliefId: bisi });
      moduleOn = false;
      const late = await task(musa, 'Came in later');
      await away.tick();
      expect(await holder(late)).toBe(musa);
      await repo(StaffAbsence).update({ userId: musa }, { startsOn: addDays(today, -3), endsOn: addDays(today, -1) });
      await away.tick();
      expect(await holder(t)).toBe(musa);
      expect(await repo(StaffProfile).countBy({ tenantId: T })).toBeGreaterThan(0);
    });

    it('can be planned ahead and called off, once at a time', async () => {
      await away.setOut(who(musa), { startsOn: addDays(today, 5), endsOn: addDays(today, 6) });
      expect((await away.now(who(musa))).out).toBeNull();
      await expect(away.setOut(who(musa), { startsOn: today })).rejects.toMatchObject(code('ALREADY_OUT'));
      const [planned] = (await staff.mine(who(musa))).coming;
      await expect(staff.dropOut(who(bisi), planned.id)).rejects.toMatchObject(code('NOT_OUT'));
      await staff.dropOut(who(musa), planned.id);
      expect((await staff.mine(who(musa))).coming).toEqual([]);
      await expect(away.setOut(who(musa), { startsOn: addDays(today, -1) })).rejects.toMatchObject(code('IN_THE_PAST'));
    });
  });

  describe('the Atlas team', () => {
    it('has its own departments and leave, apart from every business', async () => {
      const role = await repo(PlatformRole).save({ name: 'Super admin', isSystem: true });
      const admin = async (fullName: string, roleIds: string[] = []) => (await repo(PlatformAdmin).save({ fullName, email: `${fullName.split(' ')[0].toLowerCase()}@atlas.example.com`, passwordHash: 'x', roleIds })).id;
      const ada = await admin('Ada Okafor', [role.id]), ibrahim = await admin('Ibrahim Sani');
      rights[ada] = PLATFORM_KEYS;
      await staff.saveDepartment(who(ada, ATLAS), null, { name: 'Support' });
      expect((await staff.departments(T)).departments).toEqual([]);
      expect((await staff.list(who(ada, ATLAS), { sort: 'name', page: 1, limit: 20 } as any)).data.map((p) => p.name)).toEqual(['Ada Okafor', 'Ibrahim Sani']);
      const start = monday(10);
      const r = await leave.ask(who(ibrahim, ATLAS), { typeId: await type('Annual leave', ATLAS), startsOn: start, endsOn: start, reliefId: ada });
      expect(await notices(ada)).toEqual(['Ibrahim Sani asks for leave']);
      expect((await repo(Notice).findOneBy({ userId: ada })).href).toBe(`/platform/leave/requests/${r.id}`);
      expect(await leave.decide(who(ada, ATLAS), r.id, true, null)).toMatchObject({ status: 'approved' });
      expect(await staff.mine(who(ibrahim, ATLAS))).toMatchObject({ tasks: [], me: { name: 'Ibrahim Sani' } });
      await expect(leave.get(who(amaka), r.id)).rejects.toMatchObject(code('LEAVE_NOT_FOUND'));
    });
    it('every route names a permission that exists on both sides, or is for everyone', () => {
      for (const h of Object.getOwnPropertyNames(StaffRoutes.prototype).filter((x) => !['constructor', 'who', 'send'].includes(x))) {
        const needs: string[] | undefined = Reflect.getMetadata(PLATFORM_CAN_KEY, (StaffRoutes.prototype as any)[h]);
        if (!needs) throw new Error(`${h} has no @StaffCan`);
        expect(PLATFORM_KEYS).toEqual(expect.arrayContaining(needs));
        expect(PERMISSION_KEYS).toEqual(expect.arrayContaining(needs));
      }
    });
  });
});
