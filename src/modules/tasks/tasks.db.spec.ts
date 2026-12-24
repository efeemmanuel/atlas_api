/**
 * Task tests against a real Postgres database (separate atlas_test_tasks database, emptied every run).
 * Access is faked per person: which permissions they hold and for which branches.
 */
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { PlatformRole } from '../platform/entities/platform-role.entity';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { User } from '../auth/entities/user.entity';
import { AccessService, BranchScope } from '../access/access.service';
import { Task, TaskPriority, TaskStatus } from './task.entity';
import { TasksService } from './tasks.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const OTHER = '00000000-0000-4000-8000-0000000000bb';
const LAGOS = '00000000-0000-4000-8000-0000000000b1';
const ABUJA = '00000000-0000-4000-8000-0000000000b2';

async function expectError(p: Promise<unknown>, code: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code });
}

describe('Tasks (real database)', () => {
  let db: DataSource, tasks: TasksService;
  let ada: any, tunde: any, chidi: any, kofi: any;
  const tell = jest.fn();
  /** userId -> permissions held, with their branch scope. */
  const grants = new Map<string, Map<string, BranchScope>>();

  beforeAll(async () => {
    db = await openTestDb('atlas_test_tasks', [Task, TenantSequence, User, PlatformAdmin, PlatformRole]);
    const access = {
      getAccess: async (_t: string, userId: string) => grants.get(userId) ?? new Map(),
      requireScope: async (u: { userId: string }, perm: string) => {
        const s = grants.get(u.userId)?.get(perm);
        if (!s) throw new Error('PERMISSION_DENIED');
        return s;
      },
    } as unknown as AccessService;
    const settings = { getOrganisation: async () => ({ timezone: 'Africa/Lagos' }), isModuleEnabled: async () => false };
    tasks = new TasksService(db, db.getRepository(Task), access, new SequencesService(db), settings as any, { record: jest.fn() } as unknown as AuditService, { tell } as any);

    const user = async (tenantId: string, email: string, fullName: string) => {
      const u = await db.getRepository(User).save({ tenantId, email, fullName, passwordHash: 'x' } as any);
      return { userId: u.id, tenantId, email };
    };
    ada = await user(T, 'ada@chifoods.com', 'Ada Okafor'); // manager, all branches
    tunde = await user(T, 'tunde@chifoods.com', 'Tunde Bello'); // no task permissions
    chidi = await user(T, 'chidi@chifoods.com', 'Chidi Eze'); // sees Abuja tasks only
    kofi = await user(OTHER, 'kofi@haulage.com.gh', 'Kofi Mensah'); // another business
    grants.set(ada.userId, new Map<string, BranchScope>([['tasks.view', 'all'], ['tasks.manage', 'all']]));
    grants.set(chidi.userId, new Map<string, BranchScope>([['tasks.view', [ABUJA]]]));
    grants.set(kofi.userId, new Map<string, BranchScope>([['tasks.view', 'all'], ['tasks.manage', 'all']]));
  });

  afterAll(async () => db?.destroy());

  it('numbers tasks per business and keeps record links whole', async () => {
    const a = await tasks.create(ada, { title: 'Call Bisi about the short delivery', recordType: 'order', recordId: LAGOS, recordLabel: 'ORD-00004' });
    const b = await tasks.create(ada, { title: 'Book the truck service' });
    expect([a.number, b.number]).toEqual(['TSK-00001', 'TSK-00002']);
    expect(a).toMatchObject({ status: TaskStatus.TODO, priority: TaskPriority.NORMAL, recordLabel: 'ORD-00004' });
    await expectError(tasks.create(ada, { title: 'Half a link', recordType: 'order' }), 'TASK_RECORD_INCOMPLETE');
    await expectError(tasks.create(ada, { title: 'For a stranger', assigneeId: kofi.userId }), 'ASSIGNEE_NOT_FOUND');
  });

  it('tells the person a task is given to, but not somebody who takes one themselves', async () => {
    tell.mockClear();
    const first = await tasks.create(ada, { title: 'Call the customer', assigneeId: tunde.userId } as any);
    expect(tell).toHaveBeenCalledWith(ada.tenantId, [tunde.userId], expect.objectContaining({ title: 'Task for you: Call the customer', href: '/dashboard' }));
    tell.mockClear();
    const own = await tasks.create(ada, { title: 'Mine', assigneeId: ada.userId } as any);
    expect(tell).not.toHaveBeenCalled();
    await tasks.update(ada, own.id, { assigneeId: tunde.userId } as any);
    expect(tell).toHaveBeenCalledTimes(1);
    await db.getRepository(Task).delete([first.id, own.id]);
  });

  it('shows each person only what they may see', async () => {
    await tasks.create(ada, { title: 'Count Abuja stock', branchId: ABUJA });
    await tasks.create(ada, { title: 'Count Lagos stock', branchId: LAGOS });
    await tasks.create(ada, { title: 'For Tunde', branchId: LAGOS, assigneeId: tunde.userId });

    const titles = async (who: any) => (await tasks.list(who, { sort: 'newest', page: 1, limit: 50 } as any)).data.map((t) => t.title).sort();
    expect(await titles(tunde)).toEqual(['For Tunde']); // only his own
    expect(await titles(chidi)).toEqual(['Book the truck service', 'Call Bisi about the short delivery', 'Count Abuja stock']); // Abuja + shared
    expect((await titles(ada)).length).toBe(5);
    expect(await titles(kofi)).toEqual([]); // another business sees nothing
  });

  it('lets the assignee move the status, and nothing else', async () => {
    const [task] = (await tasks.list(tunde, { sort: 'due', page: 1, limit: 5 } as any)).data;
    const done = await tasks.update(tunde, task.id, { status: TaskStatus.DONE });
    expect(done.completedAt).toBeTruthy();
    expect(done.completedBy).toBe(tunde.userId);
    await expectError(tasks.update(tunde, task.id, { title: 'Renamed' }), 'PERMISSION_DENIED');
    const reopened = await tasks.update(ada, task.id, { status: TaskStatus.TODO });
    expect(reopened.completedAt).toBeNull();
    const notHis = (await tasks.list(ada, { q: 'Lagos stock', sort: 'due', page: 1, limit: 5 } as any)).data[0];
    await expectError(tasks.get(tunde, notHis.id), 'TASK_NOT_FOUND');
  });

  it('filters by due date and counts the chips', async () => {
    const today = await tasks.today(T);
    const shift = (d: number) => new Date(Date.parse(today) + d * 86_400_000).toISOString().slice(0, 10);
    await tasks.create(ada, { title: 'Late invoice', dueDate: shift(-2), priority: TaskPriority.URGENT, assigneeId: ada.userId });
    await tasks.create(ada, { title: 'Due now', dueDate: today, priority: TaskPriority.HIGH });
    await tasks.create(ada, { title: 'Next week', dueDate: shift(3) });

    const q = (extra: object) => tasks.list(ada, { sort: 'due', page: 1, limit: 50, ...extra } as any).then((r) => r.data.map((t) => t.title));
    expect(await q({ due: 'overdue' })).toEqual(['Late invoice']);
    expect(await q({ due: 'today' })).toEqual(['Due now']);
    expect(await q({ due: 'week' })).toEqual(['Due now', 'Next week']);
    expect(await q({ priority: 'high,urgent' })).toEqual(['Late invoice', 'Due now']);
    expect(await q({ assignee: 'me' })).toEqual(['Late invoice']);
    expect((await q({ q: 'invoice' })).length).toBe(1);

    const s = await tasks.summary(ada);
    expect(s).toMatchObject({ mine: 1, overdue: 1, dueToday: 1, highPriority: 2 });
    expect(s.byStatus.todo).toBe(8);
  });

  it('deletes', async () => {
    const t = await tasks.create(ada, { title: 'Throwaway' });
    await tasks.remove(ada, t.id);
    await expectError(tasks.get(ada, t.id), 'TASK_NOT_FOUND');
  });
});
