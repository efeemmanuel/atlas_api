/**
 * BranchesService: create, list, edit, activate and deactivate branches.
 *
 * Rules:
 *  - Every query is filtered by the caller's business (tenantId), so another
 *    business's branch always looks like "not found".
 *  - Codes are unique within a business (the same code in another business is fine).
 *  - Every business has one default branch that can't be deactivated.
 *  - People only see branches in their scope; others look like "not found".
 *  - Who may view or change branches is checked on the routes (@RequirePermission).
 *  - Every change goes to the audit log.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, FindOptionsWhere, ILike, In, QueryFailedError, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { AccessErrors } from '../access/access.errors';
import { SettingsService } from '../settings/settings.service';
import { BranchErrors } from './branches.errors';
import { CreateBranchDto, ListBranchesQuery, UpdateBranchDto } from './dto/branch.dto';
import { Branch, BranchStatus } from './entities/branch.entity';

const PG_UNIQUE_VIOLATION = '23505';
export const DEFAULT_BRANCH = { code: 'HQ', name: 'Head Office' };

@Injectable()
export class BranchesService {
  constructor(
    @InjectRepository(Branch) private readonly branches: Repository<Branch>,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  // ------------------------------------------------------------ default branch

  /** Called by registration, inside its transaction. */
  async createDefault(manager: EntityManager, tenantId: string): Promise<void> {
    const repo = manager.getRepository(Branch);
    await repo.save(repo.create({ tenantId, ...DEFAULT_BRANCH, isDefault: true }));
  }

  /** Businesses registered before this module existed get their default branch on first use. */
  private async ensureDefault(tenantId: string): Promise<void> {
    if (await this.branches.exists({ where: { tenantId, isDefault: true } })) return;
    try {
      await this.createDefault(this.branches.manager, tenantId);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err; // two requests raced; the other one created it
    }
  }

  // ------------------------------------------------------------------- reads

  async list(tenantId: string, query: ListBranchesQuery, scope: BranchScope = 'all') {
    await this.ensureDefault(tenantId);
    const base: FindOptionsWhere<Branch> = {
      tenantId,
      ...(query.status && { status: query.status }),
      ...(scope !== 'all' && { id: In(scope) }), // only branches this person may see
    };

    // Search matches the code OR the name (case-insensitive).
    const where = query.search
      ? [{ ...base, code: ILike(`%${escapeLike(query.search)}%`) }, { ...base, name: ILike(`%${escapeLike(query.search)}%`) }]
      : base;

    const [data, total] = await this.branches.findAndCount({
      where,
      order: { isDefault: 'DESC', name: 'ASC' }, // default branch first, then A-Z
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    });
    return { data, total, page: query.page, limit: query.limit };
  }

  async get(tenantId: string, id: string, scope: BranchScope = 'all'): Promise<Branch> {
    const branch = await this.branches.findOne({ where: { id, tenantId } });
    // A branch outside the person's scope looks exactly like one that doesn't exist.
    if (!branch || (scope !== 'all' && !scope.includes(id))) throw BranchErrors.notFound();
    return branch;
  }

  /**
   * For later modules (orders, stock, vehicles...): call before adding a record
   * to a branch. Throws BRANCH_NOT_FOUND or BRANCH_INACTIVE.
   */
  async assertActiveBranch(tenantId: string, id: string): Promise<Branch> {
    const branch = await this.get(tenantId, id);
    if (branch.status !== BranchStatus.ACTIVE) throw BranchErrors.inactive(branch.name);
    return branch;
  }

  // ------------------------------------------------------------------ writes

  async create(user: AuthUser, dto: CreateBranchDto, scope: BranchScope = 'all'): Promise<Branch> {
    // A new branch would sit outside a branch-limited scope, so creating needs business-wide access.
    if (scope !== 'all') throw AccessErrors.permissionDenied('branches.manage');
    await this.ensureDefault(user.tenantId);
    await this.assertCodeFree(user.tenantId, dto.code);
    await this.settings.assertRoom(user.tenantId, 'branches');

    const branch = this.branches.create({
      ...dto,
      tenantId: user.tenantId,
      address: dto.address ?? {},
      contactPhone: dto.contactPhone ? await this.phone(user.tenantId, dto.contactPhone) : null,
      createdBy: user.userId,
    });
    const saved = await this.saveCatchingDuplicate(branch);
    await this.record(user, 'branch.created', saved.id, { code: saved.code });
    return saved;
  }

  async update(user: AuthUser, id: string, dto: UpdateBranchDto, scope: BranchScope = 'all'): Promise<Branch> {
    const branch = await this.get(user.tenantId, id, scope);

    // Ignore fields the client didn't send.
    const sent = Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)) as UpdateBranchDto;
    if (sent.code && sent.code !== branch.code) await this.assertCodeFree(user.tenantId, sent.code);

    const { address, contactPhone, ...plain } = sent;
    Object.assign(branch, plain);
    if (address) branch.address = { ...branch.address, ...address };
    if (contactPhone !== undefined) branch.contactPhone = await this.phone(user.tenantId, contactPhone);

    const saved = await this.saveCatchingDuplicate(branch);
    await this.record(user, 'branch.updated', id, { fields: Object.keys(sent) });
    return saved;
  }

  async activate(user: AuthUser, id: string, scope: BranchScope = 'all'): Promise<Branch> {
    const branch = await this.get(user.tenantId, id, scope);
    if (branch.status === BranchStatus.ACTIVE) throw BranchErrors.alreadyActive(branch.name);
    await this.settings.assertRoom(user.tenantId, 'branches');

    branch.status = BranchStatus.ACTIVE;
    await this.branches.update({ id, tenantId: user.tenantId }, { status: branch.status });
    await this.record(user, 'branch.activated', id);
    return branch;
  }

  /** Blocks new records on the branch. Its old records stay visible. */
  async deactivate(user: AuthUser, id: string, scope: BranchScope = 'all'): Promise<Branch> {
    const branch = await this.get(user.tenantId, id, scope);
    if (branch.isDefault) throw BranchErrors.isDefault();
    if (branch.status === BranchStatus.INACTIVE) throw BranchErrors.alreadyInactive(branch.name);

    branch.status = BranchStatus.INACTIVE;
    await this.branches.update({ id, tenantId: user.tenantId }, { status: branch.status });
    await this.record(user, 'branch.deactivated', id);
    return branch;
  }

  // ----------------------------------------------------------------- helpers

  private async assertCodeFree(tenantId: string, code: string) {
    const existing = await this.branches.findOne({ where: { tenantId, code } });
    if (existing) throw BranchErrors.codeTaken(code, existing.name);
  }

  /** The unique index is the final guard if two requests use the same code at once. */
  private async saveCatchingDuplicate(branch: Branch): Promise<Branch> {
    try {
      return await this.branches.save(branch);
    } catch (err) {
      if (isUniqueViolation(err)) throw BranchErrors.codeTaken(branch.code);
      throw err;
    }
  }

  /** Same phone rules as the business profile (e.g. 0803... -> +234803...). Empty clears it. */
  private async phone(tenantId: string, raw: string): Promise<string | null> {
    const { country } = await this.settings.getOrganisation(tenantId);
    return this.settings.normalisePhone(raw, country);
  }

  private record(user: AuthUser, action: string, branchId: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'branch', entityId: branchId, details });
  }
}

const isUniqueViolation = (err: unknown) =>
  err instanceof QueryFailedError && (err as any).driverError?.code === PG_UNIQUE_VIOLATION;

/** Stops "%" and "_" in a search from acting as wildcards. */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
