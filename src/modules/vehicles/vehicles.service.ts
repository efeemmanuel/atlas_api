/**
 * VehiclesService: the vehicles themselves, their status, and who can take a trip.
 *
 * Rules:
 *  - Filtered by business and branch scope (a vehicle outside your branches looks like "not found").
 *  - Codes are given by the system (VEH-00001). Registration numbers are unique within a business.
 *  - The odometer never goes down.
 *  - Status: active <-> in_maintenance, or retired (final). "On trip" is set by Shipments only.
 *  - A vehicle can take a trip only if it is active, available, and every required document is valid.
 *  - Every change goes to the audit log.
 */
import { statusCounts } from '../../common/summary/status-counts';
import { claimUnchanged } from '../../common/unchanged';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, FindOptionsWhere, ILike, In, QueryFailedError, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SettingsService } from '../settings/settings.service';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { BranchErrors } from '../branches/branches.errors';
import { BranchesService } from '../branches/branches.service';
import { BranchStatus } from '../branches/entities/branch.entity';
import { DriverErrors } from '../drivers/drivers.errors';
import { Driver, DriverStatus } from '../drivers/entities/driver.entity';
import { AssignableVehiclesQuery, AssignDriverDto, CreateVehicleDto, DueQuery, ListVehiclesQuery, UpdateVehicleDto } from './dto/vehicle.dto';
import { Vehicle, VehicleAvailability, VehicleStatus, VehicleType } from './entities/vehicle.entity';
import { DocumentProblem, MaintenanceService, isoDay } from './maintenance.service';
import { VehicleErrors } from './vehicles.errors';

@Injectable()
export class VehiclesService {
  constructor(
    @InjectRepository(Vehicle) private readonly vehicles: Repository<Vehicle>,
    private readonly maintenance: MaintenanceService,
    private readonly branches: BranchesService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  // ================================================================== reads

  /** Counts by status, by availability (active vehicles) and by type, for the cards and chips. */
  async summary(tenantId: string, branchId: string | undefined, scope: BranchScope = 'all') {
    const [status, availability, type] = await Promise.all([
      statusCounts(this.vehicles, tenantId, { scope, branchId }),
      statusCounts(this.vehicles, tenantId, { scope, branchId, statusColumn: 'availability', where: "x.status = 'active'" }),
      statusCounts(this.vehicles, tenantId, { scope, branchId, statusColumn: 'type', where: "x.status <> 'retired'" }),
    ]);
    return { byStatus: status.byStatus, total: status.total, byAvailability: availability.byStatus, byType: type.byStatus };
  }

  async list(tenantId: string, query: ListVehiclesQuery, scope: BranchScope = 'all') {
    const base: FindOptionsWhere<Vehicle> = {
      tenantId,
      ...branchWhere(scope, query.branchId),
      ...(query.type && { type: query.type }),
      ...(query.status && { status: query.status }),
      ...(query.availability && { availability: query.availability }),
    };
    const [data, total] = await this.vehicles.findAndCount({
      where: searchWhere(base, query.q),
      order: query.sort === 'newest' ? { createdAt: 'DESC' } : query.sort === 'odometer' ? { odometerKm: 'DESC' } : { registrationNumber: 'ASC' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    });
    return { data, total, page: query.page, limit: query.limit };
  }

  async get(tenantId: string, id: string, scope: BranchScope = 'all'): Promise<Vehicle> {
    const vehicle = await this.vehicles.findOne({ where: { id, tenantId } });
    if (!vehicle || (scope !== 'all' && !scope.includes(vehicle.branchId))) throw VehicleErrors.notFound();
    return vehicle;
  }

  findByRegistration(tenantId: string, reg: string) {
    return this.vehicles.findOne({ where: { tenantId, registrationNumber: reg } });
  }

  /** Vehicles that can take a trip on the date: active, available, required documents valid. */
  async assignable(tenantId: string, query: AssignableVehiclesQuery, scope: BranchScope = 'all') {
    const candidates = await this.vehicles.find({
      where: searchWhere({ tenantId, ...branchWhere(scope, query.branchId), status: VehicleStatus.ACTIVE, availability: query.onTripToo === 'true' ? In([VehicleAvailability.AVAILABLE, VehicleAvailability.ON_TRIP]) : VehicleAvailability.AVAILABLE }, query.q),
      order: { registrationNumber: 'ASC' },
    });
    const problems = await this.maintenance.documentProblems(tenantId, candidates.filter(needsPapers).map((v) => v.id), query.date);
    return candidates.filter((v) => !problems.get(v.id)).slice(0, query.limit);
  }

  /** For Shipments: refuses with the exact reason a vehicle can't take a trip on `date`. */
  async assertAssignable(tenantId: string, id: string, date = isoDay(), later = false): Promise<Vehicle> {
    const v = await this.get(tenantId, id);
    if (v.status === VehicleStatus.RETIRED) throw VehicleErrors.retired(v.registrationNumber);
    if (v.status === VehicleStatus.IN_MAINTENANCE) throw VehicleErrors.inMaintenance(v.registrationNumber);
    if (v.availability === VehicleAvailability.ON_TRIP && !later) throw VehicleErrors.onTrip(v.registrationNumber);
    if (v.availability === VehicleAvailability.UNAVAILABLE) throw VehicleErrors.unavailable(v.registrationNumber);
    if (needsPapers(v)) throwDocumentProblem(v, (await this.maintenance.documentProblems(tenantId, [v.id], date)).get(v.id) ?? null);
    return v;
  }

  /** Services and documents due soon, for the vehicles in the caller's branches. */
  async due(tenantId: string, query: DueQuery, scope: BranchScope = 'all') {
    const vehicles = await this.vehicles.find({
      where: { tenantId, ...branchWhere(scope, query.branchId), status: In([VehicleStatus.ACTIVE, VehicleStatus.IN_MAINTENANCE]) },
    });
    return this.maintenance.due(tenantId, vehicles, query.days, query.km);
  }

  // ================================================================= writes

  /** For a list from a file, before anything is saved. */
  assertFilledIn(tenantId: string, dto: CreateVehicleDto) {
    return this.settings.assertFields(tenantId, 'vehicle', dto);
  }

  async create(user: AuthUser, dto: CreateVehicleDto, scope: BranchScope = 'all'): Promise<Vehicle> {
    await this.assertBranchUsable(user.tenantId, dto.branchId, scope);
    await this.settings.assertFields(user.tenantId, 'vehicle', dto);
    await this.assertRegistrationFree(user.tenantId, dto.registrationNumber);

    const vehicle = await this.save(
      this.vehicles.create({
        tenantId: user.tenantId,
        branchId: dto.branchId,
        code: await this.sequences.next(user.tenantId, 'VEH'),
        registrationNumber: dto.registrationNumber,
        type: dto.type,
        make: dto.make || null,
        model: dto.model || null,
        year: dto.year ?? null,
        colour: dto.colour || null,
        capacity: dto.capacity ?? null,
        capacityUnit: dto.capacityUnit || null,
        kmPerLitre: dto.kmPerLitre ?? null,
        ownership: dto.ownership,
        odometerKm: dto.odometerKm ?? 0,
        createdBy: user.userId,
      }),
    );
    await this.record(user, 'vehicle.created', vehicle.id, { code: vehicle.code, registrationNumber: vehicle.registrationNumber });
    return vehicle;
  }

  async update(user: AuthUser, id: string, { updatedAt, ...dto }: UpdateVehicleDto, scope: BranchScope = 'all'): Promise<Vehicle> {
    const vehicle = await this.get(user.tenantId, id, scope);
    const changes = withoutUndefined(dto);
    if (changes.branchId && changes.branchId !== vehicle.branchId) await this.assertBranchUsable(user.tenantId, changes.branchId, scope);
    if (changes.registrationNumber && changes.registrationNumber !== vehicle.registrationNumber) {
      await this.assertRegistrationFree(user.tenantId, changes.registrationNumber);
    }
    if (changes.odometerKm !== undefined && changes.odometerKm < vehicle.odometerKm) {
      throw VehicleErrors.odometerDecreased(changes.odometerKm, vehicle.odometerKm);
    }
    await this.settings.assertFields(user.tenantId, 'vehicle', { ...vehicle, ...changes }, changes);
    const before = { odometerKm: vehicle.odometerKm };
    await claimUnchanged(this.vehicles.manager, 'vehicles', { id, tenantId: user.tenantId }, updatedAt, vehicle);
    Object.assign(vehicle, changes);
    const saved = await this.save(vehicle);
    await this.record(user, 'vehicle.updated', id, { fields: Object.keys(changes), ...(changes.odometerKm !== undefined && { odometerBefore: before.odometerKm }) });
    return saved;
  }

  /**
   * Gives the vehicle to a driver to keep, or takes it back (null). One driver a vehicle and one vehicle a driver: somebody who has another
   * is only moved when asked (`move`). A trip can still be given to anybody.
   */
  async assignDriver(user: AuthUser, id: string, dto: AssignDriverDto, scope: BranchScope = 'all', drivers: BranchScope = 'all') {
    const { tenantId } = user;
    const vehicle = await this.get(tenantId, id, scope);
    if (vehicle.status === VehicleStatus.RETIRED) throw VehicleErrors.retired(vehicle.registrationNumber);
    const { from, left, name } = await this.vehicles.manager.transaction(async (m) => {
      // Rider before vehicle, the same order as everywhere else (a delivery ending frees the rider, then the vehicle): never a deadlock between them.
      if (dto.driverId) await m.query('SELECT 1 FROM drivers WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [dto.driverId, tenantId]);
      const now = await m.findOne(Vehicle, { where: { id, tenantId }, lock: { mode: 'pessimistic_write' } });
      const from = now!.assignedDriverId;
      if (from === dto.driverId) return { from, left: null, name: null };
      if (!dto.driverId) {
        await m.update(Vehicle, { id, tenantId }, { assignedDriverId: null, assignedAt: null });
        return { from, left: null, name: null };
      }
      // Locked, so the same driver can't be given two vehicles at once.
      const driver = await m.findOne(Driver, { where: { id: dto.driverId, tenantId }, lock: { mode: 'pessimistic_write' } });
      if (!driver || (drivers !== 'all' && !drivers.includes(driver.branchId))) throw DriverErrors.notFound();
      if (driver.status !== DriverStatus.ACTIVE) throw VehicleErrors.driverNotActive(driver.fullName);
      const left = await m.findOne(Vehicle, { where: { tenantId, assignedDriverId: driver.id } });
      if (left && !dto.move) throw VehicleErrors.driverHasVehicle(driver.fullName, left.registrationNumber);
      // Their other vehicle may be in a branch this person doesn't work in.
      if (left && scope !== 'all' && !scope.includes(left.branchId)) throw VehicleErrors.driverHasVehicle(driver.fullName, left.registrationNumber);
      if (left) await m.update(Vehicle, { id: left.id, tenantId }, { assignedDriverId: null, assignedAt: null });
      await m.update(Vehicle, { id, tenantId }, { assignedDriverId: driver.id, assignedAt: new Date() });
      return { from, left, name: driver.fullName };
    });
    if (left) await this.record(user, 'vehicle.taken_back', left.id, { driverId: dto.driverId, driver: name });
    if (from !== dto.driverId) await this.record(user, dto.driverId ? 'vehicle.assigned' : 'vehicle.taken_back', id, { from, driverId: dto.driverId, driver: name });
    return this.get(tenantId, id, scope);
  }

  /** Only available <-> unavailable. "On trip" belongs to Shipments. */
  async setAvailability(user: AuthUser, id: string, availability: VehicleAvailability, scope: BranchScope = 'all') {
    const vehicle = await this.get(user.tenantId, id, scope);
    if (availability === VehicleAvailability.ON_TRIP || vehicle.availability === VehicleAvailability.ON_TRIP) throw VehicleErrors.onTripManual();
    if (vehicle.status === VehicleStatus.RETIRED) throw VehicleErrors.retired(vehicle.registrationNumber);
    if (vehicle.availability === availability) return vehicle;
    await this.vehicles.update({ id, tenantId: user.tenantId }, { availability });
    await this.record(user, 'vehicle.availability_changed', id, { from: vehicle.availability, to: availability });
    return Object.assign(vehicle, { availability });
  }

  async startMaintenance(user: AuthUser, id: string, scope: BranchScope = 'all') {
    const v = await this.get(user.tenantId, id, scope);
    if (v.status === VehicleStatus.RETIRED) throw VehicleErrors.retired(v.registrationNumber);
    if (v.status === VehicleStatus.IN_MAINTENANCE) throw VehicleErrors.inMaintenance(v.registrationNumber);
    if (v.availability === VehicleAvailability.ON_TRIP) throw VehicleErrors.onTrip(v.registrationNumber);
    return this.setStatus(user, v, VehicleStatus.IN_MAINTENANCE, 'vehicle.maintenance_started');
  }

  async endMaintenance(user: AuthUser, id: string, scope: BranchScope = 'all') {
    const v = await this.get(user.tenantId, id, scope);
    if (v.status !== VehicleStatus.IN_MAINTENANCE) throw VehicleErrors.notInMaintenance(v.registrationNumber);
    return this.setStatus(user, v, VehicleStatus.ACTIVE, 'vehicle.maintenance_ended');
  }

  /** Final: a retired vehicle stays on past records but never takes another trip. */
  async retire(user: AuthUser, id: string, scope: BranchScope = 'all') {
    const v = await this.get(user.tenantId, id, scope);
    if (v.status === VehicleStatus.RETIRED) throw VehicleErrors.retired(v.registrationNumber);
    if (v.availability === VehicleAvailability.ON_TRIP) throw VehicleErrors.onTrip(v.registrationNumber);
    return this.setStatus(user, v, VehicleStatus.RETIRED, 'vehicle.retired');
  }

  /** For Shipments only: the vehicle has left on a trip. */
  async markOnTrip(manager: EntityManager, tenantId: string, id: string) {
    await manager.update(Vehicle, { id, tenantId }, { availability: VehicleAvailability.ON_TRIP });
  }

  /** For Shipments only: the trip ended, the vehicle is free again. */
  async markAvailable(manager: EntityManager, tenantId: string, id: string) {
    await manager.update(Vehicle, { id, tenantId, availability: VehicleAvailability.ON_TRIP }, { availability: VehicleAvailability.AVAILABLE });
  }

  // ================================================================ helpers

  private async setStatus(user: AuthUser, v: Vehicle, status: VehicleStatus, action: string) {
    const free = status === VehicleStatus.RETIRED ? { assignedDriverId: null, assignedAt: null } : {};
    await this.vehicles.update({ id: v.id, tenantId: user.tenantId }, { status, ...free });
    await this.record(user, action, v.id);
    return Object.assign(v, { status, ...free });
  }

  private async assertBranchUsable(tenantId: string, branchId: string, scope: BranchScope) {
    const branch = await this.branches.get(tenantId, branchId, scope);
    if (branch.status !== BranchStatus.ACTIVE) throw BranchErrors.inactive(branch.name);
  }

  private async assertRegistrationFree(tenantId: string, reg: string) {
    const existing = await this.findByRegistration(tenantId, reg);
    if (existing) throw VehicleErrors.registrationTaken(reg, existing.code);
  }

  private async save(vehicle: Vehicle): Promise<Vehicle> {
    try {
      return await this.vehicles.save(vehicle);
    } catch (err) {
      if (err instanceof QueryFailedError && (err as any).driverError?.code === '23505') throw VehicleErrors.registrationTaken(vehicle.registrationNumber);
      throw err;
    }
  }

  private record(user: AuthUser, action: string, id: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'vehicle', entityId: id, details });
  }
}

/** A bicycle has no number plate, so no papers either. */
const needsPapers = (v: Vehicle) => v.type !== VehicleType.BICYCLE;

function throwDocumentProblem(v: Vehicle, problem: DocumentProblem) {
  if (problem?.kind === 'missing') throw VehicleErrors.documentMissing(v.registrationNumber, problem.typeName);
  if (problem?.kind === 'expired') throw VehicleErrors.documentExpired(v.registrationNumber, problem.typeName, problem.expiresAt!);
}

function branchWhere(scope: BranchScope, branchId?: string): FindOptionsWhere<Vehicle> {
  if (scope === 'all') return branchId ? { branchId } : {};
  return { branchId: In(branchId ? scope.filter((id) => id === branchId) : scope) };
}

function withoutUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Matches registration, code, make or model. */
const searchWhere = (base: FindOptionsWhere<Vehicle>, q?: string) =>
  q ? ['registrationNumber', 'code', 'make', 'model'].map((f) => ({ ...base, [f]: ILike(`%${escapeLike(q)}%`) })) : base;
