/**
 * The platform admin's view of every business: bring one in, see how it is doing, change what it has,
 * suspend it, help its people sign in, and enter it.
 *
 * Rules:
 *  - Only the platform admin creates a business. Its first administrator is invited by email and becomes the owner.
 *  - Passwords are never seen or set here; people get a link.
 *  - Suspending locks everyone out at once and deletes nothing.
 *  - Every action is recorded.
 */
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, QueryFailedError } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { Unit } from '../products/entities/product.entity';
import { allowedIn, BusinessModel, findModule, modelNames, PACKS } from '../settings/catalog';
import { STARTER_UNITS } from '../products/units.catalog';
import { ADMIN_ROLE_NAME } from '../access/permissions.catalog';
import { AuthService } from '../auth/auth.service';
import { Tenant, TenantStatus } from '../auth/entities/tenant.entity';
import { User, UserStatus } from '../auth/entities/user.entity';
import { BranchesService } from '../branches/branches.service';
import { EmployeeErrors } from '../employees/employees.errors';
import { EmployeesService } from '../employees/employees.service';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { extraName, extrasOf } from '../settings/extras';
import { kindsNow } from '../settings/kinds';
import { SettingsService } from '../settings/settings.service';
import { CreateTenantDto, FirstAdminDto, ListTenantsQuery, PeopleQuery, SetupDto } from './dto/platform.dto';
import { Plan } from './entities/plan.entity';
import { CatalogStatus, SectorPack } from './entities/sector-pack.entity';
import { TenantSetup } from './entities/tenant-setup.entity';
import { resolveFeatures } from './features';
import { PlatformCatalogService } from './platform-catalog.service';
import { PlatformErrors } from './platform.errors';

const PG_UNIQUE_VIOLATION = '23505';

/**
 * One row per business. last_active comes from refresh tokens: a signed-in person's token is renewed as they work.
 * state: suspended | waiting (nobody has joined yet) | quiet (nobody for 30 days) | active
 */
const TENANTS = `
  SELECT x.*, CASE WHEN x.status = 'suspended' THEN 'suspended' WHEN x.people = 0 THEN 'waiting'
                   WHEN x."lastActive" IS NULL OR x."lastActive" < now() - interval '30 days' THEN 'quiet' ELSE 'active' END AS state
    FROM (
      SELECT t.id, t.name, t.country, t.status, t.created_at AS "createdAt", t.suspended_reason AS "suspendedReason", t.suspended_at AS "suspendedAt",
             o.brand_color AS "brandColor", o.logo_url AS "logoUrl",
             s.pack_ids AS "packIds", coalesce(s.models, '{}') AS models, s.plan_id AS "planId", l.name AS plan, l.currency, l.period,
             CASE WHEN s.limits ? 'price' THEN (s.limits->>'price')::float ELSE l.price::float END AS price,
             coalesce((SELECT json_agg(json_build_object('id', p.id, 'name', p.name, 'color', p.color) ORDER BY p.position) FROM sector_packs p WHERE p.id = ANY(s.pack_ids)), '[]') AS packs,
             coalesce(u.people, 0)::int AS people, a.at AS "lastActive"
        FROM tenants t
        LEFT JOIN organisation_settings o ON o.tenant_id = t.id
        LEFT JOIN tenant_setups s ON s.tenant_id = t.id
        LEFT JOIN plans l ON l.id = s.plan_id
        LEFT JOIN (SELECT tenant_id, count(*) AS people FROM users WHERE status <> 'deactivated' GROUP BY tenant_id) u ON u.tenant_id = t.id
        LEFT JOIN (SELECT tenant_id, max(created_at) AS at FROM refresh_tokens GROUP BY tenant_id) a ON a.tenant_id = t.id
    ) x`;

@Injectable()
export class PlatformTenantsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly catalog: PlatformCatalogService,
    private readonly settings: SettingsService,
    private readonly branches: BranchesService,
    private readonly access: AccessService,
    private readonly auth: AuthService,
    private readonly employees: EmployeesService,
    private readonly audit: AuditService,
  ) {}

  // ==================================================================== read

  async overview() {
    const [counts] = await this.db.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE "createdAt" >= date_trunc('month', now()))::int AS "newThisMonth",
              count(*) FILTER (WHERE state = 'active')::int AS active,
              count(*) FILTER (WHERE state = 'quiet')::int AS quiet,
              count(*) FILTER (WHERE state = 'waiting')::int AS waiting,
              count(*) FILTER (WHERE state = 'suspended')::int AS suspended,
              coalesce(sum(people), 0)::int AS people
         FROM (${TENANTS}) t`,
    );
    const newest = await this.db.query(`SELECT * FROM (${TENANTS}) t ORDER BY "createdAt" DESC LIMIT 5`);
    const months = await this.db.query(
      `SELECT to_char(m, 'YYYY-MM') AS month, (SELECT count(*) FROM tenants WHERE created_at >= m AND created_at < m + interval '1 month')::int AS tenants
         FROM generate_series(date_trunc('month', now()) - interval '5 months', date_trunc('month', now()), interval '1 month') m ORDER BY m`,
    );
    return { ...counts, newest, months };
  }

  async list(q: ListTenantsQuery) {
    const params: unknown[] = [];
    const where: string[] = [];
    const add = (sql: (p: string) => string, value: unknown) => {
      params.push(value);
      where.push(sql(`$${params.length}`));
    };
    if (q.q) add((p) => `(name ILIKE ${p} OR EXISTS (SELECT 1 FROM users u WHERE u.tenant_id = t.id AND (u.email ILIKE ${p} OR u.full_name ILIKE ${p})))`, like(q.q));
    if (q.status) add((p) => `state = ${p}`, q.status);
    if (q.packId) add((p) => `${p}::uuid = ANY("packIds")`, q.packId);
    if (q.kind) add((p) => `${p} = ANY(models)`, q.kind);
    if (q.planId) add((p) => `"planId" = ${p}::uuid`, q.planId);
    const from = `FROM (${TENANTS}) t ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
    const order = { newest: '"createdAt" DESC', name: 'lower(name)', activity: '"lastActive" DESC NULLS LAST' }[q.sort];
    const data = await this.db.query(`SELECT * ${from} ORDER BY ${order}, id LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, params);
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${from}`, params);
    return { data: data.map(named(await kindsNow(this.db))), total, page: q.page, limit: q.limit };
  }

  async get(id: string) {
    const [row] = await this.db.query(`SELECT * FROM (${TENANTS}) t WHERE id = $1`, [id]);
    if (!row) throw PlatformErrors.tenantNotFound();
    const setup = await this.setupOf(this.db.manager, id);
    const [owner] = await this.db.query(`SELECT id, full_name AS "fullName", email, phone FROM users WHERE tenant_id = $1 AND is_owner ORDER BY created_at LIMIT 1`, [id]);
    const { packs: _names, plan: _plan, ...use } = await this.settings.getPlan(id);
    const features = resolveFeatures(await this.catalog.choice(this.db.manager, setup));
    const { prices: extraPrices = {}, ...limits } = setup.limits;
    return { ...named(await kindsNow(this.db))(row), owner: owner ?? null, setup: { packIds: setup.packIds, models: setup.models, planId: setup.planId, features: setup.features, limits }, extraPrices, features, use };
  }

  // ================================================================== create

  async create(user: AuthUser, dto: CreateTenantDto) {
    // Everything that can be wrong is checked before the business exists.
    if (await this.db.getRepository(User).exists({ where: { email: dto.admin.email } })) throw EmployeeErrors.emailTaken(dto.admin.email);
    if (dto.admin.phone) this.settings.normalisePhone(dto.admin.phone, dto.country);
    await this.checkSetup(dto.setup);
    await this.checkTheme(dto);

    const tenant = await this.save(user, dto);
    await this.audit.record({ tenantId: tenant.id, actorUserId: user.userId, action: 'platform.tenant_created', entityType: 'tenant', entityId: tenant.id, details: { name: tenant.name } });
    const invitation = await this.inviteAdmin(user, tenant.id, dto.admin);
    return { id: tenant.id, name: tenant.name, invitation };
  }

  private async save(user: AuthUser, dto: CreateTenantDto, attempt = 1): Promise<Tenant> {
    const slug = await this.freeSlug(dto.name);
    try {
      return await this.db.transaction(async (m) => {
        const tenant = await m.save(Tenant, m.create(Tenant, { name: dto.name, slug, country: dto.country }));
        await this.settings.createDefaults(m, tenant.id, dto.country, dto.name); // e.g. NG -> NGN, Africa/Lagos
        if (dto.teamSize) await m.query(`UPDATE organisation_settings SET settings = settings || jsonb_build_object('teamSize', $2::text) WHERE tenant_id = $1`, [tenant.id, dto.teamSize]);
        const look = sent({ theme: dto.branding?.theme, brandColor: dto.branding?.brandColor, logoUrl: dto.branding?.logoUrl || undefined });
        if (Object.keys(look).length) await m.update(OrganisationSettings, { tenantId: tenant.id }, look);
        await this.branches.createDefault(m, tenant.id);
        await this.access.createAdministrator(m, tenant.id);
        await this.catalog.saveSetup(m, m.create(TenantSetup, { tenantId: tenant.id, ...setupFrom(dto.setup) }), user.userId);
        const on: { key: string }[] = await m.query('SELECT module_key AS key FROM tenant_modules WHERE tenant_id = $1 AND enabled', [tenant.id]);
        await this.access.createStarterRoles(m, tenant.id, on.map((x) => x.key));
        await m.save(Unit, STARTER_UNITS.map((u) => m.create(Unit, { ...u, tenantId: tenant.id })));
        return tenant;
      });
    } catch (err) {
      // Two businesses with the same name at the same moment: take the next free slug.
      if (err instanceof QueryFailedError && (err as any).driverError?.code === PG_UNIQUE_VIOLATION && attempt < 5) return this.save(user, dto, attempt + 1);
      throw err;
    }
  }

  /** "Chi Foods Ltd" -> "chi-foods-ltd", then "-2", "-3"... if already taken. */
  private async freeSlug(name: string) {
    const base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'business';
    let slug = base;
    for (let i = 2; await this.db.getRepository(Tenant).exists({ where: { slug } }); i++) slug = `${base}-${i}`;
    return slug;
  }

  /** The business's administrator, by invitation. The first to join becomes the owner. */
  async inviteAdmin(user: AuthUser, tenantId: string, dto: FirstAdminDto) {
    await this.tenant(tenantId);
    return this.employees.invite(inside(user, tenantId), { ...dto, access: { roles: [ADMIN_ROLE_NAME], branches: ['ALL'], owner: true } });
  }

  // ================================================================== change

  async changeSetup(user: AuthUser, id: string, dto: SetupDto) {
    await this.tenant(id);
    await this.db.transaction(async (m) => {
      const before = await this.setupOf(m, id, true);
      await this.checkSetup(dto, before);
      const after = m.create(TenantSetup, { tenantId: id, ...setupFrom(dto) });
      // On the same plan, an extra it keeps also keeps its price.
      const prices = Object.entries(before.limits.prices ?? {}).filter(([k]) => before.planId === after.planId && after.limits.extras?.includes(k));
      if (prices.length) after.limits.prices = Object.fromEntries(prices);
      await this.catalog.saveSetup(m, after, user.userId);
      const pick = ({ packIds, models, planId, features, limits }: TenantSetup) => ({ packIds, models, planId, features, limits });
      await this.audit.record({ tenantId: id, actorUserId: user.userId, action: 'platform.setup_changed', entityType: 'tenant', entityId: id, details: { before: pick(before), after: pick(after) } }, m);
    });
    return this.get(id);
  }

  async suspend(user: AuthUser, id: string, reason: string) {
    const t = await this.tenant(id);
    const done = await this.db.getRepository(Tenant).update({ id, status: TenantStatus.ACTIVE }, { status: TenantStatus.SUSPENDED, suspendedReason: reason, suspendedAt: new Date() });
    if (!done.affected) throw PlatformErrors.alreadySuspended(t.name);
    await this.record(user, id, 'platform.tenant_suspended', { reason });
    return this.get(id);
  }

  async reactivate(user: AuthUser, id: string) {
    const t = await this.tenant(id);
    const done = await this.db.getRepository(Tenant).update({ id, status: TenantStatus.SUSPENDED }, { status: TenantStatus.ACTIVE, suspendedReason: null, suspendedAt: null });
    if (!done.affected) throw PlatformErrors.notSuspended(t.name);
    await this.record(user, id, 'platform.tenant_reactivated');
    return this.get(id);
  }

  /** Recorded each time, so a business's log shows when someone from Atlas came in. */
  async enter(user: AuthUser, id: string) {
    const t = await this.tenant(id);
    await this.record(user, id, 'platform.entered');
    return { id: t.id, name: t.name };
  }

  // ============================================================ sign-in help

  async people(tenantId: string, q: PeopleQuery) {
    await this.tenant(tenantId);
    const params: unknown[] = [tenantId, q.q ? like(q.q) : null];
    const from = `FROM users u WHERE u.tenant_id = $1 AND ($2::text IS NULL OR u.full_name ILIKE $2 OR u.email ILIKE $2)`;
    const data = await this.db.query(
      `SELECT u.id, u.full_name AS "fullName", u.email, u.status, u.is_owner AS "isOwner", u.last_login_at AS "lastLoginAt", coalesce(u.locked_until > now(), false) AS locked,
              coalesce((SELECT string_agg(DISTINCT r.name, ', ') FROM role_assignments a JOIN roles r ON r.id = a.role_id WHERE a.tenant_id = u.tenant_id AND a.user_id = u.id), '') AS roles
         ${from} ORDER BY u.is_owner DESC, u.full_name, u.id LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`,
      params,
    );
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${from}`, params);
    const invitations = await this.db.query(
      `SELECT id, full_name AS "fullName", email, expires_at AS "expiresAt", expires_at <= now() AS expired FROM invitations WHERE tenant_id = $1 AND status = 'pending' ORDER BY created_at DESC LIMIT 50`,
      [tenantId],
    );
    return { data, total, page: q.page, limit: q.limit, invitations };
  }

  async sendPasswordReset(user: AuthUser, tenantId: string, personId: string) {
    const person = await this.person(tenantId, personId);
    if (person.status !== UserStatus.ACTIVE) throw PlatformErrors.personNotActive(person.fullName);
    return { emailSent: await this.auth.sendResetLink(person, user.userId) };
  }

  async unlock(user: AuthUser, tenantId: string, personId: string) {
    const person = await this.person(tenantId, personId);
    await this.db.getRepository(User).update({ id: person.id, tenantId }, { lockedUntil: null, failedLoginCount: 0 });
    await this.audit.record({ tenantId, actorUserId: user.userId, action: 'platform.person_unlocked', entityType: 'user', entityId: person.id, details: { name: person.fullName } });
    return { message: `${person.fullName} can sign in again.` };
  }

  resendInvitation(user: AuthUser, tenantId: string, id: string) {
    return this.employees.resendInvitation(inside(user, tenantId), id);
  }
  revokeInvitation(user: AuthUser, tenantId: string, id: string) {
    return this.employees.revokeInvitation(inside(user, tenantId), id);
  }

  // ================================================================= helpers

  private async tenant(id: string): Promise<Tenant> {
    const t = await this.db.getRepository(Tenant).findOneBy({ id });
    if (!t) throw PlatformErrors.tenantNotFound();
    return t;
  }

  private async person(tenantId: string, id: string): Promise<User> {
    const u = await this.db.getRepository(User).findOneBy({ id, tenantId });
    if (!u) throw PlatformErrors.personNotFound();
    return u;
  }

  async setupOf(m: EntityManager, tenantId: string, lock = false): Promise<TenantSetup> {
    const found = await m.findOne(TenantSetup, { where: { tenantId }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    return found ?? m.create(TenantSetup, { tenantId, packIds: [], models: [], planId: null, features: {}, limits: {} });
  }

  private async checkTheme(dto: CreateTenantDto) {
    if (!dto.branding?.theme) return;
    const plan = dto.setup.planId ? await this.db.getRepository(Plan).findOneBy({ id: dto.setup.planId }) : null;
    const themes = dto.setup.limits?.themes !== undefined ? dto.setup.limits.themes : plan?.themes;
    if (themes && ![...themes, ...extrasOf(dto.setup.limits?.extras, 'theme')].includes(dto.branding.theme)) throw PlatformErrors.themeNotInPlan();
  }

  /** Packs and plan must exist; a retired one may stay but can't be newly given. */
  private async checkSetup(dto: SetupDto, before?: TenantSetup) {
    const packs = dto.packIds.length ? await this.db.getRepository(SectorPack).findBy({ id: In(dto.packIds) }) : [];
    if (packs.length !== dto.packIds.length) throw PlatformErrors.packNotFound();
    // An add-on: by itself it would have nothing to look at.
    if (packs.length && packs.every((p) => p.key === 'analytics')) throw PlatformErrors.analyticsAlone();
    const models = dto.models?.length ? (await kindsNow(this.db)).filter((k) => dto.models!.includes(k.key)) : [];
    for (const model of models) {
      const pack = PACKS.find((p) => p.key === model.pack)!.name;
      if (!packs.some((p) => p.key === model.pack)) throw PlatformErrors.modelNeedsPack(model.name, pack);
      const missing = model.always.find((k) => dto.features?.[k] === false);
      if (missing) throw PlatformErrors.modelNeeds(model.name, findModule(missing)!.name);
    }
    // Packs from before the three have no key, and only a test still makes them.
    if (packs.length && packs.every((p) => p.key)) {
      const may = allowedIn(packs.map((p) => p.key));
      const asked = [...Object.keys(dto.features ?? {}).filter((k) => dto.features![k]), ...extrasOf(dto.limits?.extras, 'feature')];
      const foreign = asked.find((k) => !may.has(k));
      if (foreign) throw PlatformErrors.otherPack(findModule(foreign)?.name ?? foreign);
    }
    const retired = packs.find((p) => p.status === CatalogStatus.RETIRED && !before?.packIds.includes(p.id));
    if (retired) throw PlatformErrors.retired(retired.name);
    const plan = dto.planId ? await this.db.getRepository(Plan).findOneBy({ id: dto.planId }) : null;
    if (dto.planId && !plan) throw PlatformErrors.planNotFound();
    const had = before && before.planId === (dto.planId ?? null) ? (before.limits.extras ?? []) : [];
    const unpriced = dto.limits?.extras?.find((k) => plan?.addOns[k] === undefined && !had.includes(k));
    if (unpriced) throw PlatformErrors.extraNotOffered(extraName(unpriced, await kindsNow(this.db)));
    if (!plan) return;
    if (plan.status === CatalogStatus.RETIRED && before?.planId !== plan.id) throw PlatformErrors.retired(plan.name);
  }

  private record(user: AuthUser, tenantId: string, action: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId, actorUserId: user.userId, action, entityType: 'tenant', entityId: tenantId, details });
  }
}

const sent = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
/** Its kind of business as people call it. */
const named = (kinds: BusinessModel[]) => <T extends { models: string[] }>(row: T) => ({ ...row, modelNames: modelNames(row.models, kinds) });
const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const setupFrom = (dto: SetupDto) => ({ packIds: dto.packIds, models: dto.models ?? [], planId: dto.planId ?? null, features: dto.features ?? {}, limits: sent({ ...dto.limits }) });
/** The platform admin, acting inside this business. */
const inside = (user: AuthUser, tenantId: string): AuthUser => ({ ...user, tenantId });
