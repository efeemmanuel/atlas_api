/**
 * DriversService: the people who drive the vehicles.
 *
 * Rules:
 *  - Everything is filtered by the caller's business, and by branch scope
 *    (a driver outside the caller's branches looks like "not found").
 *  - Codes are given by the system (DRV-00001). Licence numbers are unique within a business.
 *  - Phone is required (delivery links go to it) and saved in international format.
 *  - Suspending needs a reason. "On trip" is set by Shipments, never by hand.
 *  - assertAssignable() is what Shipments will call before giving a driver a trip.
 *  - Every change goes to the audit log.
 */
import { statusCounts } from '../../common/summary/status-counts';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, FindOptionsWhere, ILike, In, LessThanOrEqual, MoreThanOrEqual, QueryFailedError, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { BranchErrors } from '../branches/branches.errors';
import { BranchesService } from '../branches/branches.service';
import { BranchStatus } from '../branches/entities/branch.entity';
import { SettingsService } from '../settings/settings.service';
import { AssignableQuery, CreateDriverDto, ListDriversQuery, UpdateDriverDto } from './dto/driver.dto';
import { DriverErrors } from './drivers.errors';
import { Driver, DriverAvailability, DriverStatus } from './entities/driver.entity';

const PG_UNIQUE_VIOLATION = '23505';

/** Today as YYYY-MM-DD (UTC), plus `days`. */
const isoDay = (days = 0) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

@Injectable()
export class DriversService {
  constructor(
    @InjectRepository(Driver) private readonly drivers: Repository<Driver>,
    private readonly branches: BranchesService,
    private readonly sequences: SequencesService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================== reads

  /** Counts by status and by availability (active drivers), for the cards and chips. */
  async summary(tenantId: string, branchId: string | undefined, scope: BranchScope = 'all') {
    const [status, availability] = await Promise.all([
      statusCounts(this.drivers, tenantId, { scope, branchId }),
      statusCounts(this.drivers, tenantId, { scope, branchId, statusColumn: 'availability', where: "x.status = 'active'" }),
    ]);
    return { byStatus: status.byStatus, total: status.total, byAvailability: availability.byStatus };
  }

  async list(tenantId: string, query: ListDriversQuery, scope: BranchScope = 'all', hidden: string[] = []) {
    const base: FindOptionsWhere<Driver> = {
      tenantId,
      ...branchWhere(scope, query.branchId),
      ...(query.availability && { availability: query.availability }),
      ...(query.status && { status: query.status }),
      ...(query.licenceExpiringWithinDays !== undefined && { licenceExpiresAt: LessThanOrEqual(isoDay(query.licenceExpiringWithinDays)) }),
    };
    const [data, total] = await this.drivers.findAndCount({
      where: searchWhere(base, query.q, hidden),
      order: query.sort === 'newest' ? { createdAt: 'DESC' } : query.sort === 'licence' ? { licenceExpiresAt: 'ASC' } : { fullName: 'ASC' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    });
    return { data, total, page: query.page, limit: query.limit };
  }

  /** Drivers who can take a trip on the given date: active, available, licence valid. */
  assignable(tenantId: string, query: AssignableQuery, scope: BranchScope = 'all', hidden: string[] = []) {
    const base: FindOptionsWhere<Driver> = {
      tenantId,
      ...branchWhere(scope, query.branchId),
      status: DriverStatus.ACTIVE,
      availability: query.onTripToo === 'true' ? In([DriverAvailability.AVAILABLE, DriverAvailability.ON_TRIP]) : DriverAvailability.AVAILABLE,
      licenceExpiresAt: MoreThanOrEqual(query.date ?? isoDay()),
    };
    return this.drivers.find({ where: searchWhere(base, query.q, hidden), order: { fullName: 'ASC' }, take: query.limit });
  }

  async get(tenantId: string, id: string, scope: BranchScope = 'all'): Promise<Driver> {
    const driver = await this.drivers.findOne({ where: { id, tenantId } });
    if (!driver || (scope !== 'all' && !scope.includes(driver.branchId))) throw DriverErrors.notFound();
    return driver;
  }

  /** For Shipments: refuses with the exact reason a driver can't take a trip on `date`. */
  async assertAssignable(tenantId: string, id: string, date = isoDay(), later = false): Promise<Driver> {
    const d = await this.get(tenantId, id);
    if (d.status !== DriverStatus.ACTIVE) throw DriverErrors.notActive(d.fullName, d.status, d.suspensionReason);
    if (d.licenceExpiresAt < date) throw DriverErrors.licenceExpired(d.fullName, d.licenceExpiresAt);
    if (d.availability === DriverAvailability.ON_TRIP && !later) throw DriverErrors.onTrip(d.fullName);
    if (d.availability === DriverAvailability.OFF_DUTY) throw DriverErrors.offDuty(d.fullName);
    return d;
  }

  findByLicence(tenantId: string, licence: string) {
    return this.drivers.findOne({ where: { tenantId, licenceNumber: licence } });
  }

  // ================================================================= writes

  async create(user: AuthUser, dto: CreateDriverDto, scope: BranchScope = 'all'): Promise<Driver> {
    await this.assertBranchUsable(user.tenantId, dto.branchId, scope);
    assertDates(dto.licenceIssuedAt, dto.licenceExpiresAt);
    await this.assertLicenceFree(user.tenantId, dto.licenceNumber);
    const phone = await this.phone(user.tenantId, dto.phone);
    const emergencyPhone = dto.emergencyContactPhone ? await this.phone(user.tenantId, dto.emergencyContactPhone) : null;

    const driver = await this.save(
      this.drivers.create({
        tenantId: user.tenantId,
        branchId: dto.branchId,
        code: await this.sequences.next(user.tenantId, 'DRV'),
        fullName: dto.fullName,
        phone: phone!,
        email: dto.email || null,
        licenceNumber: dto.licenceNumber,
        licenceClass: dto.licenceClass || null,
        licenceIssuedAt: dto.licenceIssuedAt ?? null,
        licenceExpiresAt: dto.licenceExpiresAt,
        employmentType: dto.employmentType,
        emergencyContactName: dto.emergencyContactName || null,
        emergencyContactPhone: emergencyPhone,
        createdBy: user.userId,
      }),
    );
    await this.record(user, 'driver.created', driver.id, { code: driver.code, fullName: driver.fullName });
    return driver;
  }

  async update(user: AuthUser, id: string, dto: UpdateDriverDto, scope: BranchScope = 'all'): Promise<Driver> {
    const driver = await this.get(user.tenantId, id, scope);
    const changes = withoutUndefined(dto);

    if (changes.branchId && changes.branchId !== driver.branchId) await this.assertBranchUsable(user.tenantId, changes.branchId, scope);
    assertDates(changes.licenceIssuedAt ?? driver.licenceIssuedAt, changes.licenceExpiresAt ?? driver.licenceExpiresAt);
    if (changes.licenceNumber && changes.licenceNumber !== driver.licenceNumber) await this.assertLicenceFree(user.tenantId, changes.licenceNumber);
    if (changes.phone) changes.phone = (await this.phone(user.tenantId, changes.phone)) ?? undefined;
    if (changes.emergencyContactPhone !== undefined) {
      changes.emergencyContactPhone = changes.emergencyContactPhone ? ((await this.phone(user.tenantId, changes.emergencyContactPhone)) ?? undefined) : (null as any);
    }

    Object.assign(driver, changes);
    const saved = await this.save(driver);
    await this.record(user, 'driver.updated', id, { fields: Object.keys(changes) });
    return saved;
  }

  /** Only available <-> off duty. "On trip" belongs to Shipments. */
  async setAvailability(user: AuthUser, id: string, availability: DriverAvailability, scope: BranchScope = 'all') {
    const driver = await this.get(user.tenantId, id, scope);
    if (availability === DriverAvailability.ON_TRIP || driver.availability === DriverAvailability.ON_TRIP) throw DriverErrors.onTripManual();
    if (driver.availability === availability) return driver;
    await this.drivers.update({ id, tenantId: user.tenantId }, { availability });
    await this.record(user, 'driver.availability_changed', id, { from: driver.availability, to: availability });
    return Object.assign(driver, { availability });
  }

  async suspend(user: AuthUser, id: string, reason: string | undefined, scope: BranchScope = 'all') {
    const driver = await this.get(user.tenantId, id, scope);
    if (!reason?.trim()) throw DriverErrors.suspensionReasonRequired();
    if (driver.status === DriverStatus.SUSPENDED) throw DriverErrors.alreadySuspended(driver.fullName);
    return this.setStatus(user, driver, DriverStatus.SUSPENDED, reason.trim());
  }

  async reinstate(user: AuthUser, id: string, scope: BranchScope = 'all') {
    const driver = await this.get(user.tenantId, id, scope);
    if (driver.status === DriverStatus.ACTIVE) throw DriverErrors.alreadyActive(driver.fullName);
    return this.setStatus(user, driver, DriverStatus.ACTIVE, null);
  }

  async deactivate(user: AuthUser, id: string, scope: BranchScope = 'all') {
    const driver = await this.get(user.tenantId, id, scope);
    if (driver.status === DriverStatus.INACTIVE) throw DriverErrors.alreadyInactive(driver.fullName);
    if (driver.availability === DriverAvailability.ON_TRIP) throw DriverErrors.onTrip(driver.fullName);
    return this.setStatus(user, driver, DriverStatus.INACTIVE, null);
  }

  /** For Shipments only: the driver has left on a trip. */
  async markOnTrip(manager: EntityManager, tenantId: string, id: string) {
    await manager.update(Driver, { id, tenantId }, { availability: DriverAvailability.ON_TRIP });
  }

  /** For Shipments only: the trip ended, the driver is free again. */
  async markAvailable(manager: EntityManager, tenantId: string, id: string) {
    await manager.update(Driver, { id, tenantId, availability: DriverAvailability.ON_TRIP }, { availability: DriverAvailability.AVAILABLE });
  }

  // ================================================================ helpers

  private async setStatus(user: AuthUser, driver: Driver, status: DriverStatus, reason: string | null) {
    await this.drivers.update({ id: driver.id, tenantId: user.tenantId }, { status, suspensionReason: reason });
    await this.record(user, `driver.${status === DriverStatus.ACTIVE ? 'reinstated' : status === DriverStatus.SUSPENDED ? 'suspended' : 'deactivated'}`, driver.id, reason ? { reason } : undefined);
    return Object.assign(driver, { status, suspensionReason: reason });
  }

  /** The branch must be in the caller's scope (else "not found") and active. */
  private async assertBranchUsable(tenantId: string, branchId: string, scope: BranchScope) {
    const branch = await this.branches.get(tenantId, branchId, scope);
    if (branch.status !== BranchStatus.ACTIVE) throw BranchErrors.inactive(branch.name);
  }

  private async assertLicenceFree(tenantId: string, licence: string) {
    const existing = await this.findByLicence(tenantId, licence);
    if (existing) throw DriverErrors.licenceTaken(licence, existing.fullName);
  }

  private async save(driver: Driver): Promise<Driver> {
    try {
      return await this.drivers.save(driver);
    } catch (err) {
      if (err instanceof QueryFailedError && (err as any).driverError?.code === PG_UNIQUE_VIOLATION) throw DriverErrors.licenceTaken(driver.licenceNumber);
      throw err;
    }
  }

  private async phone(tenantId: string, raw: string) {
    return this.settings.normalisePhone(raw, (await this.settings.getOrganisation(tenantId)).country);
  }

  private record(user: AuthUser, action: string, id: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'driver', entityId: id, details });
  }
}

/** Branch filter: within the caller's scope, narrowed to one branch if asked. */
function branchWhere(scope: BranchScope, branchId?: string): FindOptionsWhere<Driver> {
  if (scope === 'all') return branchId ? { branchId } : {};
  return { branchId: In(branchId ? scope.filter((id) => id === branchId) : scope) };
}

function assertDates(issued: string | null | undefined, expires: string) {
  if (issued && expires <= issued) throw DriverErrors.licenceDatesInvalid();
}

/** PATCH bodies: drop keys that weren't sent (class-transformer creates them as undefined). */
function withoutUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Matches name, code, phone or licence number. */
const searchWhere = (base: FindOptionsWhere<Driver>, q?: string, hidden: string[] = []) =>
  q ? ['fullName', 'code', ...(hidden.includes('staff') ? [] : ['phone']), ...(hidden.includes('numbers') ? [] : ['licenceNumber'])].map((f) => ({ ...base, [f]: ILike(`%${escapeLike(q)}%`) })) : base;
