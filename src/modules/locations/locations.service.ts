/**
 * LocationsService: warehouses, stores, factory floors and third-party warehouses.
 *
 * Rules:
 *  - Everything is filtered by the caller's business (tenantId).
 *  - A location's branch decides who can see it: people only see locations in their branch scope,
 *    and a location outside it looks like "not found".
 *  - New locations (or moving one) need an active branch inside the caller's scope.
 *  - A third-party warehouse needs an active operator partner; other types can't have one.
 *  - Codes are unique within a business.
 *  - Every change goes to the audit log.
 *  - Later (Inventory/Transfers): lock the branch once stock history exists, and refuse
 *    deactivating a location that holds stock or has open work.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, ILike, In, IsNull, Not, QueryFailedError, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { BranchStatus } from '../branches/entities/branch.entity';
import { BranchesService } from '../branches/branches.service';
import { BranchErrors } from '../branches/branches.errors';
import { Partner, PartnerStatus } from '../partners/entities/partner.entity';
import { SettingsService } from '../settings/settings.service';
import { CreateLocationDto, ListLocationsQuery, UpdateLocationDto } from './dto/location.dto';
import { Location, LocationStatus, LocationType } from './entities/location.entity';
import { LocationErrors } from './locations.errors';

const PG_UNIQUE_VIOLATION = '23505';

@Injectable()
export class LocationsService {
  constructor(
    @InjectRepository(Location) private readonly locations: Repository<Location>,
    @InjectRepository(Partner) private readonly partners: Repository<Partner>,
    private readonly branches: BranchesService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================== reads

  async list(tenantId: string, query: ListLocationsQuery, scope: BranchScope = 'all') {
    const [data, total] = await this.locations.findAndCount({
      where: this.filter(tenantId, query, scope),
      order: { name: 'ASC' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    });
    return { data, total, page: query.page, limit: query.limit };
  }

  /** For the map: those with a pin (1,000 at most), and how many have none. */
  async map(tenantId: string, query: ListLocationsQuery, scope: BranchScope = 'all') {
    const where = this.filter(tenantId, query, scope);
    const [data, withoutPin] = await Promise.all([
      this.locations.find({ where: where.map((w) => ({ ...w, latitude: Not(IsNull()), longitude: Not(IsNull()) })), order: { name: 'ASC' }, take: 1000 }),
      this.locations.count({ where: where.flatMap((w) => [{ ...w, latitude: IsNull() }, { ...w, latitude: Not(IsNull()), longitude: IsNull() }]) }),
    ]);
    return { data, withoutPin };
  }

  async get(tenantId: string, id: string, scope: BranchScope = 'all'): Promise<Location> {
    const location = await this.locations.findOne({ where: { id, tenantId } });
    // A location outside the person's branches looks exactly like one that doesn't exist.
    if (!location || (scope !== 'all' && !scope.includes(location.branchId))) throw LocationErrors.notFound();
    return location;
  }

  /** For Inventory and Transfers: the location must exist and be active. */
  async assertActiveLocation(tenantId: string, id: string, scope: BranchScope = 'all'): Promise<Location> {
    const location = await this.get(tenantId, id, scope);
    if (location.status !== LocationStatus.ACTIVE) throw LocationErrors.inactive(location.name);
    return location;
  }

  // ================================================================= writes

  async create(user: AuthUser, dto: CreateLocationDto, scope: BranchScope = 'all'): Promise<Location> {
    await this.assertBranchUsable(user.tenantId, dto.branchId, scope);
    await this.assertOperator(user.tenantId, dto.type, dto.operatorPartnerId);
    await this.assertCodeFree(user.tenantId, dto.code);

    const location = await this.save(
      this.locations.create({
        tenantId: user.tenantId,
        branchId: dto.branchId,
        code: dto.code,
        name: dto.name,
        type: dto.type,
        operatorPartnerId: dto.operatorPartnerId ?? null,
        address: dto.address ?? {},
        latitude: dto.latitude ?? null,
        longitude: dto.longitude ?? null,
        contactName: dto.contactName || null,
        contactPhone: dto.contactPhone ? await this.phone(user.tenantId, dto.contactPhone) : null,
        createdBy: user.userId,
      }),
    );
    await this.record(user, 'location.created', location.id, { code: location.code, branchId: location.branchId });
    return location;
  }

  async update(user: AuthUser, id: string, dto: UpdateLocationDto, scope: BranchScope = 'all'): Promise<Location> {
    const location = await this.get(user.tenantId, id, scope);
    const changes = withoutUndefined(dto);

    if (changes.branchId && changes.branchId !== location.branchId) await this.assertBranchUsable(user.tenantId, changes.branchId, scope);
    if (changes.code && changes.code !== location.code) await this.assertCodeFree(user.tenantId, changes.code);

    // Check type and operator together, as they will be after the change.
    const type = changes.type ?? location.type;
    let operator = changes.operatorPartnerId !== undefined ? changes.operatorPartnerId : location.operatorPartnerId;
    if (changes.type && changes.type !== LocationType.THIRD_PARTY_WAREHOUSE && changes.operatorPartnerId === undefined) operator = null; // drop the operator when changing away
    if (operator !== location.operatorPartnerId || type !== location.type) await this.assertOperator(user.tenantId, type, operator ?? undefined);

    if (changes.contactPhone !== undefined) {
      changes.contactPhone = changes.contactPhone ? ((await this.phone(user.tenantId, changes.contactPhone)) ?? undefined) : (null as any);
    }
    if (changes.address) changes.address = { ...location.address, ...withoutUndefined(changes.address) };

    Object.assign(location, changes, { operatorPartnerId: operator ?? null });
    const saved = await this.save(location);
    await this.record(user, 'location.updated', id, { fields: Object.keys(changes) });
    return saved;
  }

  async activate(user: AuthUser, id: string, scope: BranchScope = 'all'): Promise<Location> {
    const location = await this.get(user.tenantId, id, scope);
    if (location.status === LocationStatus.ACTIVE) throw LocationErrors.alreadyActive(location.name);
    return this.setStatus(user, location, LocationStatus.ACTIVE);
  }

  async deactivate(user: AuthUser, id: string, scope: BranchScope = 'all'): Promise<Location> {
    const location = await this.get(user.tenantId, id, scope);
    if (location.status === LocationStatus.INACTIVE) throw LocationErrors.alreadyInactive(location.name);
    return this.setStatus(user, location, LocationStatus.INACTIVE);
  }

  // ================================================================ helpers

  private filter(tenantId: string, query: ListLocationsQuery, scope: BranchScope): FindOptionsWhere<Location>[] {
    // A branch filter outside the scope simply returns nothing.
    const branchIds = scope === 'all' ? undefined : query.branchId ? scope.filter((id) => id === query.branchId) : scope;
    const base: FindOptionsWhere<Location> = {
      tenantId,
      ...(branchIds ? { branchId: In(branchIds) } : query.branchId ? { branchId: query.branchId } : {}),
      ...(query.type && { type: query.type }),
      ...(query.status && { status: query.status }),
    };
    const term = query.q && ILike(`%${escapeLike(query.q)}%`);
    return term ? [{ ...base, code: term }, { ...base, name: term }] : [base];
  }

  /** The branch must be in the caller's scope (else "not found") and active. */
  private async assertBranchUsable(tenantId: string, branchId: string, scope: BranchScope) {
    const branch = await this.branches.get(tenantId, branchId, scope);
    if (branch.status !== BranchStatus.ACTIVE) throw BranchErrors.inactive(branch.name);
  }

  private async assertOperator(tenantId: string, type: LocationType, operatorId: string | undefined) {
    if (type !== LocationType.THIRD_PARTY_WAREHOUSE) {
      if (operatorId) throw LocationErrors.operatorNotAllowed();
      return;
    }
    if (!operatorId) throw LocationErrors.operatorRequired();
    const ok = await this.partners.exists({ where: { id: operatorId, tenantId, status: PartnerStatus.ACTIVE } });
    if (!ok) throw LocationErrors.partnerNotFound();
  }

  private async assertCodeFree(tenantId: string, code: string) {
    const existing = await this.locations.findOne({ where: { tenantId, code } });
    if (existing) throw LocationErrors.codeTaken(code, existing.name);
  }

  private async save(location: Location): Promise<Location> {
    try {
      return await this.locations.save(location);
    } catch (err) {
      if (err instanceof QueryFailedError && (err as any).driverError?.code === PG_UNIQUE_VIOLATION) throw LocationErrors.codeTaken(location.code);
      throw err;
    }
  }

  private async setStatus(user: AuthUser, location: Location, status: LocationStatus) {
    location.status = status;
    await this.locations.update({ id: location.id, tenantId: user.tenantId }, { status });
    await this.record(user, status === LocationStatus.ACTIVE ? 'location.activated' : 'location.deactivated', location.id);
    return location;
  }

  private async phone(tenantId: string, raw: string) {
    return this.settings.normalisePhone(raw, (await this.settings.getOrganisation(tenantId)).country);
  }

  private record(user: AuthUser, action: string, id: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'location', entityId: id, details });
  }
}

/** PATCH bodies: drop keys that weren't sent (class-transformer creates them as undefined). */
function withoutUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
