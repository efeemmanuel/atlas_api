/**
 * DriversService: the people who drive the vehicles.
 *
 * Rules:
 *  - Everything is filtered by the caller's business, and by branch scope
 *    (a driver outside the caller's branches looks like "not found").
 *  - Codes are given by the system (DRV-00001). Licence numbers are unique within a business.
 *  - Whether a licence is needed follows the kind of business (settings/form-fields.ts). Without one nothing is checked; an expired one always stops.
 *  - Phone is required (delivery links go to it) and saved in international format.
 *  - Suspending needs a reason. "On trip" is set by Shipments, never by hand.
 *  - assertAssignable() is what Shipments will call before giving a driver a trip.
 *  - Every change goes to the audit log.
 */
import { statusCounts } from '../../common/summary/status-counts';
import { claimUnchanged } from '../../common/unchanged';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, FindOptionsWhere, ILike, In, IsNull, LessThanOrEqual, MoreThanOrEqual, Or, QueryFailedError, Raw, Repository } from 'typeorm';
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
      ...(query.employment?.length && { employmentType: In(query.employment) }),
      ...(query.licenceClasses?.length && { licenceClass: In(query.licenceClasses) }),
    };
    const more = moreWhere(tenantId, query, scope);
    if (more) base.id = Raw((alias) => `${alias} IN (${more.sql})`, more.params);
    const [data, total] = await this.drivers.findAndCount({
      where: searchWhere(base, query.q, hidden),
      order: query.sort === 'newest' ? { createdAt: 'DESC' } : query.sort === 'licence' ? { licenceExpiresAt: 'ASC' } : { fullName: 'ASC' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    });
    return { data: await this.withWork(tenantId, data), total, page: query.page, limit: query.limit };
  }

  /** Each driver's last 30 days, for the list: deliveries, on time, failed, last trip. */
  private async withWork(tenantId: string, drivers: Driver[]) {
    if (!drivers.length) return [];
    const rows: { id: string; trips: number; on_time: number; failed: number; last: Date | null }[] = await this.drivers.query(`${WORK}
      SELECT d AS id, trips, on_time, failed, last FROM work WHERE d = ANY($2)`, [tenantId, drivers.map((d) => d.id)]);
    const by = new Map(rows.map((r) => [r.id, r]));
    return drivers.map((d) => {
      const w = by.get(d.id);
      return { ...d, work: { trips: Number(w?.trips ?? 0), onTime: w && Number(w.trips) ? Math.round((Number(w.on_time) / Number(w.trips)) * 100) : null, failed: Number(w?.failed ?? 0), lastTripAt: w?.last ?? null } };
    });
  }

  /** Licence classes in use, for the filter. */
  async licenceClasses(tenantId: string, scope: BranchScope = 'all') {
    const rows: { c: string }[] = await this.drivers.query(
      `SELECT DISTINCT licence_class AS c FROM drivers WHERE tenant_id = $1 AND licence_class IS NOT NULL AND licence_class <> '' AND ($2::uuid[] IS NULL OR branch_id = ANY($2)) ORDER BY 1`,
      [tenantId, scope === 'all' ? null : scope],
    );
    return rows.map((r) => r.c);
  }

  /** Drivers who can take a trip on the given date: active, available, licence valid. */
  assignable(tenantId: string, query: AssignableQuery, scope: BranchScope = 'all', hidden: string[] = []) {
    const base: FindOptionsWhere<Driver> = {
      tenantId,
      ...branchWhere(scope, query.branchId),
      status: DriverStatus.ACTIVE,
      availability: query.onTripToo === 'true' ? In([DriverAvailability.AVAILABLE, DriverAvailability.ON_TRIP]) : DriverAvailability.AVAILABLE,
      licenceExpiresAt: Or(IsNull(), MoreThanOrEqual(query.date ?? isoDay())),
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
    if (d.licenceExpiresAt && d.licenceExpiresAt < date) throw DriverErrors.licenceExpired(d.fullName, d.licenceExpiresAt);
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
    await this.settings.assertFields(user.tenantId, 'rider', dto);
    assertDates(dto.licenceIssuedAt, dto.licenceExpiresAt);
    if (dto.licenceNumber) await this.assertLicenceFree(user.tenantId, dto.licenceNumber);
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
        licenceNumber: dto.licenceNumber || null,
        licenceClass: dto.licenceClass || null,
        licenceIssuedAt: dto.licenceIssuedAt ?? null,
        licenceExpiresAt: dto.licenceExpiresAt || null,
        employmentType: dto.employmentType,
        emergencyContactName: dto.emergencyContactName || null,
        emergencyContactPhone: emergencyPhone,
        createdBy: user.userId,
      }),
    );
    await this.record(user, 'driver.created', driver.id, { code: driver.code, fullName: driver.fullName });
    return driver;
  }

  async update(user: AuthUser, id: string, { updatedAt, ...dto }: UpdateDriverDto, scope: BranchScope = 'all'): Promise<Driver> {
    const driver = await this.get(user.tenantId, id, scope);
    const changes = withoutUndefined(dto);

    if (changes.branchId && changes.branchId !== driver.branchId) await this.assertBranchUsable(user.tenantId, changes.branchId, scope);
    await this.settings.assertFields(user.tenantId, 'rider', { ...driver, ...changes }, changes);
    assertDates(changes.licenceIssuedAt ?? driver.licenceIssuedAt, changes.licenceExpiresAt ?? driver.licenceExpiresAt);
    if (changes.licenceNumber && changes.licenceNumber !== driver.licenceNumber) await this.assertLicenceFree(user.tenantId, changes.licenceNumber);
    if (changes.phone) changes.phone = (await this.phone(user.tenantId, changes.phone)) ?? undefined;
    if (changes.emergencyContactPhone !== undefined) {
      changes.emergencyContactPhone = changes.emergencyContactPhone ? ((await this.phone(user.tenantId, changes.emergencyContactPhone)) ?? undefined) : (null as any);
    }

    await claimUnchanged(this.drivers.manager, 'drivers', { id, tenantId: user.tenantId }, updatedAt, driver);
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
    const gone = await this.setStatus(user, driver, DriverStatus.INACTIVE, null);
    // Their vehicle is free for somebody else.
    await this.drivers.query('UPDATE vehicles SET assigned_driver_id = NULL, assigned_at = NULL WHERE tenant_id = $1 AND assigned_driver_id = $2', [user.tenantId, id]);
    return gone;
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
      if (err instanceof QueryFailedError && (err as any).driverError?.code === PG_UNIQUE_VIOLATION) throw DriverErrors.licenceTaken(driver.licenceNumber ?? '');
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

function assertDates(issued: string | null | undefined, expires: string | null | undefined) {
  if (issued && expires && expires <= issued) throw DriverErrors.licenceDatesInvalid();
}

/** PATCH bodies: drop keys that weren't sent (class-transformer creates them as undefined). */
function withoutUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Matches name, code, phone or licence number. */
const searchWhere = (base: FindOptionsWhere<Driver>, q?: string, hidden: string[] = []) =>
  q ? ['fullName', 'code', ...(hidden.includes('staff') ? [] : ['phone']), ...(hidden.includes('numbers') ? [] : ['licenceNumber'])].map((f) => ({ ...base, [f]: ILike(`%${escapeLike(q)}%`) })) : base;

/**
 * Every driver's last 30 days, from their shipments: $1 is the business. A delivery is on time when it came
 * before its promised time (shipments/late.ts) or no day was promised; failed counts failed and returned deliveries.
 */
const WORK = `WITH work AS (
  SELECT s.driver_id AS d,
    count(*) FILTER (WHERE s.status = 'delivered' AND s.delivered_at > now() - interval '30 days')::int AS trips,
    count(*) FILTER (WHERE s.status = 'delivered' AND s.delivered_at > now() - interval '30 days' AND s.on_time IS DISTINCT FROM false)::int AS on_time,
    count(*) FILTER (WHERE s.status IN ('delivery_failed', 'returned') AND coalesce(s.dispatched_at, s.created_at) > now() - interval '30 days')::int AS failed,
    max(coalesce(s.delivered_at, s.dispatched_at)) AS last
  FROM shipments s WHERE s.tenant_id = $1 AND s.driver_id IS NOT NULL AND s.dispatched_at IS NOT NULL GROUP BY s.driver_id)`;

/** The filters plain columns can't answer, as one "id IN (...)" with named parameters. Null = none asked. */
function moreWhere(tenantId: string, q: ListDriversQuery, scope: BranchScope): { sql: string; params: Record<string, unknown> } | null {
  const and: string[] = [], params: Record<string, unknown> = { t: tenantId };
  if (q.branchIds?.length) { and.push('x.branch_id = ANY(:branchIds)'); params.branchIds = scope === 'all' ? q.branchIds : q.branchIds.filter((b) => scope.includes(b)); }
  if (q.states?.length) {
    const or: string[] = [];
    const free = q.states.filter((s) => ['available', 'on_trip', 'off_duty'].includes(s)), gone = q.states.filter((s) => ['suspended', 'inactive'].includes(s));
    if (free.length) { or.push(`(x.status = 'active' AND x.availability::text = ANY(:free))`); params.free = free; }
    if (gone.length) { or.push('x.status::text = ANY(:gone)'); params.gone = gone; }
    and.push(`(${or.join(' OR ')})`);
  }
  if (q.licenceFrom) { and.push('x.licence_expires_at >= :licenceFrom'); params.licenceFrom = q.licenceFrom; }
  if (q.licenceTo) { and.push('x.licence_expires_at <= :licenceTo'); params.licenceTo = q.licenceTo; }
  if (q.addedFrom) { and.push(`(x.created_at AT TIME ZONE 'Africa/Lagos')::date >= :addedFrom`); params.addedFrom = q.addedFrom; }
  if (q.addedTo) { and.push(`(x.created_at AT TIME ZONE 'Africa/Lagos')::date <= :addedTo`); params.addedTo = q.addedTo; }
  const w: string[] = [];
  if (q.activity === 'week') w.push(`w.last > now() - interval '7 days'`);
  if (q.activity === 'month') w.push(`w.last > now() - interval '30 days'`);
  if (q.activity === 'idle') w.push(`w.last <= now() - interval '30 days'`);
  if (q.activity === 'never') w.push('w.d IS NULL');
  if (q.minTrips !== undefined) { w.push('coalesce(w.trips, 0) >= :minTrips'); params.minTrips = q.minTrips; }
  if (q.maxTrips !== undefined) { w.push('coalesce(w.trips, 0) <= :maxTrips'); params.maxTrips = q.maxTrips; }
  if (q.onTimeBelow !== undefined) { w.push('w.trips > 0 AND w.on_time * 100 < :onTimeBelow * w.trips'); params.onTimeBelow = q.onTimeBelow; }
  if (q.minFailed !== undefined) { w.push('coalesce(w.failed, 0) >= :minFailed'); params.minFailed = q.minFailed; }
  if (!and.length && !w.length) return null;
  const work = w.length ? `LEFT JOIN (${WORK.replace('WITH work AS (', '').replace(/\)$/, '').replaceAll('$1', ':t')}) w ON w.d = x.id` : '';
  return { sql: `SELECT x.id FROM drivers x ${work} WHERE x.tenant_id = :t${[...and, ...w].map((c) => ` AND ${c}`).join('')}`, params };
}
