/**
 * The platform admin's view of every business: bring one in, see how it is doing, change what it has,
 * suspend it, help its people sign in, and enter it.
 *
 * Rules:
 *  - The platform admin brings a business in and its first administrator, invited by email, becomes the owner; or a company signs up
 *    by itself (modules/sign-up). Both are made by `make`, so they start the same.
 *  - Passwords are never seen or set here; people get a link.
 *  - Suspending locks everyone out at once and deletes nothing.
 *  - Every action is recorded.
 */
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { ADMIN_ROLE_NAME } from '../access/permissions.catalog';
import { AuthService } from '../auth/auth.service';
import { Tenant, TenantStatus } from '../auth/entities/tenant.entity';
import { User, UserStatus } from '../auth/entities/user.entity';
import { BranchesService } from '../branches/branches.service';
import { EmployeeErrors } from '../employees/employees.errors';
import { EmployeesService } from '../employees/employees.service';
import { OrganisationSettings, OWN_GOODS } from '../settings/entities/organisation-settings.entity';
import { SettingsService } from '../settings/settings.service';
import { CreateTenantDto, FirstAdminDto, ListTenantsQuery, PeopleQuery, SetupDto } from './dto/platform.dto';
import { CatalogStatus, Plan } from './entities/plan.entity';
import { TenantSetup } from './entities/tenant-setup.entity';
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
             s.trial_ends_on::text AS "trialEndsOn", b.next_invoice_on IS NOT NULL AS billed,
             s.plan_id AS "planId", l.name AS plan, l.currency, l.period,
             CASE WHEN s.limits ? 'price' THEN (s.limits->>'price')::float ELSE l.price::float END AS price,
             coalesce(u.people, 0)::int AS people, a.at AS "lastActive"
        FROM tenants t
        LEFT JOIN organisation_settings o ON o.tenant_id = t.id
        LEFT JOIN tenant_setups s ON s.tenant_id = t.id
        LEFT JOIN plans l ON l.id = s.plan_id
        LEFT JOIN billing_accounts b ON b.tenant_id = t.id
        LEFT JOIN (SELECT tenant_id, count(*) AS people FROM users WHERE status <> 'deactivated' GROUP BY tenant_id) u ON u.tenant_id = t.id
        LEFT JOIN (SELECT tenant_id, max(created_at) AS at FROM refresh_tokens GROUP BY tenant_id) a ON a.tenant_id = t.id
    ) x`;

@Injectable()
export class PlatformTenantsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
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
    if (q.planId) add((p) => `"planId" = ${p}::uuid`, q.planId);
    const from = `FROM (${TENANTS}) t ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
    const order = { newest: '"createdAt" DESC', name: 'lower(name)', activity: '"lastActive" DESC NULLS LAST' }[q.sort];
    const data = await this.db.query(`SELECT * ${from} ORDER BY ${order}, id LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, params);
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${from}`, params);
    return { data, total, page: q.page, limit: q.limit };
  }

  async get(id: string) {
    const [row] = await this.db.query(`SELECT * FROM (${TENANTS}) t WHERE id = $1`, [id]);
    if (!row) throw PlatformErrors.tenantNotFound();
    const setup = await this.setupOf(this.db.manager, id);
    const [owner] = await this.db.query(`SELECT id, full_name AS "fullName", email, phone FROM users WHERE tenant_id = $1 AND is_owner ORDER BY created_at LIMIT 1`, [id]);
    const { plan: _plan, ...use } = await this.settings.getPlan(id);
    return { ...row, owner: owner ?? null, setup: { planId: setup.planId, limits: setup.limits }, use };
  }

  // ================================================================== create

  async create(user: AuthUser, dto: CreateTenantDto) {
    // Everything that can be wrong is checked before the business exists.
    if (await this.db.getRepository(User).exists({ where: { email: dto.admin.email } })) throw EmployeeErrors.emailTaken(dto.admin.email);
    if (dto.admin.phone) this.settings.normalisePhone(dto.admin.phone, dto.country);
    await this.checkSetup(dto.setup);

    const tenant = await this.make(dto);
    await this.audit.record({ tenantId: tenant.id, actorUserId: user.userId, action: 'platform.tenant_created', entityType: 'tenant', entityId: tenant.id, details: { name: tenant.name } });
    const invitation = await this.inviteAdmin(user, tenant.id, dto.admin);
    return { id: tenant.id, name: tenant.name, invitation };
  }

  /**
   * The business with everything a new one starts with. `owner` runs in the same transaction and gives the user who runs it;
   * without one, somebody is invited afterwards.
   */
  async make(dto: Omit<CreateTenantDto, 'admin'> & { trialEndsOn?: string }, owner?: (m: EntityManager, tenantId: string) => Promise<string>, attempt = 1): Promise<Tenant> {
    const slug = await this.freeSlug(dto.name);
    try {
      return await this.db.transaction(async (m) => {
        const tenant = await m.save(Tenant, m.create(Tenant, { name: dto.name, slug, country: dto.country }));
        await this.settings.createDefaults(m, tenant.id, dto.country, dto.name); // e.g. NG -> NGN, Africa/Lagos
        if (dto.teamSize) await m.query(`UPDATE organisation_settings SET settings = settings || jsonb_build_object('teamSize', $2::text) WHERE tenant_id = $1`, [tenant.id, dto.teamSize]);
        if (dto.delivers === 'own') await m.query(`UPDATE organisation_settings SET settings = settings || $2::jsonb WHERE tenant_id = $1`, [tenant.id, JSON.stringify({ ...OWN_GOODS, feeFrom: 'receiver' })]);
        const look = sent({ brandColor: dto.branding?.brandColor, logoUrl: dto.branding?.logoUrl || undefined });
        if (Object.keys(look).length) await m.update(OrganisationSettings, { tenantId: tenant.id }, look);
        await this.branches.createDefault(m, tenant.id);
        await this.access.createAdministrator(m, tenant.id, await owner?.(m, tenant.id));
        await m.save(TenantSetup, m.create(TenantSetup, { tenantId: tenant.id, ...setupFrom(dto.setup), trialEndsOn: dto.trialEndsOn ?? null }));
        await this.access.createStarterRoles(m, tenant.id);
        return tenant;
      });
    } catch (err) {
      // Two businesses with the same name at the same moment: take the next free slug.
      if (err instanceof QueryFailedError && (err as any).driverError?.code === PG_UNIQUE_VIOLATION && (err as any).driverError?.table === 'tenants' && attempt < 5) return this.make(dto, owner, attempt + 1);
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
      const after = await m.save(TenantSetup, m.create(TenantSetup, { tenantId: id, ...setupFrom(dto) }));
      const pick = ({ planId, limits }: TenantSetup) => ({ planId, limits });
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
      `SELECT u.id, u.full_name AS "fullName", u.email, u.status, u.is_owner AS "isOwner", u.last_login_at AS "lastLoginAt", coalesce(u.locked_until > now(), false) AS locked, u.app_on_at IS NOT NULL AS app,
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

  /** They lost the phone with their authenticator app. */
  async appOff(user: AuthUser, tenantId: string, personId: string) {
    const person = await this.person(tenantId, personId);
    await this.auth.appOffFor(person, user.userId);
    return { message: `${person.fullName} gets codes by email again.` };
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
    return found ?? m.create(TenantSetup, { tenantId, planId: null, limits: {} });
  }

  /** The plan must exist; a retired one may stay but can't be newly given. */
  private async checkSetup(dto: SetupDto, before?: TenantSetup) {
    if (!dto.planId) return;
    const plan = await this.db.getRepository(Plan).findOneBy({ id: dto.planId });
    if (!plan) throw PlatformErrors.planNotFound();
    if (plan.status === CatalogStatus.RETIRED && before?.planId !== plan.id) throw PlatformErrors.retired(plan.name);
  }

  private record(user: AuthUser, tenantId: string, action: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId, actorUserId: user.userId, action, entityType: 'tenant', entityId: tenantId, details });
  }
}

const sent = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const setupFrom = (dto: SetupDto) => ({ planId: dto.planId ?? null, limits: sent({ ...dto.limits }) });
/** The platform admin, acting inside this business. */
const inside = (user: AuthUser, tenantId: string): AuthUser => ({ ...user, tenantId });
