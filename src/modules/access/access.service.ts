/**
 * AccessService: roles, who has them, and what each person may do where.
 *
 * How a permission is worked out for a person:
 *   1. Load their role assignments in their business.
 *   2. Each assignment's role gives a list of permissions (Administrator gives all).
 *   3. Each assignment covers either all branches or a list of branches.
 *   4. For each permission, merge the branches from every assignment that gives it.
 *      If any of them covers all branches, the person has it for all branches.
 *
 * No role = no permissions = refused everywhere (except a platform admin, whose platform roles decide).
 */
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, ILike, In, QueryFailedError, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { oncePerRequest } from '../../common/request-cache';
import { Tenant } from '../auth/entities/tenant.entity';
import { User, UserStatus } from '../auth/entities/user.entity';
import { Branch } from '../branches/entities/branch.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { platformAccess } from '../platform/platform-access';
import type { Switch } from '../settings/entities/organisation-settings.entity';
import { AccessErrors } from './access.errors';
import { AssignRoleDto, CreateRoleDto, UpdateAssignmentDto, UpdateRoleDto } from './dto/access.dto';
import { RoleAssignment, ScopeType } from './entities/role-assignment.entity';
import { Role } from './entities/role.entity';
import { ADMIN_ROLE_NAME, PERMISSIONS, PERMISSIONS_VERSION, PERMISSION_KEYS, findPermission, levelOf, withNeeds } from './permissions.catalog';
import { OLD_NAMES } from './permissions.old';
import { STARTER_ROLES } from './starter-roles';
import { SECRETS, secretPermission, type Sees } from './private-details';

/** Where a permission applies: every branch, or only these branch IDs. */
export type BranchScope = 'all' | string[];

/** Roles and branches saved on an invitation (names and codes, as typed by people). */
export interface InvitationAccess {
  roles?: string[];
  branches?: string[];
}

const PG_UNIQUE_VIOLATION = '23505';

@Injectable()
export class AccessService implements OnModuleInit {
  private readonly logger = new Logger(AccessService.name);

  constructor(
    @InjectRepository(Role) private readonly roles: Repository<Role>,
    @InjectRepository(RoleAssignment) private readonly assignments: Repository<RoleAssignment>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Branch) private readonly branches: Repository<Branch>,
    @InjectRepository(Tenant) private readonly tenants: Repository<Tenant>,
    private readonly audit: AuditService,
    @InjectRepository(PlatformAdmin) private readonly platformAdmins: Repository<PlatformAdmin>,
  ) {}

  // ======================================================== permission checks

  /** A part of Atlas the business can switch off (Settings). A business older than the switch has it on. */
  async assertSwitchedOn(tenantId: string, part: Switch) {
    const [o] = await this.assignments.query(`SELECT coalesce((settings->>$2)::boolean, true) AS "on" FROM organisation_settings WHERE tenant_id = $1`, [tenantId, part]);
    if (o && !o.on) throw AccessErrors.turnedOff();
  }

  /**
   * Someone who runs Atlas, inside a business: everything if they may make changes, else only what shows things.
   * Private details and
   * saving to files each need a platform permission of their own, whatever else they may do.
   */
  private async platformKeys(userId: string): Promise<string[]> {
    const can = (await platformAccess(this.platformAdmins.manager, userId))?.can ?? [];
    if (!can.includes('businesses.enter')) return [];
    return PERMISSION_KEYS.filter((k) => {
      if (k.endsWith('.export')) return can.includes('businesses.export');
      if (k.startsWith('private.')) return can.includes('businesses.private');
      return can.includes('businesses.work') || k.endsWith('.view');
    });
  }

  /** Every permission this person has, with the branches it applies to. */
  getAccess(tenantId: string, userId: string): Promise<Map<string, BranchScope>> {
    return oncePerRequest(`access:${tenantId}:${userId}`, () => this.findAccess(tenantId, userId));
  }

  private async findAccess(tenantId: string, userId: string): Promise<Map<string, BranchScope>> {
    const assignments = await this.assignments.find({ where: { tenantId, userId } });
    // Roles belong to people of the business. A platform admin has none here; their platform roles decide.
    if (assignments.length === 0) return new Map((await this.platformKeys(userId)).map((k) => [k, 'all']));
    const roles = await this.roles.find({ where: { tenantId, id: In(assignments.map((a) => a.roleId)) } });
    const roleById = new Map(roles.map((r) => [r.id, r]));

    const access = new Map<string, BranchScope>();
    for (const a of assignments) {
      const role = roleById.get(a.roleId);
      if (!role) continue;
      const keys = role.isSystem ? PERMISSION_KEYS : role.permissions;
      for (const key of keys) {
        const current = access.get(key);
        if (a.scopeType === ScopeType.TENANT || current === 'all') access.set(key, 'all');
        else access.set(key, [...new Set([...(current ?? []), ...a.branchIds])]);
      }
    }
    return access;
  }

  /** The branches a permission covers for this person. Throws PERMISSION_DENIED if they don't have it. */
  async requireScope(user: AuthUser, permission: string): Promise<BranchScope> {
    const scope = (await this.getAccess(user.tenantId, user.userId)).get(permission);
    if (!scope) throw AccessErrors.permissionDenied(permission);
    return scope;
  }

  /** Which private details this person may see, and where. */
  async sees(user: AuthUser): Promise<Sees> {
    const access = await this.getAccess(user.tenantId, user.userId);
    return new Map(SECRETS.flatMap((s) => (access.has(secretPermission(s)) ? [[s, access.get(secretPermission(s))!] as const] : [])));
  }

  /** For GET /auth/me/permissions: lets the frontend show or hide buttons. */
  async myPermissions(user: AuthUser) {
    const access = await this.getAccess(user.tenantId, user.userId);
    return [...access].map(([key, branches]) => ({ key, branches }));
  }

  /** The branches this person works in, by name: everyone needs them to fill in a form, also without seeing the details of branches. */
  async myBranches(user: AuthUser) {
    const scopes = [...(await this.getAccess(user.tenantId, user.userId)).values()];
    const mine = scopes.includes('all') ? null : [...new Set(scopes.flat())];
    const rows = await this.branches.find({ where: { tenantId: user.tenantId, ...(mine && { id: In(mine) }) }, order: { isDefault: 'DESC', name: 'ASC' } });
    return rows.map(({ id, code, name, status, isDefault, address }) => ({ id, code, name, status, isDefault, latitude: address?.latitude ?? null, longitude: address?.longitude ?? null, line1: address?.line1 ?? null, city: address?.city ?? null, state: address?.state ?? null }));
  }

  // ==================================================================== roles

  /** The permission list, grouped by area. */
  listPermissions() {
    const areas = [...new Set(PERMISSIONS.map((p) => p.area))];
    return areas.map((area) => ({ area, permissions: PERMISSIONS.filter((p) => p.area === area).map(({ key, name, description, needs }) => ({ key, name, description, level: levelOf(key), needs })) }));
  }

  async listRoles(tenantId: string) {
    await this.ensureAdministrator(tenantId);
    const roles = await this.roles.find({ where: { tenantId }, order: { isSystem: 'DESC', name: 'ASC' } });
    const counts = await this.assignmentCounts(tenantId);
    return roles.map((r) => this.present(r, counts.get(r.id) ?? 0));
  }

  async getRole(tenantId: string, id: string) {
    const role = await this.findRole(tenantId, id);
    return this.present(role, await this.assignments.count({ where: { tenantId, roleId: id } }));
  }

  async createRole(user: AuthUser, dto: CreateRoleDto) {
    this.assertKnownPermissions(dto.permissions);
    await this.assertMayGive(user, dto.permissions);
    await this.assertRoleNameFree(user.tenantId, dto.name);

    const role = await this.saveRole(
      this.roles.create({
        tenantId: user.tenantId,
        name: dto.name,
        description: dto.description ?? null,
        permissions: [...new Set(dto.permissions)],
        permissionsVersion: PERMISSIONS_VERSION,
      }),
    );
    await this.record(user, 'role.created', 'role', role.id, { name: role.name, permissions: role.permissions });
    return this.present(role, 0);
  }

  async updateRole(user: AuthUser, id: string, dto: UpdateRoleDto) {
    const role = await this.findRole(user.tenantId, id);
    if (role.isSystem) throw AccessErrors.roleIsSystem();
    if (dto.permissions) {
      this.assertKnownPermissions(dto.permissions);
      // A role may already reach the whole business through somebody else, so what is added must be held everywhere.
      await this.assertMayGive(user, dto.permissions.filter((k) => !role.permissions.includes(k)), true);
    }
    if (dto.name && dto.name.toLowerCase() !== role.name.toLowerCase()) await this.assertRoleNameFree(user.tenantId, dto.name);

    const before = [...role.permissions];
    if (dto.name !== undefined) role.name = dto.name;
    if (dto.description !== undefined) role.description = dto.description || null;
    if (dto.permissions) Object.assign(role, { permissions: [...new Set(dto.permissions)], waiting: [] }); // whoever ticks the boxes has chosen

    const saved = await this.saveRole(role);
    // Changes apply on each person's next request, because access is worked out per request.
    await this.record(user, 'role.updated', 'role', id, { permissionsBefore: before, permissionsAfter: saved.permissions });
    return this.present(saved, await this.assignments.count({ where: { tenantId: user.tenantId, roleId: id } }));
  }

  /** For a role that held only a part of a joined permission: which of them it gets. The others stay off, and it isn't asked again. */
  async chooseWaiting(user: AuthUser, id: string, give: string[]) {
    const role = await this.findRole(user.tenantId, id);
    if (role.isSystem) throw AccessErrors.roleIsSystem();
    const unknown = give.find((k) => !role.waiting.some((w) => w.key === k));
    if (unknown) throw AccessErrors.nothingToChoose();
    return this.updateRole(user, id, { permissions: withNeeds([...role.permissions, ...give]) });
  }

  async deleteRole(user: AuthUser, id: string) {
    const role = await this.findRole(user.tenantId, id);
    if (role.isSystem) throw AccessErrors.roleIsSystem();
    const inUse = await this.assignments.count({ where: { tenantId: user.tenantId, roleId: id } });
    if (inUse) throw AccessErrors.roleInUse(role.name, inUse);

    await this.roles.delete({ id, tenantId: user.tenantId });
    await this.record(user, 'role.deleted', 'role', id, { name: role.name, permissions: role.permissions });
    return { message: `${role.name} deleted.` };
  }

  // ============================================================== assignments

  async listAssignments(tenantId: string, employeeId: string) {
    await this.findEmployee(tenantId, employeeId);
    const rows = await this.assignments.find({ where: { tenantId, userId: employeeId } });
    const roles = await this.roles.find({ where: { tenantId, id: In(rows.map((r) => r.roleId)) } });
    return rows.map((a) => ({ ...a, roleName: roles.find((r) => r.id === a.roleId)?.name ?? null }));
  }

  async assign(user: AuthUser, employeeId: string, dto: AssignRoleDto) {
    const employee = await this.findEmployee(user.tenantId, employeeId);
    const role = await this.findRole(user.tenantId, dto.roleId);
    const branchIds = await this.checkScope(user.tenantId, dto.scopeType, dto.branchIds);
    await this.assertMayHandOut(user, employeeId, role, dto.scopeType, branchIds);

    if (await this.assignments.exists({ where: { userId: employeeId, roleId: role.id } })) {
      throw AccessErrors.roleAlreadyAssigned(employee.fullName, role.name);
    }
    let saved: RoleAssignment;
    try {
      saved = await this.assignments.save(
        this.assignments.create({ tenantId: user.tenantId, userId: employeeId, roleId: role.id, scopeType: dto.scopeType, branchIds, assignedBy: user.userId }),
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw AccessErrors.roleAlreadyAssigned(employee.fullName, role.name);
      throw err;
    }
    await this.record(user, 'role.assigned', 'user', employeeId, { role: role.name, scopeType: dto.scopeType, branchIds });
    return { ...saved, roleName: role.name };
  }

  async updateAssignment(user: AuthUser, employeeId: string, assignmentId: string, dto: UpdateAssignmentDto) {
    const assignment = await this.findAssignment(user.tenantId, employeeId, assignmentId);
    const role = await this.findRole(user.tenantId, assignment.roleId);
    const branchIds = await this.checkScope(user.tenantId, dto.scopeType, dto.branchIds);
    await this.assertMayHandOut(user, employeeId, role, dto.scopeType, branchIds);

    // Narrowing the last administrator to some branches would leave nobody with full control.
    if (role.isSystem && dto.scopeType === ScopeType.BRANCHES && (await this.isLastActiveAdmin(user.tenantId, employeeId))) {
      throw AccessErrors.lastAdmin();
    }

    const before = { scopeType: assignment.scopeType, branchIds: assignment.branchIds };
    Object.assign(assignment, { scopeType: dto.scopeType, branchIds });
    await this.assignments.update({ id: assignmentId, tenantId: user.tenantId }, { scopeType: dto.scopeType, branchIds });
    await this.record(user, 'role.scope_changed', 'user', employeeId, { role: role.name, before, after: { scopeType: dto.scopeType, branchIds } });
    return { ...assignment, roleName: role.name };
  }

  async removeAssignment(user: AuthUser, employeeId: string, assignmentId: string) {
    const assignment = await this.findAssignment(user.tenantId, employeeId, assignmentId);
    const role = await this.findRole(user.tenantId, assignment.roleId);
    if (role.isSystem && (await this.isLastActiveAdmin(user.tenantId, employeeId))) throw AccessErrors.lastAdmin();

    await this.assignments.delete({ id: assignmentId, tenantId: user.tenantId });
    await this.record(user, 'role.unassigned', 'user', employeeId, { role: role.name });
    return { message: `${role.name} role removed.` };
  }

  /**
   * True if this person is an active, business-wide Administrator and nobody else is.
   * Used to stop the business locking itself out.
   */
  async isLastActiveAdmin(tenantId: string, userId: string): Promise<boolean> {
    const admin = await this.roles.findOne({ where: { tenantId, isSystem: true } });
    if (!admin) return false;
    const adminAssignments = await this.assignments.find({ where: { tenantId, roleId: admin.id, scopeType: ScopeType.TENANT } });
    const adminIds = adminAssignments.map((a) => a.userId);
    if (!adminIds.includes(userId)) return false;
    const others = await this.users.count({ where: { tenantId, id: In(adminIds.filter((id) => id !== userId)), status: UserStatus.ACTIVE } });
    return others === 0;
  }

  // ================================================== registration and invites

  /** For a new business, inside its transaction: the Administrator role, given to the owner for all branches if there is one yet. */
  async createAdministrator(manager: EntityManager, tenantId: string, ownerId?: string): Promise<void> {
    const role = await manager.getRepository(Role).save(
      manager.getRepository(Role).create({ tenantId, name: ADMIN_ROLE_NAME, isSystem: true, permissions: [], description: 'Full access to everything.' }),
    );
    if (!ownerId) return;
    await manager.getRepository(RoleAssignment).save(
      manager.getRepository(RoleAssignment).create({ tenantId, userId: ownerId, roleId: role.id, scopeType: ScopeType.TENANT, branchIds: [] }),
    );
  }

  /** For a new business: the ready-made roles. */
  async createStarterRoles(manager: EntityManager, tenantId: string): Promise<void> {
    await manager.getRepository(Role).save(
      STARTER_ROLES.map(({ name, description, permissions }) => manager.getRepository(Role).create({ tenantId, name, description, permissions, permissionsVersion: PERMISSIONS_VERSION })),
    );
  }

  /**
   * Checks the roles and branches typed on an invitation (or a bulk file row).
   * Returns the problem, or null if everything exists.
   */
  async findAccessProblem(tenantId: string, access: InvitationAccess): Promise<{ code: string; message: string } | null> {
    for (const name of access.roles ?? []) {
      if (!(await this.roles.exists({ where: { tenantId, name: ILike(escapeLike(name)) } }))) {
        return { code: 'ROLE_NOT_FOUND', message: `Role "${name}" doesn't exist.` };
      }
    }
    const codes = (access.branches ?? []).map((c) => c.toUpperCase()).filter((c) => c !== 'ALL');
    if (codes.length) {
      const found = await this.branches.find({ where: { tenantId, code: In(codes) }, select: { code: true } });
      const missing = codes.filter((c) => !found.some((b) => b.code === c));
      if (missing.length) return { code: 'BRANCH_NOT_FOUND', message: `Branch code${missing.length > 1 ? 's' : ''} not found: ${missing.join(', ')}.` };
    }
    return null;
  }

  /**
   * Called when an invitation is accepted, inside that transaction: gives the new person
   * the roles named on the invite, for the branches named on it (none or "ALL" = all branches).
   * Roles or branches deleted since the invite was sent are skipped.
   */
  async applyInvitationAccess(manager: EntityManager, tenantId: string, userId: string, access: InvitationAccess, invitedBy: string) {
    const names = access.roles ?? [];
    if (names.length === 0) return;

    const codes = (access.branches ?? []).map((c) => c.toUpperCase());
    const allBranches = codes.length === 0 || codes.includes('ALL');
    const branchIds = allBranches
      ? []
      : (await manager.getRepository(Branch).find({ where: { tenantId, code: In(codes) } })).map((b) => b.id);
    if (!allBranches && branchIds.length === 0) return; // every branch on the invite was deleted

    const roleRepo = manager.getRepository(Role);
    for (const name of new Set(names.map((n) => n.toLowerCase()))) {
      const role = await roleRepo.findOne({ where: { tenantId, name: ILike(escapeLike(name)) } });
      if (!role) continue;
      await manager.getRepository(RoleAssignment).save(
        manager.getRepository(RoleAssignment).create({
          tenantId,
          userId,
          roleId: role.id,
          scopeType: allBranches ? ScopeType.TENANT : ScopeType.BRANCHES,
          branchIds,
          assignedBy: invitedBy,
        }),
      );
    }
  }

  // ============================================================ startup backfill

  /** Businesses registered before roles existed get an Administrator role, given to their owner. */
  async onModuleInit() {
    try {
      const withAdmin = await this.roles.find({ where: { isSystem: true }, select: { tenantId: true } });
      const done = new Set(withAdmin.map((r) => r.tenantId));
      const tenants = await this.tenants.find({ select: { id: true } });
      for (const t of tenants.filter((t) => !done.has(t.id))) await this.ensureAdministrator(t.id);
    } catch (err) {
      this.logger.error(`Administrator backfill failed: ${err}`);
    }
  }

  private async ensureAdministrator(tenantId: string) {
    if (await this.roles.exists({ where: { tenantId, isSystem: true } })) return;
    const owner = await this.users.findOne({ where: { tenantId, isOwner: true } });
    if (!owner) return;
    try {
      await this.roles.manager.transaction((m) => this.createAdministrator(m, tenantId, owner.id));
      this.logger.log(`Created Administrator role for business ${tenantId}`);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err; // two requests raced; the other one made it
    }
  }

  // ================================================================= helpers

  private present(role: Role, userCount: number) {
    const nameOf = (k: string) => OLD_NAMES[k] ?? findPermission(k)?.name ?? k;
    const waiting = (role.waiting ?? []).flatMap((w) => {
      const p = findPermission(w.key);
      return p ? [{ key: p.key, name: p.name, description: p.description, had: w.had.map(nameOf), lacks: w.lacks.map(nameOf) }] : [];
    });
    return { ...role, permissions: role.isSystem ? PERMISSION_KEYS : role.permissions, waiting, userCount };
  }

  private async assignmentCounts(tenantId: string): Promise<Map<string, number>> {
    const rows: { roleId: string; count: string }[] = await this.assignments
      .createQueryBuilder('a')
      .select('a.role_id', 'roleId')
      .addSelect('COUNT(*)', 'count')
      .where('a.tenant_id = :tenantId', { tenantId })
      .groupBy('a.role_id')
      .getRawMany();
    return new Map(rows.map((r) => [r.roleId, Number(r.count)]));
  }

  private async findRole(tenantId: string, id: string): Promise<Role> {
    const role = await this.roles.findOne({ where: { id, tenantId } });
    if (!role) throw AccessErrors.roleNotFound();
    return role;
  }

  private async findEmployee(tenantId: string, id: string): Promise<User> {
    const user = await this.users.findOne({ where: { id, tenantId } });
    if (!user) throw AccessErrors.employeeNotFound();
    return user;
  }

  private async findAssignment(tenantId: string, userId: string, id: string): Promise<RoleAssignment> {
    const a = await this.assignments.findOne({ where: { id, tenantId, userId } });
    if (!a) throw AccessErrors.assignmentNotFound();
    return a;
  }

  /** Private details and file downloads can only be handed out by someone who has them. */
  /** Nobody gives what they don't have: a role can only hold permissions its maker holds. */
  private async assertMayGive(user: AuthUser, keys: string[], everywhere = false) {
    const held = await this.getAccess(user.tenantId, user.userId);
    const beyond = keys.find((k) => !held.has(k) || (everywhere && held.get(k) !== 'all'));
    if (beyond) throw AccessErrors.beyondYou(beyond);
  }

  /**
   * Giving a role, or changing where it reaches: only what the giver holds, and only over branches the giver covers for every one of
   * its permissions. So a manager of one branch can't make anybody (themselves included) an administrator, or reach the whole business.
   */
  private async assertMayHandOut(user: AuthUser, employeeId: string, role: Role, scopeType: ScopeType, branchIds: string[]) {
    const held = await this.getAccess(user.tenantId, user.userId);
    const keys = role.isSystem ? PERMISSION_KEYS : role.permissions;
    const missing = keys.find((k) => !held.has(k));
    if (missing) throw employeeId === user.userId ? AccessErrors.notToYourself(role.name) : AccessErrors.beyondYou(missing);
    for (const k of keys) {
      const mine = held.get(k)!;
      if (mine === 'all') continue;
      if (scopeType === ScopeType.TENANT || branchIds.some((b) => !mine.includes(b))) throw AccessErrors.beyondYourBranches(role.name);
    }
  }

  /** "branches" needs at least one branch, all belonging to this business. Returns the IDs to save. */
  private async checkScope(tenantId: string, scopeType: ScopeType, branchIds: string[] = []): Promise<string[]> {
    if (scopeType === ScopeType.TENANT) return [];
    const ids = [...new Set(branchIds)];
    if (ids.length === 0) throw AccessErrors.scopeBranchesRequired();
    const found = await this.branches.count({ where: { tenantId, id: In(ids) } });
    if (found !== ids.length) throw AccessErrors.branchesNotFound();
    return ids;
  }

  private assertKnownPermissions(keys: string[]) {
    const unknown = keys.filter((k) => !PERMISSION_KEYS.includes(k));
    if (unknown.length) throw AccessErrors.permissionUnknown(unknown);
  }

  private async assertRoleNameFree(tenantId: string, name: string) {
    // Case-insensitive: "dispatcher" and "Dispatcher" count as the same name.
    if (await this.roles.exists({ where: { tenantId, name: ILike(escapeLike(name)) } })) throw AccessErrors.roleNameTaken(name);
  }

  private async saveRole(role: Role): Promise<Role> {
    try {
      return await this.roles.save(role);
    } catch (err) {
      if (isUniqueViolation(err)) throw AccessErrors.roleNameTaken(role.name);
      throw err;
    }
  }

  private record(user: AuthUser, action: string, entityType: string, entityId: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType, entityId, details });
  }
}

const isUniqueViolation = (err: unknown) =>
  err instanceof QueryFailedError && (err as any).driverError?.code === PG_UNIQUE_VIOLATION;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

