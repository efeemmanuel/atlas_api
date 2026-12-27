/**
 * AccessService and PermissionGuard tests, using small in-memory repositories.
 */
import { HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { randomUUID } from 'crypto';
import { FindOperator } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { UserStatus } from '../auth/entities/user.entity';
import { AccessService } from './access.service';
import { RoleAssignment, ScopeType } from './entities/role-assignment.entity';
import { Role } from './entities/role.entity';
import { PermissionGuard } from './permission.guard';
import { REQUIRED_PERMISSIONS_KEY } from './require-permission.decorator';

/** Matches a stored row against a TypeORM `where`, understanding In() and ILike(). */
function matches(row: any, where: any = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v instanceof FindOperator) {
      const val: any = (v as any).value;
      if (v.type === 'in') return val.includes(row[k]);
      if (v.type === 'ilike') return String(row[k]).toLowerCase() === String(val).replace(/\\/g, '').toLowerCase();
      throw new Error(`unsupported operator ${v.type}`);
    }
    return row[k] === v;
  });
}

class FakeRepo {
  rows: any[] = [];
  create = (d: any) => ({ ...d });
  save = async (d: any) => {
    const existing = d.id && this.rows.find((r) => r.id === d.id);
    if (existing) return Object.assign(existing, d);
    const row = { id: randomUUID(), createdAt: new Date(), ...d };
    this.rows.push(row);
    return row;
  };
  find = async (o: any = {}) => this.rows.filter((r) => matches(r, o.where));
  findOne = async (o: any) => this.rows.find((r) => matches(r, o.where)) ?? null;
  exists = async (o: any) => this.rows.some((r) => matches(r, o.where));
  count = async (o: any = {}) => this.rows.filter((r) => matches(r, o.where)).length;
  update = async (where: any, patch: any) => this.rows.filter((r) => matches(r, where)).forEach((r) => Object.assign(r, patch));
  delete = async (where: any) => (this.rows = this.rows.filter((r) => !matches(r, where)));
}

async function expectError(p: Promise<unknown>, code: string) {
  const err = await p.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getResponse()).toMatchObject({ code });
}

const T = 't-1';
const ada = { userId: 'u-ada', tenantId: T, email: 'ada@chifoods.com' }; // owner, Administrator
const tunde = { userId: 'u-tunde', tenantId: T, email: 'tunde@chifoods.com' };

describe('AccessService', () => {
  let roles: FakeRepo, assignments: FakeRepo, users: FakeRepo, branches: FakeRepo, tenants: FakeRepo;
  let service: AccessService;
  const admins = { manager: { findOne: async (_: unknown, { where }: any) => (where.id === 'p-efe' && where.active ? { id: 'p-efe', roleIds: ['super'] } : null), findBy: async () => [{ isSystem: true, permissions: [] }] } };

  beforeEach(async () => {
    [roles, assignments, users, branches, tenants] = [new FakeRepo(), new FakeRepo(), new FakeRepo(), new FakeRepo(), new FakeRepo()];
    users.rows.push(
      { id: 'u-ada', tenantId: T, fullName: 'Ada Okafor', isOwner: true, status: UserStatus.ACTIVE },
      { id: 'u-tunde', tenantId: T, fullName: 'Tunde Bello', isOwner: false, status: UserStatus.ACTIVE },
      { id: 'u-kofi', tenantId: 't-2', fullName: 'Kofi Mensah', isOwner: true, status: UserStatus.ACTIVE },
    );
    branches.rows.push({ id: 'b-lag', tenantId: T, code: 'LAG' }, { id: 'b-abj', tenantId: T, code: 'ABJ' }, { id: 'b-acc', tenantId: 't-2', code: 'ACC' });
    tenants.rows.push({ id: T }, { id: 't-2' });

    const byEntity = new Map<unknown, FakeRepo>([[Role, roles], [RoleAssignment, assignments]]);
    (roles as any).manager = { transaction: (work: any) => work({ getRepository: (cls: unknown) => byEntity.get(cls) }) };

    service = new AccessService(
      roles as any, assignments as any, users as any, branches as any, tenants as any,
      { record: jest.fn() } as unknown as AuditService, admins as any,
    );
    await service.onModuleInit(); // gives both owners the Administrator role
  });

  const dispatcher = (permissions = ['employees.view']) => service.createRole(ada, { name: 'Dispatcher', permissions });

  it('names the branches a person works in, whatever else they may see', async () => {
    const mine = async (u: typeof ada) => (await service.myBranches(u as any)).map((b) => b.id).sort();
    expect(await mine(tunde)).toEqual([]);
    const role = await roles.save({ tenantId: T, name: 'Office', permissions: ['shipments.manage'], permissionsVersion: 99, isSystem: false });
    await assignments.save({ tenantId: T, userId: tunde.userId, roleId: role.id, scopeType: ScopeType.BRANCHES, branchIds: ['b-lag'] });
    expect(await mine(tunde)).toEqual(['b-lag']);
    await assignments.save({ tenantId: T, userId: tunde.userId, roleId: role.id, scopeType: ScopeType.TENANT, branchIds: [] });
    expect(await mine(tunde)).toEqual(['b-abj', 'b-lag']); // never another business's
  });

  it('gives every existing business an Administrator role held by its owner', async () => {
    expect(roles.rows.filter((r) => r.isSystem)).toHaveLength(2);
    const access = await service.getAccess(T, 'u-ada');
    expect(access.get('roles.manage')).toBe('all');
    expect(access.get('employees.manage')).toBe('all');
  });

  it('refuses a user with no role everywhere', async () => {
    expect((await service.getAccess(T, 'u-tunde')).size).toBe(0);
    await expectError(service.requireScope(tunde, 'employees.view'), 'PERMISSION_DENIED');
  });

  it('lets a platform admin do everything, everywhere', async () => {
    const access = await service.getAccess(T, 'p-efe');
    expect(access.get('roles.manage')).toBe('all');
    expect(access.size).toBe((await service.getAccess(T, 'u-ada')).size);
  });

  it('limits a branch-scoped role to its branches', async () => {
    const role = await dispatcher();
    await service.assign(ada, 'u-tunde', { roleId: role.id, scopeType: ScopeType.BRANCHES, branchIds: ['b-lag'] });
    expect(await service.requireScope(tunde, 'employees.view')).toEqual(['b-lag']);
    await expectError(service.requireScope(tunde, 'settings.manage'), 'PERMISSION_DENIED');
  });

  it('merges branches across roles, and "all branches" wins', async () => {
    const a = await dispatcher();
    const b = await service.createRole(ada, { name: 'Auditor', permissions: ['employees.view'] });
    await service.assign(ada, 'u-tunde', { roleId: a.id, scopeType: ScopeType.BRANCHES, branchIds: ['b-lag'] });
    const second = await service.assign(ada, 'u-tunde', { roleId: b.id, scopeType: ScopeType.BRANCHES, branchIds: ['b-abj'] });
    expect(await service.requireScope(tunde, 'employees.view')).toEqual(['b-lag', 'b-abj']);
    await service.updateAssignment(ada, 'u-tunde', second.id, { scopeType: ScopeType.TENANT });
    expect(await service.requireScope(tunde, 'employees.view')).toBe('all');
  });

  it('applies a permission change on the next check', async () => {
    const role = await dispatcher();
    await service.assign(ada, 'u-tunde', { roleId: role.id, scopeType: ScopeType.TENANT });
    await expectError(service.requireScope(tunde, 'fleet.view'), 'PERMISSION_DENIED');
    await service.updateRole(ada, role.id, { permissions: ['fleet.view'] });
    expect(await service.requireScope(tunde, 'fleet.view')).toBe('all');
  });

  it('checks role names, permissions and scopes', async () => {
    await dispatcher();
    await expectError(service.createRole(ada, { name: 'dispatcher', permissions: [] }), 'ROLE_NAME_TAKEN');
    await expectError(service.createRole(ada, { name: 'Pilot', permissions: ['orders.approve'] }), 'PERMISSION_UNKNOWN');
    const role = roles.rows.find((r) => r.name === 'Dispatcher');
    await expectError(service.assign(ada, 'u-tunde', { roleId: role.id, scopeType: ScopeType.BRANCHES, branchIds: [] }), 'SCOPE_BRANCHES_REQUIRED');
    await expectError(service.assign(ada, 'u-tunde', { roleId: role.id, scopeType: ScopeType.BRANCHES, branchIds: ['b-acc'] }), 'BRANCH_NOT_FOUND'); // another business
    await service.assign(ada, 'u-tunde', { roleId: role.id, scopeType: ScopeType.TENANT });
    await expectError(service.assign(ada, 'u-tunde', { roleId: role.id, scopeType: ScopeType.TENANT }), 'ROLE_ALREADY_ASSIGNED');
  });

  it("won't change or delete the Administrator role, or delete a role in use", async () => {
    const admin = roles.rows.find((r) => r.tenantId === T && r.isSystem);
    await expectError(service.updateRole(ada, admin.id, { name: 'Boss' }), 'ROLE_IS_SYSTEM');
    await expectError(service.deleteRole(ada, admin.id), 'ROLE_IS_SYSTEM');
    const role = await dispatcher();
    await service.assign(ada, 'u-tunde', { roleId: role.id, scopeType: ScopeType.TENANT });
    await expectError(service.deleteRole(ada, role.id), 'ROLE_IN_USE');
  });

  it('protects the last active administrator', async () => {
    const admin = roles.rows.find((r) => r.tenantId === T && r.isSystem);
    const adaAdmin = assignments.rows.find((a) => a.userId === 'u-ada');
    expect(await service.isLastActiveAdmin(T, 'u-ada')).toBe(true);
    await expectError(service.removeAssignment(ada, 'u-ada', adaAdmin.id), 'LAST_ADMIN');
    await expectError(service.updateAssignment(ada, 'u-ada', adaAdmin.id, { scopeType: ScopeType.BRANCHES, branchIds: ['b-lag'] }), 'LAST_ADMIN');

    await service.assign(ada, 'u-tunde', { roleId: admin.id, scopeType: ScopeType.TENANT });
    expect(await service.isLastActiveAdmin(T, 'u-ada')).toBe(false);
    await service.removeAssignment(ada, 'u-ada', adaAdmin.id); // now allowed
  });

  it('checks and applies roles and branches from an invitation', async () => {
    await dispatcher();
    expect(await service.findAccessProblem(T, { roles: ['Pilot'] })).toMatchObject({ code: 'ROLE_NOT_FOUND' });
    expect(await service.findAccessProblem(T, { roles: ['dispatcher'], branches: ['LAG', 'KAN'] })).toMatchObject({ code: 'BRANCH_NOT_FOUND' });
    expect(await service.findAccessProblem(T, { roles: ['dispatcher'], branches: ['lag'] })).toBeNull();

    const manager = { getRepository: (cls: unknown) => (cls === Role ? roles : cls === RoleAssignment ? assignments : branches) };
    await service.applyInvitationAccess(manager as any, T, 'u-tunde', { roles: ['Dispatcher'], branches: ['LAG'] }, 'u-ada');
    expect(await service.requireScope(tunde, 'employees.view')).toEqual(['b-lag']);
  });

  it('private details and file downloads are only handed out by those who have them, and nobody gives themselves more', async () => {
    const clerk = await service.createRole(ada, { name: 'Role clerk', permissions: ['employees.view', 'roles.manage', 'private.contacts', 'shipments.view'] });
    await service.assign(ada, 'u-tunde', { roleId: clerk.id, scopeType: ScopeType.TENANT });
    await expectError(service.createRole(tunde, { name: 'Peek', permissions: ['shipments.view', 'private.prices'] }), 'BEYOND_YOU');
    await expectError(service.createRole(tunde, { name: 'Taker', permissions: ['shipments.view', 'lists.export'] }), 'BEYOND_YOU');
    const plain = await service.createRole(tunde, { name: 'Reader', permissions: ['shipments.view', 'private.contacts'] });
    await expectError(service.updateRole(tunde, plain.id, { permissions: ['shipments.view', 'private.contacts', 'private.prices'] }), 'BEYOND_YOU');
    const top = roles.rows.find((r) => r.tenantId === T && r.isSystem)!;
    await expectError(service.assign(tunde, 'u-tunde', { roleId: top.id, scopeType: ScopeType.TENANT }), 'NOT_YOURSELF');
    // What a role already holds stays when somebody without it changes the rest.
    const seller = await service.createRole(ada, { name: 'Seller', permissions: ['shipments.view', 'private.prices'] });
    expect((await service.updateRole(tunde, seller.id, { permissions: ['shipments.view', 'employees.view', 'private.prices'] })).permissions).toContain('private.prices');
    // Nor anything else they lack.
    await expectError(service.updateRole(tunde, seller.id, { permissions: ['shipments.view', 'shipments.manage', 'private.prices'] }), 'BEYOND_YOU');
  });

  it('a manager of one branch cannot make themselves or anybody bigger than they are', async () => {
    users.rows.push({ id: 'u-femi', tenantId: T, fullName: 'Femi Adeyemi', isOwner: false, status: UserStatus.ACTIVE });
    const boss = await service.createRole(ada, { name: 'Branch boss', permissions: ['employees.view', 'roles.manage', 'shipments.view'] });
    const mine = (await service.assign(ada, 'u-tunde', { roleId: boss.id, scopeType: ScopeType.BRANCHES, branchIds: ['b-lag'] })) as { id: string };
    // 1. widening their own reach to the whole business
    await expectError(service.updateAssignment(tunde, 'u-tunde', mine.id, { scopeType: ScopeType.TENANT }), 'BEYOND_YOUR_BRANCHES');
    // 2. adding to a role they hold something they don't have (here: creating staff)
    await expectError(service.updateRole(tunde, boss.id, { permissions: ['employees.view', 'roles.manage', 'shipments.view', 'employees.manage'] }), 'BEYOND_YOU');
    // ...or what they have in one branch only, to a role that may reach everywhere
    await expectError(service.updateRole(tunde, boss.id, { permissions: ['employees.view', 'roles.manage'] }).then(() => service.updateRole(tunde, boss.id, { permissions: ['employees.view', 'roles.manage', 'shipments.view'] })), 'BEYOND_YOU');
    // 3. making a colleague Administrator, or giving a role for the whole business
    const admin = roles.rows.find((r) => r.tenantId === T && r.isSystem)!;
    await expectError(service.assign(tunde, 'u-femi', { roleId: admin.id, scopeType: ScopeType.TENANT }), 'BEYOND_YOU');
    await expectError(service.assign(tunde, 'u-femi', { roleId: boss.id, scopeType: ScopeType.TENANT }), 'BEYOND_YOUR_BRANCHES');
    // What they do cover still works.
    await service.assign(tunde, 'u-femi', { roleId: boss.id, scopeType: ScopeType.BRANCHES, branchIds: ['b-lag'] });
  });

  it('says which private details a person may see, and in which branches', async () => {
    const r = await service.createRole(ada, { name: 'Desk', permissions: ['fleet.view', 'private.contacts'] });
    await service.assign(ada, 'u-tunde', { roleId: r.id, scopeType: ScopeType.BRANCHES, branchIds: ['b-lag'] });
    expect([...(await service.sees(tunde))]).toEqual([['customers', ['b-lag']], ['staff', ['b-lag']], ['numbers', ['b-lag']]]);
    expect((await service.sees(ada)).size).toBe(5);
  });
});

describe('PermissionGuard', () => {
  const ctx = (user: unknown) =>
    ({ getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => ({ user }) }) }) as any;

  it('lets routes without @RequirePermission through, and checks the rest', async () => {
    const access = { getAccess: jest.fn(async () => new Map([['employees.view', 'all']])) };
    let needs: string[] | undefined;
    const reflector = { getAllAndOverride: (key: string) => (key === REQUIRED_PERMISSIONS_KEY ? needs : undefined) } as unknown as Reflector;
    const guard = new PermissionGuard(reflector, access as any);

    needs = undefined;
    await expect(guard.canActivate(ctx(tunde))).resolves.toBe(true);

    needs = ['employees.view'];
    await expect(guard.canActivate(ctx(tunde))).resolves.toBe(true);

    needs = ['employees.manage'];
    await expectError(guard.canActivate(ctx(tunde)), 'PERMISSION_DENIED');
  });
});
