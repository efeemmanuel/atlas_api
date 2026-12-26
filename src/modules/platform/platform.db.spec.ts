/** Platform admin against a real Postgres: sign-in, packs and plans, bringing in a business, limits, suspension and access. */
import { ForbiddenException, HttpException, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DataSource, EntitySchema } from 'typeorm';
import { AuditLog } from '../../common/audit/audit-log.entity';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { openTestDb } from '../../common/testing/test-db';
import { AccessService } from '../access/access.service';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { Unit } from '../products/entities/product.entity';
import { AuthService } from '../auth/auth.service';
import { PasswordResetToken } from '../auth/entities/password-reset-token.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { JwtStrategy } from '../auth/jwt.strategy';
import { BranchesService } from '../branches/branches.service';
import { Branch } from '../branches/entities/branch.entity';
import { EmployeesService } from '../employees/employees.service';
import { Invitation } from '../employees/entities/invitation.entity';
import { PACKS } from '../settings/catalog';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { TenantModule } from '../settings/entities/tenant-module.entity';
import { SettingsService } from '../settings/settings.service';
import { CreateTenantDto, ListTenantsQuery } from './dto/platform.dto';
import { ATLAS } from '../notices/notice.entity';
import { PackRequest } from './entities/pack-request.entity';
import { PackRequestsService } from './pack-requests.service';
import { Plan } from './entities/plan.entity';
import { PlatformAdmin } from './entities/platform-admin.entity';
import { PlatformRole } from './entities/platform-role.entity';
import { PlatformSession } from './entities/platform-session.entity';
import { SectorPack } from './entities/sector-pack.entity';
import { TenantSetup } from './entities/tenant-setup.entity';
import { PlatformAuthService } from './platform-auth.service';
import { PlatformCatalogService } from './platform-catalog.service';
import { parseCsv, parseXlsx } from '../../common/bulk/spreadsheet';
import { changesOf, PlatformActivityService } from './platform-activity.service';
import { PlatformTenantsService } from './platform-tenants.service';
import { stepNow, totpAt } from './totp';

/** Only what the counts read. */
const stub = (name: string) => new EntitySchema({ name, tableName: name, columns: { id: { type: 'uuid', primary: true, generated: 'uuid' }, tenant_id: { type: 'uuid' }, created_at: { type: 'timestamptz', createDate: true } } });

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
  let requests: PackRequestsService;
  const told: { tenantId: string; href: string }[] = [];

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    db = await openTestDb('atlas_test_platform', [PlatformAdmin, PlatformRole, PlatformSession, SectorPack, Plan, TenantSetup, PackRequest, Tenant, User, RefreshToken, PasswordResetToken, Role, RoleAssignment, Branch, Unit, Invitation, OrganisationSettings, TenantModule, AuditLog, stub('orders'), stub('shipments')]);
    const r = db.getRepository.bind(db);
    const config = { get: (k: string) => ({ BCRYPT_ROUNDS: 4, NODE_ENV: 'test', WEB_APP_URL: 'http://web' } as any)[k], getOrThrow: () => 'secret-for-tests' } as any;
    const jwt = new JwtService({ secret: 'secret-for-tests', signOptions: { expiresIn: '15m' } });
    const mail = { email: async (_t: string, to: string, _s: string, html: string) => (mailWorks && emails.push({ to, html }), { sent: mailWorks }) } as any;
    const audit = new AuditService(r(AuditLog));
    settings = new SettingsService(r(OrganisationSettings), r(TenantModule), r(Tenant), db, audit);
    access = new AccessService(r(Role), r(RoleAssignment), r(User), r(Branch), r(Tenant), settings, audit, r(PlatformAdmin));
    branches = new BranchesService(r(Branch), settings, audit);
    tenantAuth = new AuthService(r(User), r(Tenant), r(RefreshToken), r(PasswordResetToken), db, jwt, audit, config, mail, r(PlatformAdmin));
    employees = new EmployeesService(r(User), r(Invitation), r(Tenant), db, tenantAuth, settings, audit, config, access, mail);
    auth = new PlatformAuthService(r(PlatformAdmin), r(PlatformSession), jwt, config, audit);
    catalog = new PlatformCatalogService(r(SectorPack), r(Plan), db, settings, audit);
    tenants = new PlatformTenantsService(db, catalog, settings, branches, access, tenantAuth, employees, audit);
    activity = new PlatformActivityService(db, audit);
    requests = new PackRequestsService(db, tenants, catalog, access, { tell: async (tenantId: string, _ids: unknown, t: { href: string }) => void told.push({ tenantId, href: t.href }) } as any, audit);
    strategy = new JwtStrategy(config, r(User), r(Tenant), r(PlatformAdmin));
    await catalog.onModuleInit();

    const { email } = await auth.createOrReset('Efe@Atlas.example.com', 'Efe Emmanuel');
    const admin = await r(PlatformAdmin).findOneByOrFail({ email });
    efe = { userId: admin.id, tenantId: '', email, platform: true };
  });
  afterAll(() => db?.destroy());

  const pack = async (name: string) => (await catalog.listPacks()).find((p) => p.name === name)!;
  const on = async (id: string) => (await settings.listModules(id)).filter((m) => m.enabled).map((m) => m.key).sort();
  let n = 0;
  const bringIn = async (change: Partial<CreateTenantDto> = {}) => {
    n++;
    const dto = { name: `Business ${n}`, country: 'NG', setup: { packIds: [(await pack('Supply chain')).id] }, admin: { fullName: 'Ada Okafor', email: `ada${n}@business.example.com` }, ...change };
    return { ...(await tenants.create(efe, dto as CreateTenantDto)), email: dto.admin.email };
  };
  const tokenIn = (html: string) => decodeURIComponent(/token=([^"]+)"/.exec(html)![1]);
  const join = (email: string) => employees.acceptInvitation({ token: tokenIn(emails.filter((e) => e.to === email).at(-1)!.html), password: 'Lagos2026secure' });

  it('starts a business with roles that fit its packs, and the usual units', async () => {
    const names = async (id: string) => (await db.getRepository(Role).find({ where: { tenantId: id }, order: { name: 'ASC' } })).map((x) => x.name);
    const both = await bringIn({ setup: { packIds: [(await pack('Supply chain')).id, (await pack('Logistics')).id] } } as any);
    expect(await names(both.id)).toEqual(['Accounts', 'Administrator', 'Dispatcher', 'Internal control', 'Office', 'Storekeeper', 'Supervisor']);
    const logistics = await bringIn({ setup: { packIds: [(await pack('Logistics')).id] } } as any);
    expect(await names(logistics.id)).toEqual(['Accounts', 'Administrator', 'Dispatcher', 'Internal control']);
    expect(await db.getRepository(Unit).countBy({ tenantId: both.id })).toBe(5);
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

    it('a reset on the server gives a fresh start', async () => {
      const { password, reset } = await auth.createOrReset(email);
      expect(reset).toBe(true);
      expect((await auth.login({ email, password }) as any).setUp.key).not.toBe(secret);
    });
  });

  describe('bringing in a business', () => {
    it('sets it up from its packs, together, and the first person to join is the owner with every permission', async () => {
      const t = await bringIn({ setup: { packIds: [(await pack('Logistics')).id, (await pack('Supply chain')).id] }, branding: { brandColor: '#7c3aed' } });
      expect(t.invitation).toMatchObject({ emailSent: true });
      expect(t.invitation).not.toHaveProperty('link');
      expect(await on(t.id)).toEqual([...new Set([...PACKS[0].features, ...PACKS[1].features])].sort());
      expect((await settings.getOrganisation(t.id))).toMatchObject({ currency: 'NGN', brandColor: '#7c3aed', theme: 'glass' });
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
      expect(await code(bringIn({ setup: { packIds: ['00000000-0000-4000-8000-000000000000'] } }))).toBe('PACK_NOT_FOUND');
      expect(await db.getRepository(Tenant).count()).toBe(before + 1);
    });

    it('two with the same name at the same moment both get in', async () => {
      const made = await Promise.all([bringIn({ name: 'Eze Foods' }), bringIn({ name: 'Eze Foods' })]);
      const slugs = (await db.getRepository(Tenant).findBy(made.map((m) => ({ id: m.id })))).map((t) => t.slug).sort();
      expect(slugs).toEqual(['eze-foods', 'eze-foods-2']);
    });
  });

  describe('packs and plans', () => {
    it('changing a pack in use asks who gets it: everyone or only new businesses', async () => {
      const p = await db.getRepository(SectorPack).save({ name: 'Cold chain', features: ['products', 'locations', 'inventory'] });
      const a = await bringIn({ setup: { packIds: [p.id] } });
      expect(await code(catalog.updatePack(efe, p.id, { features: ['products', 'fleet'] }))).toBe('CHOOSE_WHO');
      await catalog.updatePack(efe, p.id, { name: 'Cold storage' }); // no feature changes: nothing to ask

      await catalog.updatePack(efe, p.id, { features: ['products', 'fleet'], applyTo: 'new' });
      expect(await on(a.id)).toEqual(['inventory', 'locations', 'products']);
      const b = await bringIn({ setup: { packIds: [p.id] } });
      expect(await on(b.id)).toEqual(['fleet', 'products']);

      await catalog.updatePack(efe, p.id, { features: ['customers'], applyTo: 'all' });
      expect(await on(b.id)).toEqual(['customers']);
    });

    it('a plan holds back features, and "only new" keeps the old price and limits', async () => {
      const plan = await catalog.createPlan(efe, { name: 'Growth', price: 50000, maxUsers: 5, features: ['fleet', 'shipments'] });
      const t = await bringIn({ setup: { packIds: [(await pack('Logistics')).id], planId: plan.id } });
      expect(await on(t.id)).toEqual(['fleet', 'shipments']);
      await catalog.updatePlan(efe, plan.id, { price: 80000, maxUsers: 3, features: null, applyTo: 'new' });
      expect(await tenants.get(t.id)).toMatchObject({ price: 50000, use: { maxUsers: 5 } });
      expect(await on(t.id)).toEqual(['fleet', 'shipments']);
      expect(await code(catalog.updatePlan(efe, plan.id, { currency: 'USD', applyTo: 'new' }))).toBe('COPY_INSTEAD');
      await catalog.updatePlan(efe, plan.id, { maxBranches: 2, applyTo: 'all' });
      expect(await tenants.get(t.id)).toMatchObject({ use: { maxBranches: 2, maxUsers: 5 } });
    });

    it('themes come with the plan, or are given to one business; a look it loses comes back with the plan', async () => {
      const plan = await catalog.createPlan(efe, { name: 'Starter', price: 20000, themes: ['glass', 'clean'] });
      const packIds = [(await pack('Supply chain')).id];
      expect(await code(bringIn({ setup: { packIds, planId: plan.id }, branding: { theme: 'tower' } }))).toBe('THEME_NOT_IN_PLAN');
      const t = await bringIn({ setup: { packIds, planId: plan.id }, branding: { theme: 'clean' } });
      const as = { ...efe, tenantId: t.id };
      const look = async () => {
        const allowed = await settings.themesFor(t.id);
        return settings.shown((await settings.getOrganisation(t.id)).theme, allowed);
      };
      expect(await settings.themesFor(t.id)).toEqual(['glass', 'clean']);
      expect(await code(settings.updateOrganisation(as, { theme: 'tower' }))).toBe('THEME_NOT_IN_PLAN');

      await tenants.changeSetup(efe, t.id, { packIds, planId: plan.id, limits: { themes: ['tower', 'glass'] } });
      await settings.updateOrganisation(as, { theme: 'tower' });
      expect(await look()).toBe('tower');
      await tenants.changeSetup(efe, t.id, { packIds, planId: plan.id });
      expect(await look()).toBe('glass');
      await settings.updateOrganisation(as, { theme: 'tower', animations: false }); // saving the rest of the page still works
      await catalog.updatePlan(efe, plan.id, { themes: null, applyTo: 'all' });
      expect(await look()).toBe('tower');

      await catalog.updatePlan(efe, plan.id, { themes: ['glass'], applyTo: 'new' });
      expect(await look()).toBe('tower'); // it keeps what it had
    });

    it('3D packs follow the plan like themes, and what a plan leaves out can be had as a priced extra', async () => {
      const plan = await catalog.createPlan(efe, { name: 'Looks', price: 10000, themes: ['glass'], scenePacks: ['city'], features: ['fleet', 'shipments'], addOns: { 'theme:tower': 5000, 'scene:night': 3000, 'feature:reports': 2000 } });
      const p = await db.getRepository(SectorPack).save({ name: 'Riders', features: ['fleet', 'shipments'] });
      const packIds = [p.id];
      const t = await bringIn({ setup: { packIds, planId: plan.id } });
      const as = { ...efe, tenantId: t.id };
      expect(await settings.scenePacksFor(t.id)).toEqual(['city']);
      expect(await code(settings.updateOrganisation(as, { scenePack: 'night' }))).toBe('SCENE_PACK_NOT_IN_PLAN');
      expect(await settings.offers(t.id)).toEqual({ currency: 'NGN', period: 'monthly', prices: { 'theme:tower': 5000, 'scene:night': 3000 } });

      expect(await code(tenants.changeSetup(efe, t.id, { packIds, planId: plan.id, limits: { extras: ['theme:midnight'] } }))).toBe('EXTRA_NOT_OFFERED');
      expect(await code(tenants.changeSetup(efe, t.id, { packIds, planId: null, limits: { extras: ['theme:tower'] } }))).toBe('EXTRA_NOT_OFFERED');
      const extras = ['theme:tower', 'scene:night', 'feature:reports'];
      await tenants.changeSetup(efe, t.id, { packIds, planId: plan.id, limits: { extras } });
      expect(await settings.themesFor(t.id)).toEqual(['glass', 'tower']);
      expect(await settings.scenePacksFor(t.id)).toEqual(['city', 'night']);
      expect(await on(t.id)).toEqual(['fleet', 'reports', 'shipments']);
      await settings.updateOrganisation(as, { scenePack: 'night' });

      // A new price for new businesses only, and one no longer offered: this business keeps both as they were.
      await catalog.updatePlan(efe, plan.id, { addOns: { 'theme:tower': 9000, 'feature:reports': 2000 }, applyTo: 'new' });
      expect(await tenants.get(t.id)).toMatchObject({ extraPrices: { 'theme:tower': 5000, 'scene:night': 3000 }, setup: { limits: { extras } } });
      await catalog.updatePlan(efe, plan.id, { addOns: { 'theme:tower': 9000, 'feature:reports': 2500 }, applyTo: 'all' });
      await tenants.changeSetup(efe, t.id, { packIds, planId: plan.id, limits: { extras: ['theme:tower', 'scene:night'] } });
      expect(await tenants.get(t.id)).toMatchObject({ extraPrices: { 'theme:tower': 5000, 'scene:night': 3000 } });
      expect(await on(t.id)).toEqual(['fleet', 'shipments']);
      await tenants.changeSetup(efe, t.id, { packIds, planId: plan.id, limits: {} });
      expect(await tenants.get(t.id)).toMatchObject({ extraPrices: {} });
      expect(await settings.scenePacksFor(t.id)).toEqual(['city']);
    });

    it('a plan in use cannot be deleted; a retired one cannot be newly given but stays where it is', async () => {
      const p = await catalog.createPlan(efe, { name: 'Haulage', price: 10, features: ['fleet'] });
      const packIds = [(await pack('Logistics')).id];
      const t = await bringIn({ setup: { packIds, planId: p.id } });
      expect(await code(catalog.deletePlan(efe, p.id))).toBe('IN_USE');
      await catalog.updatePlan(efe, p.id, { status: 'retired' as any });
      expect(await code(bringIn({ setup: { packIds, planId: p.id } }))).toBe('RETIRED');
      await tenants.changeSetup(efe, t.id, { packIds, planId: p.id, features: { reports: true } });
      expect(await on(t.id)).toEqual(['fleet', 'reports']);
      expect(await code(catalog.createPlan(efe, { name: 'HAULAGE', price: 1 }))).toBe('NAME_TAKEN');
    });

    it('analytics goes on top of another pack, never alone', async () => {
      const analytics = (await pack('Analytics')).id;
      expect(await code(bringIn({ setup: { packIds: [analytics] } }))).toBe('ANALYTICS_ALONE');
      const t = await bringIn({ setup: { packIds: [(await pack('Logistics')).id, analytics] } });
      expect(await on(t.id)).toEqual(expect.arrayContaining(['analytics', 'assistant', 'fleet']));
    });

    it('a business model gives its own features, and only what is ticked on top', async () => {
      const [logistics, supply] = [(await pack('Logistics')).id, (await pack('Supply chain')).id];
      const start = ['alerts', 'cash', 'customers', 'fleet', 'hires', 'invoices', 'reports', 'shipments', 'warnings'];
      const t = await bringIn({ setup: { packIds: [logistics], models: ['dispatch'] } });
      expect(await on(t.id)).toEqual(start);
      expect(await tenants.get(t.id)).toMatchObject({ models: ['dispatch'], modelNames: ['Dispatch company'], setup: { models: ['dispatch'] } });
      expect(await settings.getPlan(t.id)).toMatchObject({ models: ['Dispatch company'], packs: ['Logistics'] });

      await tenants.changeSetup(efe, t.id, { packIds: [logistics], models: ['dispatch'], features: { staff: true, invoices: false } });
      expect(await on(t.id)).toEqual([...start.filter((k) => k !== 'invoices'), 'staff'].sort());
      // Both kinds of work: the other pack comes whole beside the model.
      await tenants.changeSetup(efe, t.id, { packIds: [logistics, supply], models: ['dispatch'] });
      expect(await on(t.id)).toEqual([...new Set([...start, ...PACKS[1].features])].sort());
      await tenants.changeSetup(efe, t.id, { packIds: [logistics] });
      expect(await on(t.id)).toEqual([...PACKS[0].features].sort());
      expect((await activity.list({ page: 1, limit: 1, tenantId: t.id })).data[0]).toMatchObject({ changes: expect.arrayContaining([{ label: 'Kind of business', added: [], removed: ['Dispatch company'] }]) });

      expect(await code(bringIn({ setup: { packIds: [supply], models: ['dispatch'] } }))).toBe('MODEL_NEEDS_PACK');
      expect(await code(bringIn({ setup: { packIds: [logistics], models: ['dispatch'], features: { shipments: false } } }))).toBe('MODEL_NEEDS');
    });

    it('kinds of business side by side, in two packs or in one; each works without the other', async () => {
      const [logistics, supply] = [(await pack('Logistics')).id, (await pack('Supply chain')).id];
      const seller = ['alerts', 'customers', 'fleet', 'invoices', 'reports', 'shipments', 'warnings'], shop = ['alerts', 'customers', 'inventory', 'invoices', 'locations', 'orders', 'products', 'reports', 'warnings'];
      expect(await on((await bringIn({ setup: { packIds: [supply], models: ['own_logistics'] } })).id)).toEqual(seller); 
      const t = await bringIn({ setup: { packIds: [supply], models: ['small_business'] } });
      expect(await on(t.id)).toEqual(shop);
      await tenants.changeSetup(efe, t.id, { packIds: [supply], models: ['small_business', 'own_logistics'] });
      expect(await on(t.id)).toEqual([...new Set([...shop, ...seller])].sort());
      expect(await settings.getPlan(t.id)).toMatchObject({ models: ['Small business owner', 'Business with its own delivery'], packKeys: ['supply_chain'] });
      // Two in the same pack: the features of both, and what the second one always needs can't be unticked.
      await tenants.changeSetup(efe, t.id, { packIds: [logistics], models: ['haulage', 'dispatch'] });
      const both = await on(t.id);
      expect(both).toEqual(expect.arrayContaining([...seller, 'hires', 'cash', 'waybills', 'costs']));
      expect(both).not.toContain('orders');
      expect(await code(tenants.changeSetup(efe, t.id, { packIds: [logistics], models: ['haulage', 'dispatch'], features: { fleet: false } }))).toBe('MODEL_NEEDS');
    });

  it('nothing of another pack: not in the pack, not for one business, not from before', async () => {
      const [logistics, supply] = [await pack('Logistics'), await pack('Supply chain')];
      expect(await code(catalog.updatePack(efe, logistics.id, { features: [...logistics.features, 'products'], applyTo: 'all' }))).toBe('OTHER_PACK');
      expect(await code(bringIn({ setup: { packIds: [logistics.id], models: ['dispatch'], features: { inventory: true } } }))).toBe('OTHER_PACK');
      // As it was on a real one: ticked before this rule, in the pack and for one business.
      const [a, b, both] = [await bringIn({ setup: { packIds: [logistics.id] } }), await bringIn({ setup: { packIds: [logistics.id], models: ['dispatch'] } }), await bringIn({ setup: { packIds: [logistics.id, supply.id] } })];
      const [clean, all] = [await on(a.id), await on(both.id)];
      await db.query(`UPDATE sector_packs SET features = features || '{products,locations,inventory}' WHERE id = $1`, [logistics.id]);
      await db.query(`UPDATE tenant_setups SET features = '{"orders":true,"staff":true}' WHERE tenant_id = $1`, [b.id]);
      await db.query(`UPDATE tenant_modules SET enabled = true WHERE tenant_id = ANY($1) AND module_key IN ('products','locations','inventory','orders','staff')`, [[a.id, b.id]]);
      await catalog.onModuleInit();
      expect((await pack('Logistics')).features).toEqual(logistics.features);
      expect([await on(a.id), await on(both.id)]).toEqual([clean, all]);
      expect(await on(b.id)).toEqual(expect.arrayContaining(['staff', 'cash']));
      expect(await on(b.id)).not.toEqual(expect.arrayContaining(['orders']));
      expect((await db.query(`SELECT details FROM audit_logs WHERE tenant_id = $1 AND action = 'platform.packs_apart'`, [a.id]))[0].details.off).toEqual(expect.arrayContaining(['Products', 'Warehouses', 'Inventory']));
    });

    it('a kind of business gets its name, words and ticks from the Atlas team', async () => {
      const logistics = (await pack('Logistics')).id;
      const [t, own] = [await bringIn({ setup: { packIds: [logistics], models: ['dispatch'] } }), await bringIn({ setup: { packIds: [logistics], models: ['dispatch'], features: { cash: true, staff: false } } })];
      const kind = async () => (await catalog.models()).find((m) => m.key === 'dispatch')!;
      const [before, first] = [await on(t.id), await kind()];
      const ticked = first.usual.filter((k) => k !== 'cash').concat('staff');
      expect(first.tenants).toBeGreaterThanOrEqual(2);
      expect(await code(catalog.updateKind(efe, 'dispatch', { features: ticked }))).toBe('CHOOSE_WHO');
      expect(await code(catalog.updateKind(efe, 'dispatch', { features: [...ticked, 'waybills'] }))).toBe('NOT_FOR_KIND');
      expect(await code(catalog.updateKind(efe, 'dispatch', { name: 'haulage company' }))).toBe('NAME_TAKEN');
      expect(await code(catalog.updateKind(efe, 'shop', { name: 'Shop' }))).toBe('KIND_NOT_FOUND');

      // Only new ones: these two stay as they are.
      await catalog.updateKind(efe, 'dispatch', { name: 'Courier', features: ticked, applyTo: 'new' });
      expect(await on(t.id)).toEqual(before);
      expect(await on((await bringIn({ setup: { packIds: [logistics], models: ['dispatch'] } })).id)).toEqual([...before.filter((k) => k !== 'cash'), 'staff'].sort());
      expect((await tenants.get(t.id)).modelNames).toEqual(['Courier']);
      expect((await settings.getPlan(t.id)).models).toEqual(['Courier']);
      expect((await tenants.list({ page: 1, limit: 100, sort: 'name', kind: 'haulage' } as any)).data.map((x: any) => x.id)).not.toContain(t.id);

      // The words alone ask nobody. Back to the usual ticks for everybody, and what was ticked for one business by hand stays.
      await catalog.updateKind(efe, 'dispatch', { name: first.name, description: 'Brings parcels from door to door.' });
      expect(await kind()).toMatchObject({ name: first.name, description: 'Brings parcels from door to door.' });
      await catalog.updateKind(efe, 'dispatch', { features: first.usual.filter((k) => k !== 'cash'), applyTo: 'all' });
      expect(await on(own.id)).toContain('cash');
      await catalog.updateKind(efe, 'dispatch', { description: first.description, features: first.usual, applyTo: 'all' });
      expect((await kind()).features).toEqual(first.features);
      expect((await catalog.listPacks()).find((p) => p.id === logistics)).toHaveProperty('withoutKind');
    });

    it('a business with one kind, from before there could be more, keeps it', async () => {
      const t = await bringIn({ setup: { packIds: [(await pack('Logistics')).id] } });
      await db.query(`UPDATE tenant_setups SET model = 'dispatch' WHERE tenant_id = $1`, [t.id]);
      await catalog.onModuleInit();
      expect((await tenants.get(t.id)).setup.models).toEqual(['dispatch']);
    });

    it('asks for another pack; a yes adds it, its roles and its price, and touches nothing it had', async () => {
      const supply = (await pack('Supply chain')).id;
      const plan = await catalog.createPlan(efe, { name: 'Starter shop', price: 5000, features: ['products', 'locations', 'inventory', 'customers', 'orders', 'reports'], addOns: { 'pack:logistics': 3000 } } as any);
      const t = await bringIn({ setup: { packIds: [supply], models: ['small_business'], planId: plan.id } });
      const owner = await join(t.email);
      const [{ id: userId }] = await db.query('SELECT id FROM users WHERE email = $1', [t.email]);
      const amaka: AuthUser = { userId, tenantId: t.id, email: t.email };
      expect(owner).toBeTruthy();
      const before = await on(t.id);

      const { packs } = await requests.options(t.id);
      expect(packs.find((p) => p.key === 'supply_chain')).toMatchObject({ has: true });
      expect(packs.find((p) => p.key === 'logistics')).toMatchObject({ has: false, price: 3000, models: expect.arrayContaining([expect.objectContaining({ key: 'haulage', brings: expect.arrayContaining(['Shipments']) })]) });
      expect(await code(requests.ask(amaka, { pack: 'supply_chain' }))).toBe('HAS_ALREADY');
      expect(await code(requests.ask(amaka, { pack: 'logistics', model: 'small_business' }))).toBe('MODEL_NEEDS_PACK');
      const [r] = (await requests.ask(amaka, { pack: 'logistics', model: 'haulage', note: 'We bought a truck' })).data;
      expect(r).toMatchObject({ status: 'waiting', packName: 'Logistics', modelName: 'Haulage company', listed: 3000 });
      expect(await code(requests.ask(amaka, { pack: 'logistics', model: 'dispatch' }))).toBe('REQUEST_WAITING');
      expect(told.at(-1)).toMatchObject({ tenantId: ATLAS, href: `/platform/tenants/${t.id}` });
      expect(await on(t.id)).toEqual(before); // nothing before the yes

      await requests.approve(efe, r.id);
      expect(await on(t.id)).toEqual(expect.arrayContaining([...before, 'shipments'])); // its plan doesn't hold back what it pays for
      expect((await tenants.get(t.id)).setup).toMatchObject({ models: ['small_business', 'haulage'], limits: { extras: ['pack:logistics'] } });
      expect((await db.getRepository(Role).findBy({ tenantId: t.id })).filter((x) => x.name === 'Dispatcher')).toHaveLength(1);
      expect(await code(requests.approve(efe, r.id))).toBe('REQUEST_DECIDED');
      expect(told.at(-1)).toMatchObject({ tenantId: t.id });

      // Another kind of business in a pack it has: a price of its own, and its plan doesn't hold it back either.
      expect(await code(requests.ask(amaka, { pack: 'supply_chain', model: 'small_business' }))).toBe('HAS_ALREADY');
      const [more] = (await requests.ask(amaka, { pack: 'supply_chain', model: 'own_production' })).data;
      expect(more.listed).toBeNull();
      await requests.approve(efe, more.id, 2000);
      expect(await on(t.id)).toContain('production');
      expect((await tenants.get(t.id)).extraPrices).toEqual({ 'kind:own_production': 2000 });
      expect((await tenants.get(t.id)).setup).toMatchObject({ models: ['small_business', 'haulage', 'own_production'], limits: { extras: ['pack:logistics', 'kind:own_production'] } });

      // Another price than the plan's is kept; a no changes nothing.
      const [a] = (await requests.ask(amaka, { pack: 'analytics' })).data;
      await requests.approve(efe, a.id, 1500);
      expect((await tenants.get(t.id)).extraPrices).toEqual({ 'kind:own_production': 2000, 'pack:analytics': 1500 });
      const other = await bringIn({ setup: { packIds: [supply] } });
      const [no] = (await requests.ask({ ...amaka, tenantId: other.id }, { pack: 'logistics' })).data;
      await requests.refuse(efe, no.id, 'Let us talk about it first');
      expect((await requests.mine(other.id)).data[0]).toMatchObject({ status: 'refused', answer: 'Let us talk about it first' });
      expect(await on(other.id)).not.toContain('shipments');
    });

    it('routes became a feature of its own: whoever had shipments keeps them, once', async () => {
      const [had, never] = [await bringIn({ setup: { packIds: [(await pack('Logistics')).id] } }), await bringIn()];
      const own = await bringIn({ setup: { packIds: [], features: { shipments: true } } });
      const plan = await catalog.createPlan(efe, { name: 'Before routes', price: 1, features: ['fleet', 'shipments'] });
      const rows = () => db.query(`SELECT count(*)::int AS n FROM tenant_modules WHERE module_key = 'routes' AND enabled`).then((r) => r[0].n);
      await db.query(`DELETE FROM tenant_modules WHERE module_key = 'routes'`);
      await db.query(`UPDATE sector_packs SET features = array_remove(features, 'routes')`);
      await catalog.onModuleInit();
      expect([(await on(had.id)).includes('routes'), (await on(own.id)).includes('routes'), (await on(never.id)).includes('routes')]).toEqual([true, true, false]);
      expect((await tenants.get(own.id)).setup.features).toEqual({ shipments: true, routes: true }); // and still after the next change
      expect((await catalog.listPlans()).find((p) => p.id === plan.id)!.features).toEqual(['fleet', 'shipments', 'routes']);
      expect((await pack('Logistics')).features).toContain('routes');
      const n = await rows();
      await db.query(`UPDATE sector_packs SET features = array_remove(features, 'routes')`); // the Atlas team takes it out later
      await catalog.onModuleInit();
      expect([await rows(), (await pack('Logistics')).features.includes('routes')]).toEqual([n, false]);
      await db.query(`UPDATE sector_packs SET features = array_append(features, 'routes') WHERE key = 'logistics'`);
    });

    it('every other pack goes, and its businesses move to the three', async () => {
      const save = (name: string, features: string[]) => db.getRepository(SectorPack).save({ name, features });
      const [transport, cold, odd] = [await save('Transport company', ['fleet', 'reports']), await save('Frozen goods', ['products', 'inventory', 'fleet', 'reports']), await save('Only customers', ['customers'])];
      const plan = await catalog.createPlan(efe, { name: 'Old plan', price: 1, features: ['fleet', 'shipments', 'reports', 'analytics'] });
      const [a, b, c, own] = [await bringIn({ setup: { packIds: [transport.id], planId: plan.id } }), await bringIn({ setup: { packIds: [cold.id] } }), await bringIn({ setup: { packIds: [odd.id] } }), await bringIn({ setup: { packIds: [], features: { orders: true } } })];
      const had = await on(own.id);
      await catalog.onModuleInit();

      expect((await catalog.listPacks()).map((p) => p.key)).toEqual(['logistics', 'supply_chain', 'analytics']);
      const packsOf = async (t: { id: string }) => (await tenants.get(t.id)).packs.map((p: any) => p.name);
      expect(await packsOf(a)).toEqual(['Logistics', 'Analytics']);
      expect(await on(a.id)).toEqual(['analytics', 'fleet', 'reports', 'shipments']); // what its plan allows
      expect(await packsOf(b)).toEqual(['Logistics', 'Supply chain', 'Analytics']);
      expect(await packsOf(c)).toEqual([]);
      expect(await on(c.id)).toEqual(['customers']); // fits none of the three: keeps what it had
      expect(await on(own.id)).toEqual(had);

      const after = await db.getRepository(TenantSetup).find({ order: { tenantId: 'ASC' } });
      await catalog.onModuleInit(); // as on every start: nothing left to do
      expect(await db.getRepository(TenantSetup).find({ order: { tenantId: 'ASC' } })).toEqual(after);
    });

    it('the first start with the three packs gives everybody the parts that were split off', async () => {
      const own = await bringIn({ setup: { packIds: [], features: { reports: true, orders: true } } });
      const kept = await on(own.id);
      const setups = await db.getRepository(TenantSetup).find();
      const three = await catalog.listPacks();
      await db.query(`UPDATE sector_packs SET key = NULL, name = name || ' before'`);
      await db.query(`DELETE FROM tenant_modules WHERE module_key IN ('analytics','assistant','warnings','plans')`);
      await catalog.onModuleInit();
      expect((await catalog.listPacks()).map((p) => p.name)).toEqual(['Logistics', 'Supply chain', 'Analytics']);
      expect(await on(own.id)).toEqual([...new Set([...kept, 'analytics', 'assistant', 'plans', 'warnings'])].sort());
      expect((await tenants.list(Object.assign(new ListTenantsQuery(), { limit: 100 }))).data.filter((t: any) => t.packIds.length).length).toBe(setups.filter((x) => x.packIds.length).length);
      expect(three).toHaveLength(3);
    });

    it('a business from before packs existed keeps exactly what it had', async () => {
      const t = await bringIn();
      await db.getRepository(TenantSetup).delete({ tenantId: t.id });
      await db.transaction((m) => settings.setModules(m, t.id, ['fleet', 'shipments', 'products'], null));
      await catalog.onModuleInit();
      const { setup } = await tenants.get(t.id);
      expect(setup.packIds).toEqual([(await pack('Logistics')).id, (await pack('Supply chain')).id]);
      await tenants.changeSetup(efe, t.id, setup); // worked out again from the setup: the same
      expect(await on(t.id)).toEqual(['fleet', 'products', 'shipments']);
    });
  });

  it('limits: people and branches stop at what the business may have', async () => {
    const t = await bringIn({ setup: { packIds: [], limits: { maxUsers: 2, maxBranches: 1 } } });
    const { user } = await join(t.email);
    const ada: AuthUser = { userId: user.id, tenantId: t.id, email: user.email };
    await employees.invite(ada, { fullName: 'Tunde Bello', email: 'tunde@limits.example.com' });
    expect(await code(employees.invite(ada, { fullName: 'Kemi Ade', email: 'kemi@limits.example.com' }))).toBe('LIMIT_REACHED');
    expect(await code(employees.create(ada, { fullName: 'Kemi Ade', email: 'kemi@limits.example.com' }))).toBe('LIMIT_REACHED');
    await join('tunde@limits.example.com'); // the invitation already held the place
    expect(await code(branches.create(ada, { code: 'KAN', name: 'Kano' }))).toBe('LIMIT_REACHED');
    await tenants.changeSetup(efe, t.id, { packIds: [], limits: { maxBranches: null } });
    await expect(branches.create(ada, { code: 'KAN', name: 'Kano' })).resolves.toBeDefined();
  });

  it('suspending locks people out at once, a platform admin can still go in, and reactivating restores it', async () => {
    const t = await bringIn();
    const { user } = await join(t.email);
    const asUser = () => strategy.validate({ headers: {} } as any, { sub: user.id, tid: t.id });
    await expect(asUser()).resolves.toMatchObject({ tenantId: t.id });
    await tenants.suspend(efe, t.id, 'Two months unpaid');
    await expect(asUser()).rejects.toThrow();
    expect(await code(tenantAuth.login({ email: t.email, password: 'Lagos2026secure' }))).toBe('TENANT_SUSPENDED');
    expect(await code(tenants.suspend(efe, t.id, 'again'))).toBe('ALREADY_SUSPENDED');
    await expect(strategy.validate({ headers: { 'x-atlas-tenant': t.id } } as any, { sub: efe.userId, platform: true })).resolves.toMatchObject({ tenantId: t.id, platform: true });
    expect(await tenants.reactivate(efe, t.id)).toMatchObject({ state: 'active', suspendedReason: null });
    await expect(asUser()).resolves.toBeDefined();
  });

  it('access: everything inside a business for a platform admin, nothing platform for its people', async () => {
    const t = await bringIn();
    const { user } = await join(t.email);
    expect((await access.getAccess(t.id, efe.userId)).get('employees.invite')).toBe('all');
    // A business user can't pick another business with the header.
    const other = await bringIn();
    expect(await strategy.validate({ headers: { 'x-atlas-tenant': other.id } } as any, { sub: user.id, tid: t.id })).toMatchObject({ tenantId: t.id });
    await expect(strategy.validate({ headers: { 'x-atlas-tenant': "x' OR 1=1" } } as any, { sub: efe.userId, platform: true })).rejects.toThrow();
    // Someone who isn't a platform admin can't claim to be one, and a switched-off admin is out at once.
    await expect(strategy.validate({ headers: {} } as any, { sub: user.id, platform: true })).rejects.toThrow();
    await db.getRepository(PlatformAdmin).update(efe.userId, { active: false });
    await expect(strategy.validate({ headers: {} } as any, { sub: efe.userId, platform: true })).rejects.toThrow();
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
    await expect(guard(false, await strategy.validate({ headers: { 'x-atlas-tenant': t.id } } as any, { sub: efe.userId, platform: true }))).resolves.toBe(true);
  });

  it('sign-in help: unlock, a reset link by email, resend and cancel invitations', async () => {
    const t = await bringIn();
    const { user } = await join(t.email);
    await db.getRepository(User).update(user.id, { lockedUntil: new Date(Date.now() + 600_000) });
    expect((await tenants.people(t.id, { page: 1, limit: 25 })).data).toMatchObject([{ locked: true, isOwner: true, roles: 'Administrator' }]);
    await tenants.unlock(efe, t.id, user.id);
    await expect(tenantAuth.login({ email: t.email, password: 'Lagos2026secure' })).resolves.toBeDefined();

    expect(await tenants.sendPasswordReset(efe, t.id, user.id)).toEqual({ emailSent: true });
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
    const t = await bringIn({ name: 'Zuma 100% Haulage' });
    expect((await q({ q: '100% h' })).data.map((r: any) => r.id)).toEqual([t.id]);
    expect((await q({ q: '%' })).total).toBe(1); // a % is just a character
    await join(t.email);
    expect((await q({ q: t.email })).total).toBe(1);
    expect((await q({ status: 'waiting' })).data.every((r: any) => r.people === 0)).toBe(true);
    await db.query(`UPDATE refresh_tokens SET created_at = now() - interval '40 days' WHERE tenant_id = $1`, [t.id]);
    expect((await q({ status: 'quiet' })).data.map((r: any) => r.id)).toEqual([t.id]);
    const byPack = await q({ packId: (await pack('Supply chain')).id, sort: 'name', limit: 100 });
    expect(byPack.total).toBe((await pack('Supply chain')).tenants);

    const o = await tenants.overview();
    expect(o.active + o.quiet + o.waiting + o.suspended).toBe(o.total);
    expect(o.months).toHaveLength(6);
    expect(o.months.at(-1).tenants).toBe(o.newThisMonth);

    await tenants.enter(efe, t.id);
    await branches.create({ ...efe, tenantId: t.id }, { code: 'ABJ', name: 'Abuja' });
    const log = await activity.list({ page: 1, limit: 25, tenantId: t.id });
    expect(log.data.slice(0, 2)).toMatchObject([{ action: 'branch.created', kind: 'inside', admin: 'Efe Emmanuel', tenant: 'Zuma 100% Haulage' }, { action: 'platform.entered', kind: 'visits' }]);
    expect(log.data.every((e: any) => !('details' in e))).toBe(true);
  });

  it('activity: says what changed by name, filters, and counts', async () => {
    const t = await bringIn({ name: 'Zobo 5% Drinks' });
    const [food, plan] = [await pack('Supply chain'), await catalog.createPlan(efe, { name: 'Steady', currency: 'NGN', price: 1000 } as any)];
    await tenants.changeSetup(efe, t.id, { packIds: [food.id], planId: plan.id, features: {}, limits: { maxUsers: 9, themes: null } } as any);
    await tenants.changeSetup(efe, t.id, { packIds: [], planId: null, features: {}, limits: {} } as any);
    const page = { page: 1, limit: 25 };
    const [out, into] = (await activity.list({ ...page, tenantId: t.id, kinds: ['businesses'] })).data as any[];
    expect(into.changes).toEqual(expect.arrayContaining([
      { label: 'Plan', from: 'No plan', to: 'Steady' }, { label: 'People limit', from: 'As its plan', to: '9' }, { label: 'Themes', from: 'As its plan', to: 'All' },
    ]));
    expect(out.changes).toEqual(expect.arrayContaining([{ label: 'Sector packs', added: [], removed: ['Supply chain'] }, { label: 'Plan', from: 'Steady', to: 'No plan' }]));
    expect((await activity.list({ ...page, q: '5% dr' })).data.every((e: any) => e.tenant === 'Zobo 5% Drinks')).toBe(true); // a % is just a character
    expect((await activity.list({ ...page, tenantId: t.id, until: '2020-01-01T00:00:00Z' })).total).toBe(0);
    const all = await activity.list({ ...page, tenantId: t.id });
    const sum = await activity.summary({ tenantId: t.id });
    expect(sum).toMatchObject({ total: all.total, businesses: 1, people: 1, tenant: 'Zobo 5% Drinks', admins: [{ name: 'Efe Emmanuel', count: all.total }] });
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
    expect(rows[0]).toMatchObject({ who: 'Efe Emmanuel', what_happened: 'Efe Emmanuel changed what Zobo 5% Drinks has', what_changed: expect.stringContaining('Plan: Steady to No plan') });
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
