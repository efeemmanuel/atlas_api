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
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, FindOptionsWhere, ILike, In, QueryFailedError, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { BranchErrors } from '../branches/branches.errors';
import { BranchesService } from '../branches/branches.service';
import { BranchStatus } from '../branches/entities/branch.entity';
import { AssignableVehiclesQuery, CreateVehicleDto, DueQuery, ListVehiclesQuery, UpdateVehicleDto } from './dto/vehicle.dto';
import { Vehicle, VehicleAvailability, VehicleStatus } from './entities/vehicle.entity';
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
  ) {}

  // ================================================================== reads

  /** Counts by status, by availability (active vehicles) and by type, for the cards and chips. */
  /**
   * Command center: every active vehicle in scope with its current trip and the last position
   * a shipment event reported for it, plus mapped locations. Positions are only as live as the
   * events that carry them (no GPS feed yet).
   */
  async commandCenter(tenantId: string, branchId: string | undefined, scope: BranchScope = 'all') {
    const params: unknown[] = [tenantId];
    const arg = (v: unknown) => { params.push(v); return `$${params.length}`; };
    let where = `v.tenant_id = $1 AND v.status = 'active'`;
    if (scope !== 'all') where += ` AND v.branch_id = ANY(${arg(scope)}::uuid[])`;
    if (branchId) where += ` AND v.branch_id = ${arg(branchId)}`;
    const vehicles: any[] = await this.vehicles.query(
      `SELECT v.id, v.code, v.registration_number, v.type, v.make, v.model, v.availability,
              s.id AS shipment_id, s.number AS shipment_number, s.status AS shipment_status, s.receiver_name,
              s.expected_delivery_to::text AS expected_to, s.destination_address, d.full_name AS driver_name,
              e.latitude, e.longitude, e.occurred_at AS seen_at
       FROM vehicles v
       LEFT JOIN LATERAL (
         SELECT * FROM shipments x WHERE x.tenant_id = v.tenant_id AND x.vehicle_id = v.id
           AND x.status IN ('assigned','ready','dispatched','in_transit','delivery_failed')
         ORDER BY x.updated_at DESC LIMIT 1) s ON true
       LEFT JOIN drivers d ON d.id = s.driver_id
       LEFT JOIN LATERAL (
         SELECT ev.latitude, ev.longitude, ev.occurred_at FROM shipment_events ev
         JOIN shipments y ON y.id = ev.shipment_id
         WHERE y.tenant_id = v.tenant_id AND y.vehicle_id = v.id AND ev.latitude IS NOT NULL
         ORDER BY ev.occurred_at DESC LIMIT 1) e ON true
       WHERE ${where}
       ORDER BY v.registration_number`,
      params,
    );
    const lp: unknown[] = [tenantId];
    const larg = (v: unknown) => { lp.push(v); return `$${lp.length}`; };
    let lw = 'tenant_id = $1 AND latitude IS NOT NULL AND longitude IS NOT NULL';
    if (scope !== 'all') lw += ` AND branch_id = ANY(${larg(scope)}::uuid[])`;
    if (branchId) lw += ` AND branch_id = ${larg(branchId)}`;
    const locations: any[] = await this.vehicles.query(`SELECT id, code, name, latitude, longitude FROM locations WHERE ${lw} ORDER BY name`, lp);
    const n = (x: unknown) => (x === null || x === undefined ? null : Number(x));
    return {
      vehicles: vehicles.map((r) => {
        const a = r.destination_address;
        return {
          id: r.id,
          code: r.code,
          registration: r.registration_number,
          type: r.type,
          name: [r.make, r.model].filter(Boolean).join(' ') || null,
          availability: r.availability,
          driverName: r.driver_name,
          shipment: r.shipment_id
            ? {
                id: r.shipment_id,
                number: r.shipment_number,
                status: r.shipment_status,
                receiverName: r.receiver_name,
                expectedTo: r.expected_to,
                destination: a ? { text: [a.line1, a.city, a.state].filter(Boolean).join(', '), latitude: n(a.latitude), longitude: n(a.longitude) } : null,
              }
            : null,
          position: r.latitude !== null ? { latitude: n(r.latitude), longitude: n(r.longitude), at: r.seen_at } : null,
        };
      }),
      locations: locations.map((l) => ({ id: l.id, code: l.code, name: l.name, latitude: n(l.latitude), longitude: n(l.longitude) })),
    };
  }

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
      where: searchWhere({ tenantId, ...branchWhere(scope, query.branchId), status: VehicleStatus.ACTIVE, availability: VehicleAvailability.AVAILABLE }, query.q),
      order: { registrationNumber: 'ASC' },
    });
    const problems = await this.maintenance.documentProblems(tenantId, candidates.map((v) => v.id), query.date);
    return candidates.filter((v) => !problems.get(v.id)).slice(0, query.limit);
  }

  /** For Shipments: refuses with the exact reason a vehicle can't take a trip on `date`. */
  async assertAssignable(tenantId: string, id: string, date = isoDay()): Promise<Vehicle> {
    const v = await this.get(tenantId, id);
    if (v.status === VehicleStatus.RETIRED) throw VehicleErrors.retired(v.registrationNumber);
    if (v.status === VehicleStatus.IN_MAINTENANCE) throw VehicleErrors.inMaintenance(v.registrationNumber);
    if (v.availability === VehicleAvailability.ON_TRIP) throw VehicleErrors.onTrip(v.registrationNumber);
    if (v.availability === VehicleAvailability.UNAVAILABLE) throw VehicleErrors.unavailable(v.registrationNumber);
    throwDocumentProblem(v, (await this.maintenance.documentProblems(tenantId, [v.id], date)).get(v.id) ?? null);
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

  async create(user: AuthUser, dto: CreateVehicleDto, scope: BranchScope = 'all'): Promise<Vehicle> {
    await this.assertBranchUsable(user.tenantId, dto.branchId, scope);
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
        ownership: dto.ownership,
        odometerKm: dto.odometerKm ?? 0,
        createdBy: user.userId,
      }),
    );
    await this.record(user, 'vehicle.created', vehicle.id, { code: vehicle.code, registrationNumber: vehicle.registrationNumber });
    return vehicle;
  }

  async update(user: AuthUser, id: string, dto: UpdateVehicleDto, scope: BranchScope = 'all'): Promise<Vehicle> {
    const vehicle = await this.get(user.tenantId, id, scope);
    const changes = withoutUndefined(dto);
    if (changes.branchId && changes.branchId !== vehicle.branchId) await this.assertBranchUsable(user.tenantId, changes.branchId, scope);
    if (changes.registrationNumber && changes.registrationNumber !== vehicle.registrationNumber) {
      await this.assertRegistrationFree(user.tenantId, changes.registrationNumber);
    }
    if (changes.odometerKm !== undefined && changes.odometerKm < vehicle.odometerKm) {
      throw VehicleErrors.odometerDecreased(changes.odometerKm, vehicle.odometerKm);
    }
    const before = { odometerKm: vehicle.odometerKm };
    Object.assign(vehicle, changes);
    const saved = await this.save(vehicle);
    await this.record(user, 'vehicle.updated', id, { fields: Object.keys(changes), ...(changes.odometerKm !== undefined && { odometerBefore: before.odometerKm }) });
    return saved;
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
    await this.vehicles.update({ id: v.id, tenantId: user.tenantId }, { status });
    await this.record(user, action, v.id);
    return Object.assign(v, { status });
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
