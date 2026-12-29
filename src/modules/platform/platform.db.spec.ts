/** Platform admin against a real Postgres: sign-in, plans, bringing in a business, limits, suspension and access. */
import { ForbiddenException, HttpException, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { AuditLog } from '../../common/audit/audit-log.entity';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { FormRules } from '../settings/entities/form-rules.entity';
import { openTestDb } from '../../common/testing/test-db';
import { AccessService } from '../access/access.service';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { AuthService } from '../auth/auth.service';
import { PasswordResetToken } from '../auth/entities/password-reset-token.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { KnownDevice } from '../auth/entities/known-device.entity';
import { SignInCode } from '../auth/entities/sign-in-code.entity';
import { SecondStepService } from '../auth/second-step.service';
import { JwtStrategy } from '../auth/jwt.strategy';
import { passwordMark } from '../auth/tries';
import { BillingAccount } from '../billing/billing.entity';
import { BranchesService } from '../branches/branches.service';
import { Branch } from '../branches/entities/branch.entity';
import { EmployeesService } from '../employees/employees.service';
import { Invitation } from '../employees/entities/invitation.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { SettingsService } from '../settings/settings.service';
import { CreateTenantDto, ListTenantsQuery } from './dto/platform.dto';
import { Plan } from './entities/plan.entity';
import { PlatformAdmin } from './entities/platform-admin.entity';
import { PlatformRole } from './entities/platform-role.entity';
import { PlatformSession } from './entities/platform-session.entity';
import { TenantSetup } from './entities/tenant-setup.entity';
import { PlatformAuthService } from './platform-auth.service';
import { PlatformCatalogService } from './platform-catalog.service';
import { parseCsv, parseXlsx } from '../../common/bulk/spreadsheet';
import { changesOf, PlatformActivityService } from './platform-activity.service';
import { PlatformTenantsService } from './platform-tenants.service';
import { stepNow, totpAt } from './totp';

const code = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (x) => x);
  if (!(e instanceof HttpException)) throw e ?? new Error('should have been refused');
  return (e.getResponse() as { code: string }).code;
};

describe('Platform admin', () => {
  jest.setTimeout(60_000);
  let db: DataSource;
  let auth: PlatformAuthService, catalog: PlatformCatalogService, tenants: PlatformTenantsService;
  let settings: SettingsService, branches: BranchesService, employees: EmployeesService, access: AccessService, tenantAuth: AuthService, strategy: JwtStrategy;
  let activity: PlatformActivityService;
  let efe: AuthUser;
  const emails: { to: string; html: string }[] = [];
  let mailWorks = true;

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    db = await openTestDb('atlas_test_platform', [FormRules, PlatformAdmin, PlatformRole, PlatformSession, Plan, TenantSetup, Tenant, User, RefreshToken, KnownDevice, SignInCode, PasswordResetToken, Role, RoleAssignment, Branch, Invitation, OrganisationSettings, AuditLog, BillingAccount]);
    const r = db.getRepository.bind(db);
    const config = { get: (k: string) => ({ BCRYPT_ROUNDS: 4, NODE_ENV: 'test', WEB_APP_URL: 'http://web' } as any)[k], getOrThrow: () => 'secret-for-tests' } as any;
    const jwt = new JwtService({ secret: 'secret-for-tests', signOptions: { expiresIn: '15m' } });
    const mail = { email: async (_t: string, to: string, _s: string, html: string) => (mailWorks && emails.push({ to, html }), { sent: mailWorks }) } as any;
    const audit = new AuditService(r(AuditLog));
    settings = new SettingsService(r(OrganisationSettings), r(Tenant), db, audit);
    access = new AccessService(r(Role), r(RoleAssignment), r(User), r(Branch), r(Tenant), audit, r(PlatformAdmin));
    branches = new BranchesService(r(Branch), settings, audit);
    tenantAuth = new AuthService(r(User), r(Tenant), r(RefreshToken), r(PasswordResetToken), db, jwt, audit, config, mail, r(PlatformAdmin), new SecondStepService(db, mail, { tell: async () => undefined } as any, audit, config));
    employees = new EmployeesService(r(User), r(Invitation), r(Tenant), db, tenantAuth, settings, audit, config, access, mail);
    auth = new PlatformAuthService(r(PlatformAdmin), r(PlatformSession), jwt, config, audit);
    catalog = new PlatformCatalogService(r(Plan), db, audit);
    tenants = new PlatformTenantsService(db, settings, branches, access, tenantAuth, employees, audit);
    activity = new PlatformActivityService(db, audit);
    strategy = new JwtStrategy(config, r(User), r(Tenant), r(PlatformAdmin));

    const { email } = await auth.createOrReset('Efe@Atlas.example.com', 'Efe Emmanuel');
    const admin = await r(PlatformAdmin).findOneByOrFail({ email });
    efe = { userId: admin.id, tenantId: '', email, platform: true };
  });
  afterAll(() => db?.destroy());

  let n = 0;
  const bringIn = async (change: Partial<CreateTenantDto> = {}) => {
    n++;
    const dto = { name: `Business ${n}`, country: 'NG', setup: {}, admin: { fullName: 'Ada Okafor', email: `ada${n}@business.example.com` }, ...change };
    return { ...(await tenants.create(efe, dto as CreateTenantDto)), email: dto.admin.email };
  };
  const tokenIn = (html: string) => decodeURIComponent(/token=([^"&]+)/.exec(html)![1]);
  const join = (email: string) => employees.acceptInvitation({ token: tokenIn(emails.filter((e) => e.to === email).at(-1)!.html), password: 'Lagos2026secure' });

  /** What a sign-in carries, for somebody of a business or the Atlas team. */
  const carries = async (x: { sub: string; tid?: string; platform?: boolean }) => {
    const [who] = await db.query(`SELECT password_hash AS p FROM ${x.platform ? 'platform_admins' : 'users'} WHERE id = $1`, [x.sub]);
    return { ...x, pw: passwordMark(who?.p ?? '') };
  };

  it('starts a business with ready-made roles', async () => {
    const t = await bringIn();
    expect((await db.getRepository(Role).find({ where: { tenantId: t.id }, order: { name: 'ASC' } })).map((x) => x.name)).toEqual(['Accounts', 'Administrator', 'Dispatcher', 'Internal control']);
  });

  describe('sign-in', () => {
    const email = 'ngozi@atlas.example.com';
    const now = () => totpAt(secret, stepNow());
    let secret: string, temporary: string;

    it('first sign-in sets an authenticator app and a new password', async () => {
      temporary = (await auth.createOrReset(email, 'Ngozi Eze')).password;
      const first = await auth.login({ email, password: temporary });
      secret = (first as any).setUp.key;
      expect((await auth.login({ email, password: temporary }) as any).setUp.key).toBe(secret); // same key if the page is reloaded
      expect(first).not.toHaveProperty('accessToken');
      expect(await code(auth.setUp({ email, password: temporary, newPassword: 'Abuja2026strong', code: '000000' }))).toBe('CODE_WRONG');
      const done = await auth.setUp({ email, password: temporary, newPassword: 'Abuja2026strong', code: totpAt(secret, stepNow() - 1) });
      expect(done.accessToken).toBeTruthy();
      expect(await code(auth.login({ email, password: temporary }))).toBe('INVALID_CREDENTIALS');
    });

    it('needs the code every time, and a code works once', async () => {
      expect(await code(auth.login({ email, password: 'Abuja2026strong' }))).toBe('CODE_REQUIRED');
      const c = now();
      const both = await Promise.allSettled([auth.login({ email, password: 'Abuja2026strong', code: c }), auth.login({ email, password: 'Abuja2026strong', code: c })]);
      expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(await code(auth.login({ email, password: 'Abuja2026strong', code: c }))).toBe('CODE_WRONG');
    });

    it('swaps the refresh token, and signs out everywhere if an old one comes back', async () => {
      await db.getRepository(PlatformAdmin).update({ email }, { totpLastStep: 0 });
      const a = (await auth.login({ email, password: 'Abuja2026strong', code: now() })) as { refreshToken: string };
      const b = await auth.refresh(a.refreshToken);
      expect(await code(auth.refresh(a.refreshToken))).toBe('REFRESH_TOKEN_INVALID');
      expect(await code(auth.refresh(b.refreshToken))).toBe('REFRESH_TOKEN_INVALID');
    });

    it('locks after five wrong codes, even with many at once', async () => {
      await Promise.allSettled(Array.from({ length: 5 }, () => auth.login({ email, password: 'Abuja2026strong', code: '000000' })));
      expect(await code(auth.login({ email, password: 'Abuja2026strong', code: now() }))).toBe('TOO_MANY_ATTEMPTS');
    });

    it('the first step alone, without a code, uses up no try', async () => {
      await db.getRepository(PlatformAdmin).update({ email }, { failedLoginCount: 3, lockedUntil: null, totpLastStep: 0 });
      for (let i = 0; i < 4; i++) expect(await code(auth.login({ email, password: 'Abuja2026strong' }))).toBe('CODE_REQUIRED');
      expect(await auth.login({ email, password: 'Abuja2026strong', code: now() })).toHaveProperty('accessToken');
    });

    it('a reset on the server gives a fresh start', async () => {
      const { password, reset } = await auth.createOrReset(email);
      expect(reset).toBe(true);
      expect((await auth.login({ email, password }) as any).setUp.key).not.toBe(secret);
    });
  });

  describe('bringing in a business', () => {
    it('the first person to join is the owner with every permission', async () => {
      const t = await bringIn({ branding: { brandColor: '#7c3aed' } });
      expect(t.invitation).toMatchObject({ emailSent: true });
      expect(t.invitation).not.toHaveProperty('link');
      expect((await settings.getOrganisation(t.id))).toMatchObject({ currency: 'NGN', brandColor: '#7c3aed' });
      expect(await tenants.get(t.id)).toMatchObject({ state: 'waiting', owner: null });

      const { user } = await join(t.email);
      expect(user.isOwner).toBe(true);
      expect((await access.getAccess(t.id, user.id)).get('settings.manage')).toBe('all');
      expect(await tenants.get(t.id)).toMatchObject({ state: 'active', people: 1, owner: { email: t.email } });
    });

    it('a second administrator does not become an owner', async () => {
      const t = await bringIn();
      await tenants.inviteAdmin(efe, t.id, { fullName: 'Obi Nwosu', email: 'obi2@business.example.com' });
      expect((await join(t.email)).user.isOwner).toBe(true);
      expect((await join('obi2@business.example.com')).user.isOwner).toBe(false);
    });

    it('gives the link only when the email could not go out', async () => {
      mailWorks = false;
      const t = await bringIn();
      mailWorks = true;
      expect(t.invitation).toMatchObject({ emailSent: false, link: expect.stringContaining('http://web/accept-invite?token=') });
    });

    it('nothing is created when something is wrong', async () => {
      const before = await db.getRepository(Tenant).count();
      const t = await bringIn();
      await join(t.email);
      expect(await code(bringIn({ admin: { fullName: 'Ada Okafor', email: t.email } }))).toBe('EMAIL_ALREADY_REGISTERED');
      expect(await code(bringIn({ admin: { fullName: 'Ada Okafor', email: 'new@x.example.com', phone: '12' } }))).toBe('INVALID_PHONE');
      expect(await code(bringIn({ setup: { planId: '00000000-0000-4000-8000-000000000000' } }))).toBe('PLAN_NOT_FOUND');
      expect(await db.getRepository(Tenant).count()).toBe(before + 1);
    });

    it('two with the same name at the same moment both get in', async () => {
      const made = await Promise.all([bringIn({ name: 'Eze Riders' }), bringIn({ name: 'Eze Riders' })]);
      const slugs = (await db.getRepository(Tenant).findBy(made.map((m) => ({ id: m.id })))).map((t) => t.slug).sort();
      expect(slugs).toEqual(['eze-riders', 'eze-riders-2']);
    });
  });

  describe('plans', () => {
    it('changing a plan in use asks who gets it; "only new" keeps the old price and limits', async () => {
      const p = await catalog.createPlan(efe, { name: 'Small', price: 15000, maxUsers: 5 });
      const a = await bringIn({ setup: { planId: p.id } });
      expect(await tenants.get(a.id)).toMatchObject({ plan: 'Small', price: 15000 });
      expect(await code(catalog.updatePlan(efe, p.id, { price: 20000 }))).toBe('CHOOSE_WHO');
      await catalog.updatePlan(efe, p.id, { description: 'Up to five people' }); // nobody pays or gets anything else: nothing to ask

      await catalog.updatePlan(efe, p.id, { price: 20000, maxUsers: 4, applyTo: 'new' });
      const b = await bringIn({ setup: { planId: p.id } });
      expect([(await tenants.get(a.id)).price, (await settings.getPlan(a.id)).maxUsers]).toEqual([15000, 5]);
      expect([(await tenants.get(b.id)).price, (await settings.getPlan(b.id)).maxUsers]).toEqual([20000, 4]);
      await catalog.updatePlan(efe, p.id, { price: 25000, applyTo: 'all' });
      expect([(await tenants.get(a.id)).price, (await tenants.get(b.id)).price]).toEqual([15000, 25000]); // a price of its own stays
      expect(await code(catalog.updatePlan(efe, p.id, { period: 'yearly', applyTo: 'new' }))).toBe('COPY_INSTEAD');
    });

    it('a plan in use cannot be deleted; a retired one cannot be newly given but stays where it is', async () => {
      const p = await catalog.createPlan(efe, { name: 'Medium', price: 10 });
      const t = await bringIn({ setup: { planId: p.id } });
      expect(await code(catalog.deletePlan(efe, p.id))).toBe('IN_USE');
      await catalog.updatePlan(efe, p.id, { status: 'retired' as any });
      expect(await code(bringIn({ setup: { planId: p.id } }))).toBe('RETIRED');
      await tenants.changeSetup(efe, t.id, { planId: p.id, limits: { maxUsers: 3 } });
      expect(await tenants.get(t.id)).toMatchObject({ plan: 'Medium', use: { maxUsers: 3 } });
      expect(await code(catalog.createPlan(efe, { name: 'MEDIUM', price: 1 }))).toBe('NAME_TAKEN');
    });
  });

  it('limits: people and branches stop at what the business may have', async () => {
    const t = await bringIn({ setup: { limits: { maxUsers: 2, maxBranches: 1 } } });
    const { user } = await join(t.email);
    const ada: AuthUser = { userId: user.id, tenantId: t.id, email: user.email };
    await employees.invite(ada, { fullName: 'Tunde Bello', email: 'tunde@limits.example.com' });
    expect(await code(employees.invite(ada, { fullName: 'Kemi Ade', email: 'kemi@limits.example.com' }))).toBe('LIMIT_REACHED');
    expect(await code(employees.create(ada, { fullName: 'Kemi Ade', email: 'kemi@limits.example.com' }))).toBe('LIMIT_REACHED');
    await join('tunde@limits.example.com'); // the invitation already held the place
    expect(await code(branches.create(ada, { code: 'KAN', name: 'Kano' }))).toBe('LIMIT_REACHED');
    await tenants.changeSetup(efe, t.id, { limits: { maxBranches: null } });
    await expect(branches.create(ada, { code: 'KAN', name: 'Kano' })).resolves.toBeDefined();
  });

  it('suspending locks people out at once, a platform admin can still go in, and reactivating restores it', async () => {
    const t = await bringIn();
    const { user } = await join(t.email);
    const asUser = async () => strategy.validate({ headers: {} } as any, await carries({ sub: user.id, tid: t.id }));
    await expect(asUser()).resolves.toMatchObject({ tenantId: t.id });
    await tenants.suspend(efe, t.id, 'Two months unpaid');
    await expect(asUser()).rejects.toThrow();
    expect(await code(tenantAuth.login({ email: t.email, password: 'Lagos2026secure' }))).toBe('TENANT_SUSPENDED');
    expect(await code(tenants.suspend(efe, t.id, 'again'))).toBe('ALREADY_SUSPENDED');
    await expect(strategy.validate({ headers: { 'x-atlas-tenant': t.id } } as any, await carries({ sub: efe.userId, platform: true }))).resolves.toMatchObject({ tenantId: t.id, platform: true });
    expect(await tenants.reactivate(efe, t.id)).toMatchObject({ state: 'active', suspendedReason: null });
    await expect(asUser()).resolves.toBeDefined();
  });

  it('access: everything inside a business for a platform admin, nothing platform for its people', async () => {
    const t = await bringIn();
    const { user } = await join(t.email);
    expect((await access.getAccess(t.id, efe.userId)).get('employees.manage')).toBe('all');
    // A business user can't pick another business with the header.
    const other = await bringIn();
    expect(await strategy.validate({ headers: { 'x-atlas-tenant': other.id } } as any, await carries({ sub: user.id, tid: t.id }))).toMatchObject({ tenantId: t.id });
    await expect(strategy.validate({ headers: { 'x-atlas-tenant': "x' OR 1=1" } } as any, await carries({ sub: efe.userId, platform: true }))).rejects.toThrow();
    // Someone who isn't a platform admin can't claim to be one, and a switched-off admin is out at once.
    await expect(strategy.validate({ headers: {} } as any, { sub: user.id, platform: true })).rejects.toThrow();
    await db.getRepository(PlatformAdmin).update(efe.userId, { active: false });
    await expect(strategy.validate({ headers: {} } as any, await carries({ sub: efe.userId, platform: true }))).rejects.toThrow();
    expect((await access.getAccess(t.id, efe.userId)).size).toBe(0);
    await db.getRepository(PlatformAdmin).update(efe.userId, { active: true });

    const guard = (platformRoute: boolean, u: AuthUser) => {
      const g = new JwtAuthGuard({ getAllAndOverride: (k: string) => ({ isPlatform: platformRoute, platformCan: [] } as Record<string, unknown>)[k] } as any);
      jest.spyOn(Object.getPrototypeOf(JwtAuthGuard.prototype), 'canActivate').mockResolvedValueOnce(true);
      return g.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: u }) }), getHandler: () => 0, getClass: () => 0 } as any);
    };
    await expect(guard(true, { userId: user.id, tenantId: t.id, email: '' })).rejects.toThrow(ForbiddenException);
    await expect(guard(false, efe)).rejects.toThrow(ForbiddenException);
    await expect(guard(true, efe)).resolves.toBe(true);
    await expect(guard(false, await strategy.validate({ headers: { 'x-atlas-tenant': t.id } } as any, await carries({ sub: efe.userId, platform: true })))).resolves.toBe(true);
  });

  it('many wrong passwords at the same moment: five are looked at, then it is locked', async () => {
    const t = await bringIn();
    await join(t.email);
    const all = await Promise.all(Array.from({ length: 30 }, (_, i) => code(tenantAuth.login({ email: t.email, password: `Wrong2026pass${i}` }))));
    expect(all.filter((c) => c === 'INVALID_CREDENTIALS')).toHaveLength(5);
    expect(await code(tenantAuth.login({ email: t.email, password: 'Lagos2026secure' }))).toBe('TOO_MANY_ATTEMPTS');
  });

  it('a renewal works once, also when it is used many times at the same moment', async () => {
    const t = await bringIn();
    const { refreshToken } = await join(t.email);
    const all = await Promise.allSettled(Array.from({ length: 6 }, () => tenantAuth.refresh(refreshToken)));
    expect(all.filter((x) => x.status === 'fulfilled').length).toBeLessThanOrEqual(1);
  });

  it('a new password ends every older sign-in at once', async () => {
    const t = await bringIn();
    const { user, device } = await join(t.email);
    const old = await carries({ sub: user.id, tid: t.id });
    await expect(strategy.validate({ headers: {} } as any, old)).resolves.toBeDefined();
    await tenantAuth.changePassword({ email: t.email, currentPassword: 'Lagos2026secure', newPassword: 'Kano2026strong', device });
    await expect(strategy.validate({ headers: {} } as any, old)).rejects.toThrow();
  });

  it('sign-in help: unlock, a reset link by email, resend and cancel invitations', async () => {
    const t = await bringIn();
    const { user, device } = await join(t.email);
    await db.getRepository(User).update(user.id, { lockedUntil: new Date(Date.now() + 600_000) });
    expect((await tenants.people(t.id, { page: 1, limit: 25 })).data).toMatchObject([{ locked: true, isOwner: true, roles: 'Administrator' }]);
    await tenants.unlock(efe, t.id, user.id);
    await expect(tenantAuth.login({ email: t.email, password: 'Lagos2026secure', device })).resolves.toBeDefined();

    expect(await tenants.sendPasswordReset(efe, t.id, user.id)).toEqual({ emailSent: true });
    // The page it opens wears the look of the business.
    expect(emails.at(-1)!.html).toMatch(/reset-password\?token=[^"&]+&(amp|#38);b=[\w-]+"/);
    await tenantAuth.resetPassword({ token: tokenIn(emails.at(-1)!.html), newPassword: 'Kano2026strong' });
    const other = await bringIn();
    expect(await code(tenants.unlock(efe, other.id, user.id))).toBe('PERSON_NOT_FOUND');

    const inv = other.invitation;
    await tenants.resendInvitation(efe, other.id, inv.id);
    await tenants.revokeInvitation(efe, other.id, inv.id);
    expect((await tenants.people(other.id, { page: 1, limit: 25 })).invitations).toEqual([]);
  });

  it('list, search, overview and the activity log', async () => {
    const q = (x: Partial<ListTenantsQuery>) => tenants.list(Object.assign(new ListTenantsQuery(), x));
    const t = await bringIn({ name: 'Zuma 100% Haste' });
    expect((await q({ q: '100% h' })).data.map((r: any) => r.id)).toEqual([t.id]);
    expect((await q({ q: '%' })).total).toBe(1); // a % is just a character
    await join(t.email);
    expect((await q({ q: t.email })).total).toBe(1);
    expect((await q({ status: 'waiting' })).data.every((r: any) => r.people === 0)).toBe(true);
    await db.query(`UPDATE refresh_tokens SET created_at = now() - interval '40 days' WHERE tenant_id = $1`, [t.id]);
    expect((await q({ status: 'quiet' })).data.map((r: any) => r.id)).toEqual([t.id]);
    const plan = await catalog.createPlan(efe, { name: 'Ten riders', price: 1 });
    await tenants.changeSetup(efe, t.id, { planId: plan.id });
    expect((await q({ planId: plan.id, sort: 'name', limit: 100 })).data.map((r: any) => r.id)).toEqual([t.id]);

    const o = await tenants.overview();
    expect(o.active + o.quiet + o.waiting + o.suspended).toBe(o.total);
    expect(o.months).toHaveLength(6);
    expect(o.months.at(-1).tenants).toBe(o.newThisMonth);

    await tenants.enter(efe, t.id);
    await branches.create({ ...efe, tenantId: t.id }, { code: 'ABJ', name: 'Abuja' });
    const log = await activity.list({ page: 1, limit: 25, tenantId: t.id });
    expect(log.data.slice(0, 2)).toMatchObject([{ action: 'branch.created', kind: 'inside', admin: 'Efe Emmanuel', tenant: 'Zuma 100% Haste' }, { action: 'platform.entered', kind: 'visits' }]);
    expect(log.data.every((e: any) => !('details' in e))).toBe(true);
  });

  it('activity: says what changed by name, filters, and counts', async () => {
    const t = await bringIn({ name: 'Zobo 5% Riders' });
    const plan = await catalog.createPlan(efe, { name: 'Steady', currency: 'NGN', price: 1000 });
    await tenants.changeSetup(efe, t.id, { planId: plan.id, limits: { maxUsers: 9 } });
    await tenants.changeSetup(efe, t.id, { planId: null, limits: {} });
    const page = { page: 1, limit: 25 };
    const [out, into] = (await activity.list({ ...page, tenantId: t.id, kinds: ['businesses'] })).data as any[];
    expect(into.changes).toEqual(expect.arrayContaining([
      { label: 'Plan', from: 'No plan', to: 'Steady' }, { label: 'People limit', from: 'As its plan', to: '9' },
    ]));
    expect(out.changes).toEqual(expect.arrayContaining([{ label: 'Plan', from: 'Steady', to: 'No plan' }]));
    expect((await activity.list({ ...page, q: '5% ri' })).data.every((e: any) => e.tenant === 'Zobo 5% Riders')).toBe(true); // a % is just a character
    expect((await activity.list({ ...page, tenantId: t.id, until: '2020-01-01T00:00:00Z' })).total).toBe(0);
    const all = await activity.list({ ...page, tenantId: t.id });
    const sum = await activity.summary({ tenantId: t.id });
    expect(sum).toMatchObject({ total: all.total, businesses: 1, people: 1, tenant: 'Zobo 5% Riders', admins: [{ name: 'Efe Emmanuel', count: all.total }] });
    expect(Object.values(sum.kinds as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(all.total);
    const add = (l: any[]) => l.reduce((n, x) => n + x.count, 0);
    expect([add(sum.trend), add(sum.hours), add(sum.topBusinesses)]).toEqual([all.total, all.total, all.total]);
    const one = await activity.summary({ tenantId: t.id, kinds: ['visits'], since: new Date(Date.now() - 3 * 864e5).toISOString(), tz: 'Africa/Lagos' });
    expect(one).toMatchObject({ total: 0, interval: 'day' });
    expect(one.trend).toHaveLength(4); // the empty days are in
    expect(one.kinds.businesses).toBeGreaterThan(0); // the other kinds keep their counts
    expect((await activity.summary({ since: '2025-01-01T00:00:00Z' })).interval).toBe('month');
    expect((await activity.list({ ...page, tenantId: t.id, sort: 'oldest' })).data.map((e) => e.id)).toEqual(all.data.map((e) => e.id).reverse());

    const file = await activity.export(efe, { tenantId: t.id, format: 'csv' });
    const { rows } = parseCsv(file.buffer.toString('utf8'));
    expect(rows).toHaveLength(all.total);
    expect(rows[0]).toMatchObject({ who: 'Efe Emmanuel', what_happened: 'Efe Emmanuel changed what Zobo 5% Riders has', what_changed: expect.stringContaining('Plan: Steady to No plan') });
    expect((await parseXlsx((await activity.export(efe, { tenantId: t.id })).buffer)).rows).toHaveLength(all.total);
    expect((await activity.list({ ...page, adminId: efe.userId, limit: 1 })).data[0]).toMatchObject({ action: 'platform.activity_exported', changes: [{ label: 'Rows', to: String(all.total) }, { label: 'File', to: 'Excel' }] });
  });

  it('activity: puts each kind of record in words', () => {
    expect(changesOf('billing.payment_recorded', { amount: 43000, method: 'transfer', number: 'INV-1', currency: 'NGN', reference: 'GTB-1' })).toEqual([{ label: 'Amount', to: '₦43,000' }, { label: 'Paid by', to: 'Transfer' }, { label: 'Reference', to: 'GTB-1' }]);
    expect(changesOf('billing.invoice_changed', { before: { dueOn: '2026-12-31', total: 1 }, after: { dueOn: '2026-12-31', total: 2 } })).toEqual([{ label: 'Total', from: '1', to: '2' }]);
    expect(changesOf('billing.settings_changed', { changed: ['taxRate', 'accountNumber'], bankBefore: '', bankAfter: '0123456789' })).toEqual([{ label: 'Changed', to: 'Tax rate, Account number' }, { label: 'Account number', from: 'None', to: '0123456789' }]);
    expect(changesOf('platform.role_changed', { permissionsBefore: ['plans.view'], permissionsAfter: ['support.view'] })).toEqual([{ label: 'Permissions', added: ['View support requests'], removed: ['View plans'] }]);
    expect(changesOf('platform.tenant_suspended', { reason: 'Two months unpaid' })).toEqual([{ label: 'Why', to: 'Two months unpaid' }]);
    expect(changesOf('platform.entered', null)).toEqual([]);
  });
});
