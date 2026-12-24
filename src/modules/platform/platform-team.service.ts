/**
 * The people who run Atlas and their roles.
 *
 * Nobody can reach further than they already do: you give only roles whose permissions you all hold, and you change only
 * people and roles that can do no more than you. (Resetting someone's sign-in is taking over their account.)
 * Your own roles and account are for someone else to change, so there is always a Super admin left.
 */
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource, In, QueryFailedError } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { CreateMemberDto, CreatePlatformRoleDto, UpdateMemberDto, UpdatePlatformRoleDto } from './dto/team.dto';
import { PlatformAdmin } from './entities/platform-admin.entity';
import { PlatformRole } from './entities/platform-role.entity';
import { allowed, platformAccess, PlatformAccess } from './platform-access';
import { PlatformAuthService } from './platform-auth.service';
import { PLATFORM_KEYS, PLATFORM_PERMISSIONS, PLATFORM_PERMISSIONS_VERSION, platformLevel, withNeeds } from './platform-permissions';
import { PlatformErrors } from './platform.errors';

@Injectable()
export class PlatformTeamService implements OnModuleInit {
  private readonly logger = new Logger(PlatformTeamService.name);

  constructor(
    private readonly db: DataSource,
    private readonly auth: PlatformAuthService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit() {
    try {
      await this.auth.ensureRoles();
    } catch (err) {
      this.logger.error(`Platform roles could not be prepared: ${err}`);
    }
  }

  // ================================================================== people

  async list(q?: string) {
    const word = q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null;
    const rows = await this.db.getRepository(PlatformAdmin).createQueryBuilder('a').where(':word::text IS NULL OR a.full_name ILIKE :word OR a.email ILIKE :word', { word }).orderBy('a.active', 'DESC').addOrderBy('a.full_name').getMany();
    const roles = await this.roleMap();
    return rows.map((a) => this.present(a, roles));
  }

  async get(id: string) {
    return this.present(await this.member(id), await this.roleMap());
  }

  /** The temporary password is in the answer once and never again. */
  async add(user: AuthUser, dto: CreateMemberDto) {
    const roles = await this.givable(await this.me(user), dto.roleIds);
    if (await this.db.getRepository(PlatformAdmin).existsBy({ email: dto.email })) throw PlatformErrors.emailTaken(dto.email);
    let made: { admin: PlatformAdmin; password: string };
    try {
      made = await this.auth.make(dto.email, dto.fullName, roles.map((r) => r.id));
    } catch (e) {
      if (isUnique(e)) throw PlatformErrors.emailTaken(dto.email);
      throw e;
    }
    await this.record(user, 'platform.member_added', made.admin.id, { name: dto.fullName, roles: roles.map((r) => r.name) });
    return { id: made.admin.id, fullName: dto.fullName, email: dto.email, password: made.password };
  }

  async update(user: AuthUser, id: string, dto: UpdateMemberDto) {
    const target = await this.reachable(user, id, dto.roleIds !== undefined);
    const roleNames = async (ids: string[]) => (await this.db.getRepository(PlatformRole).findBy({ id: In(ids) })).map((r) => r.name).sort();
    if (dto.roleIds) {
      const mine = await this.me(user);
      await this.givable(mine, dto.roleIds);
      const before = await roleNames(target.roleIds);
      await this.db.getRepository(PlatformAdmin).update(id, { roleIds: dto.roleIds });
      await this.record(user, 'platform.member_roles_changed', id, { name: target.fullName, before, after: await roleNames(dto.roleIds) });
    }
    if (dto.fullName && dto.fullName !== target.fullName) {
      await this.db.getRepository(PlatformAdmin).update(id, { fullName: dto.fullName });
      await this.record(user, 'platform.member_renamed', id, { name: dto.fullName, before: target.fullName });
    }
    return this.get(id);
  }

  async setActive(user: AuthUser, id: string, active: boolean) {
    const target = await this.reachable(user, id, true);
    if (target.active !== active) {
      await this.db.getRepository(PlatformAdmin).update(id, { active });
      if (!active) await this.auth.signOutEverywhere(id);
      await this.record(user, active ? 'platform.member_turned_on' : 'platform.member_turned_off', id, { name: target.fullName });
    }
    return this.get(id);
  }

  /** For a lost password or phone: a new temporary password, and the authenticator app is set up again. */
  async reset(user: AuthUser, id: string) {
    const target = await this.reachable(user, id, true);
    const password = await this.auth.resetSignIn(id);
    await this.record(user, 'platform.member_reset', id, { name: target.fullName });
    return { id, fullName: target.fullName, email: target.email, password };
  }

  // =================================================================== roles

  permissions() {
    const areas = [...new Set(PLATFORM_PERMISSIONS.map((p) => p.area))];
    return areas.map((area) => ({ area, permissions: PLATFORM_PERMISSIONS.filter((p) => p.area === area).map(({ key, name, description }) => ({ key, name, description, level: platformLevel(key), needs: withNeeds([key]).filter((k) => k !== key) })) }));
  }

  async roles() {
    const roles = await this.db.getRepository(PlatformRole).find({ order: { isSystem: 'DESC', name: 'ASC' } });
    const counts: { id: string; n: number }[] = await this.db.query('SELECT r AS id, count(*)::int AS n FROM platform_admins, unnest(role_ids) r GROUP BY r');
    return roles.map((r) => ({ ...r, permissions: r.isSystem ? PLATFORM_KEYS : r.permissions, userCount: counts.find((c) => c.id === r.id)?.n ?? 0 }));
  }

  async role(id: string) {
    const r = (await this.roles()).find((x) => x.id === id);
    if (!r) throw PlatformErrors.roleNotFound();
    return r;
  }

  async createRole(user: AuthUser, dto: CreatePlatformRoleDto) {
    const permissions = await this.tickable(user, dto.permissions);
    const saved = await this.saveRole(this.db.getRepository(PlatformRole).create({ name: dto.name, description: dto.description || null, permissions, permissionsVersion: PLATFORM_PERMISSIONS_VERSION }));
    await this.record(user, 'platform.role_created', saved.id, { name: saved.name, permissions }, 'platform_role');
    return this.role(saved.id);
  }

  async updateRole(user: AuthUser, id: string, dto: UpdatePlatformRoleDto) {
    const role = await this.ownRole(user, id);
    const before = role.permissions;
    if (dto.name !== undefined) role.name = dto.name;
    if (dto.description !== undefined) role.description = dto.description || null;
    if (dto.permissions) role.permissions = await this.tickable(user, dto.permissions);
    await this.saveRole(role);
    await this.record(user, 'platform.role_changed', id, { name: role.name, permissionsBefore: before, permissionsAfter: role.permissions }, 'platform_role');
    return this.role(id);
  }

  async deleteRole(user: AuthUser, id: string) {
    const role = await this.ownRole(user, id);
    const { userCount } = await this.role(id);
    if (userCount) throw PlatformErrors.roleInUse(role.name, userCount);
    await this.db.getRepository(PlatformRole).delete(id);
    await this.record(user, 'platform.role_deleted', id, { name: role.name, permissions: role.permissions }, 'platform_role');
    return { message: `${role.name} deleted.` };
  }

  // ================================================================= helpers

  private async me(user: AuthUser): Promise<PlatformAccess> {
    return (await platformAccess(this.db.manager, user.userId))!;
  }

  private async member(id: string) {
    const a = await this.db.getRepository(PlatformAdmin).findOneBy({ id });
    if (!a) throw PlatformErrors.memberNotFound();
    return a;
  }

  /** The person, if this user may change them. */
  private async reachable(user: AuthUser, id: string, notSelf: boolean) {
    const target = await this.member(id);
    if (id === user.userId) {
      if (notSelf) throw PlatformErrors.notYourself();
      return target;
    }
    const mine = await this.me(user);
    const theirs = allowed(target.roleIds.length ? await this.db.getRepository(PlatformRole).findBy({ id: In(target.roleIds) }) : []);
    if (beyond(mine, theirs)) throw PlatformErrors.aboveYou(target.fullName);
    return target;
  }

  /** The chosen roles, if this user may give them. */
  private async givable(mine: PlatformAccess, ids: string[]) {
    const roles = await this.db.getRepository(PlatformRole).findBy({ id: In(ids) });
    if (roles.length !== ids.length) throw PlatformErrors.roleNotFound();
    if (roles.some((r) => r.isSystem) && !mine.isSuper) throw PlatformErrors.aboveYou('A Super admin');
    const extra = allowed(roles).can.find((k) => !mine.can.includes(k));
    if (extra) throw PlatformErrors.beyondYou(extra);
    return roles;
  }

  private async ownRole(user: AuthUser, id: string) {
    const role = await this.db.getRepository(PlatformRole).findOneBy({ id });
    if (!role) throw PlatformErrors.roleNotFound();
    if (role.isSystem) throw PlatformErrors.roleIsSystem();
    if (beyond(await this.me(user), allowed([role]))) throw PlatformErrors.aboveYou(`People with the ${role.name} role`);
    return role;
  }

  private async tickable(user: AuthUser, keys: string[]) {
    const unknown = keys.find((k) => !PLATFORM_KEYS.includes(k));
    if (unknown) throw PlatformErrors.permissionUnknown(unknown);
    const all = withNeeds(keys);
    const { can } = await this.me(user);
    const extra = all.find((k) => !can.includes(k));
    if (extra) throw PlatformErrors.beyondYou(extra);
    return all;
  }

  private async saveRole(role: PlatformRole) {
    const taken = await this.db.query('SELECT 1 FROM platform_roles WHERE lower(name) = lower($1) AND ($2::uuid IS NULL OR id <> $2)', [role.name, role.id ?? null]);
    if (taken.length) throw PlatformErrors.nameTaken(role.name);
    return this.db.getRepository(PlatformRole).save(role).catch((e) => {
      throw isUnique(e) ? PlatformErrors.nameTaken(role.name) : e;
    });
  }

  private async roleMap() {
    return new Map((await this.db.getRepository(PlatformRole).find()).map((r) => [r.id, r]));
  }

  private present(a: PlatformAdmin, roles: Map<string, PlatformRole>) {
    return {
      id: a.id,
      fullName: a.fullName,
      email: a.email,
      active: a.active,
      /** Has not signed in for the first time yet. */
      waiting: !a.totpConfirmedAt,
      locked: !!a.lockedUntil && a.lockedUntil > new Date(),
      lastLoginAt: a.lastLoginAt,
      createdAt: a.createdAt,
      roles: a.roleIds.flatMap((id) => roles.get(id) ?? []).map(({ id, name }) => ({ id, name })),
    };
  }

  private record(user: AuthUser, action: string, entityId: string, details: Record<string, unknown>, entityType = 'platform_admin') {
    return this.audit.record({ actorUserId: user.userId, action, entityType, entityId, details });
  }
}

/** Whether they can do anything I can't. */
const beyond = (mine: { isSuper: boolean; can: string[] }, theirs: { isSuper: boolean; can: string[] }) => (theirs.isSuper && !mine.isSuper) || theirs.can.some((k) => !mine.can.includes(k));
const isUnique = (e: unknown) => e instanceof QueryFailedError && (e.driverError as { code?: string })?.code === '23505';
