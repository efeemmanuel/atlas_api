/** Old roles and the short permission list, on a real database: nobody gets more than they had, and somebody chooses about the rest. */
import { DataSource } from 'typeorm';
import { AuditLog } from '../../common/audit/audit-log.entity';
import { AuditService } from '../../common/audit/audit.service';
import { openTestDb } from '../../common/testing/test-db';
import { User } from '../auth/entities/user.entity';
import { Branch } from '../branches/entities/branch.entity';
import { AccessService } from './access.service';
import { RoleAssignment, ScopeType } from './entities/role-assignment.entity';
import { Role } from './entities/role.entity';
import { PERMISSIONS_VERSION } from './permissions.catalog';
import { OLD_STARTERS } from './permissions.old';
import { RoleUpgrade } from './role-upgrade';

jest.setTimeout(60_000);
const T = '00000000-0000-4000-8000-0000000000aa', ADA = '00000000-0000-4000-8000-0000000000a1';
const ada = { userId: ADA, tenantId: T, email: 'ada@horizondispatch.com' };

describe('Old roles and the short permission list (real database)', () => {
  let db: DataSource, access: AccessService, upgrade: RoleUpgrade;
  const jobs: string[] = [];
  const roles = () => db.getRepository(Role);
  const made = (name: string, permissions: string[], permissionsVersion = 26) => roles().save({ tenantId: T, name, permissions, permissionsVersion } as Role);
  const now = (r: Role) => roles().findOneByOrFail({ id: r.id });
  /** The upgrade of version 27 changed the role after it was made. */
  const loosened = async (r: Role) => void (await db.query(`UPDATE roles SET permissions_version = 27, created_at = now() - interval '2 days', updated_at = now() - interval '1 hour' WHERE id = $1`, [r.id]));
  const recorded = (r: Role, action: string, details: Record<string, unknown>, ago: string) => db.query(`INSERT INTO audit_logs (tenant_id, action, entity_type, entity_id, details, created_at) VALUES ($1, $2, 'role', $3, $4, now() - $5::interval)`, [T, action, r.id, JSON.stringify(details), ago]);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_role_upgrade', [Role, RoleAssignment, AuditLog, User, Branch]);
    access = new AccessService(roles(), db.getRepository(RoleAssignment), db.getRepository(User), db.getRepository(Branch), null as any, new AuditService(db.getRepository(AuditLog)), null as any);
    upgrade = new RoleUpgrade(db, { add: async (kind: string) => jobs.push(kind) } as any);
    const admin = await roles().save({ tenantId: T, name: 'Administrator', isSystem: true, permissions: [] } as any);
    await db.getRepository(RoleAssignment).save({ tenantId: T, userId: ADA, roleId: admin.id, scopeType: ScopeType.TENANT, branchIds: [] });
  });
  afterAll(() => db?.destroy());
  beforeEach(() => { jobs.length = 0; });

  it('gives a joined permission only for all of its parts, keeps the rest for somebody to choose, and tells the owners once', async () => {
    const writes = await made('Writes to clients', ['shipments.view', 'messages.send']);
    const bills = await made('Sees bills', ['billing.view']);
    const all = await made('Fleet', ['vehicles.view', 'drivers.manage', 'drivers.suspend', 'drivers.deactivate', 'drivers.import', 'vehicles.manage', 'vehicles.documents', 'vehicles.maintenance', 'vehicles.retire', 'vehicles.import']);
    expect(await upgrade.run()).toBe(3);
    expect(await now(writes)).toMatchObject({ permissions: ['shipments.view'], permissionsVersion: PERMISSIONS_VERSION, waiting: [{ key: 'shipments.dispatch', had: ['messages.send'] }] });
    expect(await now(bills)).toMatchObject({ permissions: [], waiting: [{ key: 'billing.manage', had: ['billing.view'], lacks: ['billing.pay', 'support.all'] }] });
    expect(await now(all)).toMatchObject({ permissions: ['fleet.view', 'fleet.manage'], waiting: [] });
    expect(jobs).toEqual(['roles.to_choose']);

    const before = await roles().find({ order: { id: 'ASC' } });
    expect(await upgrade.run()).toBe(0); // a second time changes nothing
    expect(await roles().find({ order: { id: 'ASC' } })).toEqual(before);
    expect(jobs).toHaveLength(1);
  });

  it('is read in plain words, and is gone once somebody chose', async () => {
    const list = async (name: string) => (await access.listRoles(T)).find((r) => r.name === name)!;
    const bills = await list('Sees bills');
    expect(bills.waiting).toEqual([expect.objectContaining({ key: 'billing.manage', had: ['View Atlas bills'], lacks: ['Tell Atlas about a payment', "See everyone's support requests"] })]);
    const err: any = await access.chooseWaiting(ada, bills.id, ['roles.manage']).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: 'NOTHING_TO_CHOOSE' }); // only what waits
    await access.chooseWaiting(ada, bills.id, []);
    expect(await list('Sees bills')).toMatchObject({ permissions: [], waiting: [] });
    const writes = await list('Writes to clients');
    await access.chooseWaiting(ada, writes.id, ['shipments.dispatch']);
    expect(await list('Writes to clients')).toMatchObject({ permissions: ['shipments.view', 'shipments.dispatch'], waiting: [] });
  });

  it('takes back what version 27 gave too much, and leaves what a person chose', async () => {
    const loose = ['shipments.view', 'shipments.dispatch', 'employees.view', 'roles.manage'];
    const known = await made('Night desk', loose); await loosened(known);
    await recorded(known, 'role.created', { permissions: ['shipments.view', 'messages.send', 'roles.assign', 'employees.view'] }, '2 days');
    const chosen = await made('Front desk', loose); await loosened(chosen);
    await recorded(chosen, 'role.updated', { permissionsAfter: loose }, '10 minutes');
    const starter = await made('Dispatcher', [...loose, 'partners.view', 'partners.manage']); await loosened(starter);
    const nobodyKnows = await made('Old role', [...loose, 'ai.ask']); await loosened(nobodyKnows);
    const fresh = await made('Accounts', ['partners.view', 'invoices.manage'], 27);
    await upgrade.run();
    expect(await now(known)).toMatchObject({ permissions: ['shipments.view', 'employees.view'], waiting: [{ key: 'shipments.dispatch' }, { key: 'roles.manage', had: ['roles.assign'] }] });
    expect(await now(chosen)).toMatchObject({ permissions: loose, waiting: [] });
    const d = await now(starter);
    expect(OLD_STARTERS.Dispatcher).not.toContain('partners.edit');
    expect(d.permissions).toEqual(expect.arrayContaining(['shipments.manage', 'shipments.dispatch', 'cash.receive', 'private.prices']));
    expect(d.permissions).not.toEqual(expect.arrayContaining(['partners.manage']));
    expect(d.permissions).not.toEqual(expect.arrayContaining(['roles.manage']));
    expect(await now(nobodyKnows)).toMatchObject({ permissions: ['ai.ask'], waiting: loose.map((key) => ({ key, had: [], lacks: [] })) });
    expect(await now(fresh)).toMatchObject({ permissions: ['partners.view', 'invoices.manage'], waiting: [], permissionsVersion: PERMISSIONS_VERSION });
  });
});
