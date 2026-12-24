/** Platform roles against a real Postgres: who may do what, and that nobody can reach further than they already do. */
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { AuditLog } from '../../common/audit/audit-log.entity';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { PLATFORM_CAN_KEY } from '../../common/decorators/platform.decorator';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { openTestDb } from '../../common/testing/test-db';
import { AccessService } from '../access/access.service';
import { PERMISSION_KEYS } from '../access/permissions.catalog';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { SupportController, PlatformSupportController } from '../support/support.controller';
import { PlatformAdmin } from './entities/platform-admin.entity';
import { PlatformRole } from './entities/platform-role.entity';
import { PlatformBillingController } from '../billing/billing.controller';
import { PlatformSession } from './entities/platform-session.entity';
import { platformAccess } from './platform-access';
import { PlatformAuthService } from './platform-auth.service';
import { PLATFORM_KEYS, STARTER_ROLES, withNeeds } from './platform-permissions';
import { PlatformController } from './platform.controller';
import { PlatformTeamController } from './platform-team.controller';
import { PlatformTeamService } from './platform-team.service';

const TENANT = '00000000-0000-4000-8000-000000000001';
const code = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (x) => x);
  if (!(e instanceof HttpException)) throw e ?? new Error('should have been refused');
  return (e.getResponse() as { code: string }).code;
};

describe('Platform team and roles', () => {
  jest.setTimeout(60_000);
  let db: DataSource, auth: PlatformAuthService, team: PlatformTeamService, access: AccessService;
  let ada: AuthUser; // Super admin
  let roles: Record<string, string>;
  const as = async (id: string): Promise<AuthUser> => {
    const a = (await platformAccess(db.manager, id))!;
    return { userId: id, tenantId: TENANT, email: a.admin.email, platform: true, platformCan: a.can };
  };
  let n = 0;
  const join = async (...names: string[]) => as((await team.add(ada, { fullName: `Musa Bello ${++n}`, email: `musa${n}@atlas.example.com`, roleIds: names.map((x) => roles[x]) })).id);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_platform_team', [PlatformAdmin, PlatformRole, PlatformSession, AuditLog, RoleAssignment]);
    const config = { get: () => 4, getOrThrow: () => 'secret-for-tests' } as any;
    const audit = new AuditService(db.getRepository(AuditLog));
    auth = new PlatformAuthService(db.getRepository(PlatformAdmin), db.getRepository(PlatformSession), new JwtService({ secret: 'secret-for-tests' }), config, audit);
    team = new PlatformTeamService(db, auth, audit);
    access = new AccessService(null as any, db.getRepository(RoleAssignment), null as any, null as any, null as any, null as any, audit, db.getRepository(PlatformAdmin));
    // Someone who ran Atlas before there were roles.
    const old = await db.getRepository(PlatformAdmin).save({ email: 'ada@atlas.example.com', fullName: 'Ada Okafor', passwordHash: 'x' });
    await team.onModuleInit();
    ada = await as(old.id);
    roles = Object.fromEntries((await team.roles()).map((r) => [r.name, r.id]));
  });
  afterAll(() => db?.destroy());

  it('starts with six roles, once, and whoever ran Atlas before is a Super admin', async () => {
    await Promise.all([auth.ensureRoles(), auth.ensureRoles()]);
    expect(Object.keys(roles).sort()).toEqual(['Finance', 'IT person', 'Onboarding', 'Super admin', 'Support', 'Viewer']);
    expect(ada.platformCan).toEqual(PLATFORM_KEYS);
    for (const r of STARTER_ROLES) expect(withNeeds(r.permissions)).toEqual(PLATFORM_KEYS.filter((k) => r.permissions.includes(k)));
    await team.deleteRole(ada, roles.Viewer);
    await team.onModuleInit();
    expect((await team.roles()).map((r) => r.name)).not.toContain('Viewer'); // a deleted one stays deleted
  });

  it('roles from before billing get it once, if they looked after plans', async () => {
    const repo = db.getRepository(PlatformRole);
    const [old, other] = await repo.save([{ name: 'Accounts', permissions: ['plans.view', 'plans.manage'], permissionsVersion: 0 }, { name: 'Helpers', permissions: ['support.view'], permissionsVersion: 0 }].map((r) => repo.create(r)));
    await team.onModuleInit();
    expect((await team.role(old.id)).permissions).toEqual(['plans.view', 'plans.manage', 'billing.view', 'billing.record', 'billing.manage']);
    expect((await team.role(other.id)).permissions).toEqual(['support.view']);
    await team.updateRole(ada, old.id, { permissions: ['plans.manage'] });
    await team.onModuleInit();
    expect((await team.role(old.id)).permissions).toEqual(['plans.view', 'plans.manage']); // taken away stays taken away
  });

  it('several roles add up, and a change applies at once', async () => {
    const both = await join('Finance', 'Support');
    expect(both.platformCan).toEqual(expect.arrayContaining(['plans.manage', 'support.reply']));
    expect(both.platformCan).not.toContain('team.manage');
    await team.update(ada, both.userId, { roleIds: [roles.Finance] });
    expect((await as(both.userId)).platformCan).not.toContain('support.reply');
  });

  it('ticking an action also gives seeing it', async () => {
    const r = await team.createRole(ada, { name: 'Price keeper', permissions: ['plans.manage', 'businesses.work'] });
    expect(r.permissions).toEqual(['businesses.view', 'businesses.enter', 'businesses.work', 'plans.view', 'plans.manage']);
    expect(await code(team.createRole(ada, { name: 'price KEEPER', permissions: ['plans.view'] }))).toBe('NAME_TAKEN');
    expect(await code(team.createRole(ada, { name: 'Odd', permissions: ['nothing.here'] }))).toBe('PERMISSION_UNKNOWN');
  });

  it('nobody can give, change or take over more than they hold', async () => {
    const lead = await team.createRole(ada, { name: 'Support lead', permissions: ['support.reply', 'businesses.people', 'businesses.enter', 'team.manage', 'team.roles'] });
    roles['Support lead'] = lead.id;
    const kemi = await join('Support lead');
    const money = await join('Finance');
    const helper = await team.add(kemi, { fullName: 'Tunde Ade', email: 'tunde@atlas.example.com', roleIds: [roles.Support] });
    expect(helper.password).toBeTruthy();
    expect(await code(team.add(kemi, { fullName: 'Bisi Ade', email: 'bisi@atlas.example.com', roleIds: [roles['Super admin']] }))).toBe('ABOVE_YOU');
    expect(await code(team.add(kemi, { fullName: 'Bisi Ade', email: 'bisi@atlas.example.com', roleIds: [roles.Finance] }))).toBe('BEYOND_YOU');
    expect(await code(team.reset(kemi, ada.userId))).toBe('ABOVE_YOU');
    expect(await code(team.reset(kemi, money.userId))).toBe('ABOVE_YOU');
    expect(await code(team.setActive(kemi, ada.userId, false))).toBe('ABOVE_YOU');
    expect(await code(team.update(kemi, helper.id, { roleIds: [roles.Support, roles.Finance] }))).toBe('BEYOND_YOU');
    expect(await code(team.updateRole(kemi, lead.id, { permissions: ['plans.manage'] }))).toBe('BEYOND_YOU');
    expect(await code(team.updateRole(kemi, roles.Finance, { name: 'Money' }))).toBe('ABOVE_YOU');
    expect(await code(team.updateRole(ada, roles['Super admin'], { name: 'Boss' }))).toBe('ROLE_IS_SYSTEM');
    expect(await code(team.deleteRole(ada, roles.Support))).toBe('ROLE_IN_USE');
  });

  it('your own roles and account are for someone else to change', async () => {
    expect(await code(team.update(ada, ada.userId, { roleIds: [roles.Finance] }))).toBe('NOT_YOURSELF');
    expect(await code(team.setActive(ada, ada.userId, false))).toBe('NOT_YOURSELF');
    expect((await team.update(ada, ada.userId, { fullName: 'Ada N. Okafor' })).fullName).toBe('Ada N. Okafor');
  });

  it('a new person sets their own password; turning them off shuts them out at once', async () => {
    const made = await team.add(ada, { fullName: 'Ngozi Eze', email: 'ngozi@atlas.example.com', roleIds: [roles.Support] });
    expect(await auth.login({ email: 'ngozi@atlas.example.com', password: made.password })).toHaveProperty('setUp');
    expect(await code(team.add(ada, { fullName: 'Ngozi Eze', email: 'ngozi@atlas.example.com', roleIds: [roles.Support] }))).toBe('EMAIL_TAKEN');
    expect((await team.setActive(ada, made.id, false)).active).toBe(false);
    expect(await platformAccess(db.manager, made.id)).toBeNull();
    expect(await code(auth.login({ email: 'ngozi@atlas.example.com', password: made.password }))).toBe('INVALID_CREDENTIALS');
    await team.reset(ada, made.id);
    expect((await team.get(made.id)).active).toBe(false); // a reset doesn't turn them back on
    expect(JSON.stringify(await db.getRepository(AuditLog).find())).not.toContain(made.password);
  });

  it('the server command makes a Super admin, and brings one back if none is left', async () => {
    const again = await join('Finance');
    await auth.createOrReset(again.email);
    expect((await as(again.userId)).platformCan).not.toContain('team.manage');
    await db.getRepository(PlatformAdmin).update(ada.userId, { active: false });
    await auth.createOrReset(again.email);
    expect((await as(again.userId)).platformCan).toEqual(PLATFORM_KEYS);
    await db.getRepository(PlatformAdmin).update(ada.userId, { active: true });
  });

  it('inside a business: nothing, looking only, or everything', async () => {
    const keys = async (u: AuthUser) => [...(await access.getAccess(TENANT, u.userId)).keys()];
    expect(await keys(ada)).toEqual(PERMISSION_KEYS);
    expect(await keys(await join('Finance'))).toEqual([]);
    const looks = await keys(await join('Support'));
    expect(looks).toContain('orders.view');
    expect(looks.filter((k) => !k.endsWith('.view'))).toEqual([]);
    const works = await keys(await join('Onboarding'));
    expect(works).toContain('orders.create');
    expect(works.filter((k) => k.startsWith('support.'))).toEqual([]); // can't speak for Atlas
    // Private details and files are never part of "make changes": each is given on its own.
    expect([...looks, ...works].filter((k) => k.startsWith('private.') || k.endsWith('.export'))).toEqual([]);
    expect([...looks, ...works]).not.toContain('analytics.view');
  });

  it('analytics is a permission of its own: seeing or entering a business does not give it', async () => {
    for (const r of STARTER_ROLES) expect(r.permissions).not.toContain('businesses.analytics');
    const role = await team.createRole(ada, { name: 'Analyst', permissions: ['businesses.analytics', 'businesses.enter'] });
    expect(role.permissions).toEqual(['businesses.view', 'businesses.analytics', 'businesses.enter']);
    const made = await db.getRepository(PlatformAdmin).save({ email: 'zainab.musa@atlas.example.com', fullName: 'Zainab Musa', passwordHash: 'x', roleIds: [role.id] });
    expect([...(await access.getAccess(TENANT, made.id)).keys()]).toContain('analytics.view');
    // A role from before it was split off does not get it by itself.
    const old = await db.getRepository(PlatformRole).save({ name: 'Old lookers', permissions: ['businesses.view'], permissionsVersion: 1 });
    await team.onModuleInit();
    expect((await team.role(old.id)).permissions).toEqual(['businesses.view']);
    await db.getRepository(PlatformRole).delete(old.id);
  });

  describe('the guard', () => {
    const guard = new JwtAuthGuard(new Reflector());
    const call = async (controller: any, handler: string, user: AuthUser, method = 'GET') => {
      jest.spyOn(Object.getPrototypeOf(JwtAuthGuard.prototype), 'canActivate').mockResolvedValueOnce(true);
      return guard.canActivate({ getHandler: () => controller.prototype[handler], getClass: () => controller, switchToHttp: () => ({ getRequest: () => ({ user, method }) }) } as any);
    };

    it('every platform route says what it needs, with a real permission', () => {
      for (const c of [PlatformController, PlatformTeamController, PlatformSupportController, PlatformBillingController]) {
        for (const h of Object.getOwnPropertyNames(c.prototype).filter((x) => x !== 'constructor')) {
          const fn = (c.prototype as any)[h];
          if (Reflect.getMetadata(IS_PUBLIC_KEY, fn)) continue;
          const needs: string[] | undefined = Reflect.getMetadata(PLATFORM_CAN_KEY, fn);
          if (!needs) throw new Error(`${c.name}.${h} has no @PlatformCan`);
          expect(PLATFORM_KEYS).toEqual(expect.arrayContaining(needs));
        }
      }
    });

    it('lets each role through its own doors only', async () => {
      const finance = await join('Finance'), support = await join('Support'), onboarding = await join('Onboarding');
      await expect(call(PlatformController, 'updatePlan', finance, 'PATCH')).resolves.toBe(true);
      expect(await code(call(PlatformController, 'insightsOf', finance))).toBe('PERMISSION_DENIED');
      expect(await code(call(PlatformController, 'updatePlan', support, 'PATCH'))).toBe('PERMISSION_DENIED');
      expect(await code(call(PlatformSupportController, 'reply', finance, 'POST'))).toBe('PERMISSION_DENIED');
      expect(await code(call(PlatformTeamController, 'list', finance))).toBe('PERMISSION_DENIED');
      await expect(call(PlatformController, 'me', finance)).resolves.toBe(true);
      expect(await code(call(SupportController, 'list', finance))).toBe('PERMISSION_DENIED');
      await expect(call(SupportController, 'list', support)).resolves.toBe(true);
      expect(await code(call(SupportController, 'create', support, 'POST'))).toBe('LOOK_ONLY');
      await expect(call(SupportController, 'create', onboarding, 'POST')).resolves.toBe(true);
    });
  });
});
