/**
 * MaintenanceService: vehicle document types, documents, service schedules, service records,
 * and the "due soon" list.
 *
 * Rules:
 *  - Each business starts with Insurance, Roadworthiness and Vehicle licence (all required).
 *  - A document is expired when today is after expires_at (worked out, never stale).
 *  - "Replace" records a renewal; the old document becomes "replaced" and stops counting.
 *  - Recording a service against a schedule moves its last-done date/km and recalculates the next due.
 *  - The vehicle's odometer goes up with a higher service reading, never down.
 *
 * The vehicle checks (exists, branch scope) are done by VehiclesService.get(), passed in by the controller.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThanOrEqual, QueryFailedError, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SettingsService } from '../settings/settings.service';
import {
  CreateDocumentDto,
  CreateDocumentTypeDto,
  CreateScheduleDto,
  CreateServiceRecordDto,
  ReplaceDocumentDto,
  UpdateDocumentTypeDto,
  UpdateScheduleDto,
} from './dto/vehicle.dto';
import { DocumentStatus, ServiceRecord, ServiceSchedule, Vehicle, VehicleDocument, VehicleDocumentType } from './entities/vehicle.entity';
import { VehicleErrors } from './vehicles.errors';

export const DEFAULT_DOCUMENT_TYPES = ['Insurance', 'Roadworthiness', 'Vehicle licence'];

/** Today as YYYY-MM-DD (UTC), plus `days`. */
export const isoDay = (days = 0) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Why a vehicle's documents stop it taking a trip on `date`, or null if they don't. */
export type DocumentProblem = { kind: 'missing' | 'expired'; typeName: string; expiresAt?: string } | null;

@Injectable()
export class MaintenanceService {
  constructor(
    @InjectRepository(Vehicle) private readonly vehicles: Repository<Vehicle>,
    @InjectRepository(VehicleDocumentType) private readonly types: Repository<VehicleDocumentType>,
    @InjectRepository(VehicleDocument) private readonly documents: Repository<VehicleDocument>,
    @InjectRepository(ServiceSchedule) private readonly schedules: Repository<ServiceSchedule>,
    @InjectRepository(ServiceRecord) private readonly records: Repository<ServiceRecord>,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  // ========================================================= document types

  /** The business's document types, creating the defaults the first time. None is required until the business ticks it: a missing one is only a warning. */
  async listTypes(tenantId: string): Promise<VehicleDocumentType[]> {
    let rows = await this.types.find({ where: { tenantId }, order: { name: 'ASC' } });
    if (rows.length === 0) {
      try {
        await this.types.insert(DEFAULT_DOCUMENT_TYPES.map((name) => ({ tenantId, name, isRequired: false })));
      } catch (err) {
        if (!isUniqueViolation(err)) throw err; // two requests created them at once
      }
      rows = await this.types.find({ where: { tenantId }, order: { name: 'ASC' } });
    }
    return rows;
  }

  async createType(user: AuthUser, dto: CreateDocumentTypeDto) {
    await this.listTypes(user.tenantId); // make sure the defaults exist first
    await this.assertTypeNameFree(user.tenantId, dto.name);
    const type = await this.saveType(this.types.create({ tenantId: user.tenantId, name: dto.name, isRequired: dto.isRequired ?? false }));
    await this.record(user, 'vehicle_document_type.created', 'vehicle_document_type', type.id, { name: type.name, isRequired: type.isRequired });
    return type;
  }

  async updateType(user: AuthUser, id: string, dto: UpdateDocumentTypeDto) {
    const type = await this.getType(user.tenantId, id);
    const changes = withoutUndefined(dto);
    if (changes.name && changes.name.toLowerCase() !== type.name.toLowerCase()) await this.assertTypeNameFree(user.tenantId, changes.name);
    Object.assign(type, changes);
    const saved = await this.saveType(type);
    await this.record(user, 'vehicle_document_type.updated', 'vehicle_document_type', id, changes);
    return saved;
  }

  private async getType(tenantId: string, id: string) {
    const type = await this.types.findOne({ where: { id, tenantId } });
    if (!type) throw VehicleErrors.documentTypeNotFound();
    return type;
  }

  // ============================================================== documents

  /** Current documents first, each with `expired` worked out for today. */
  async listDocuments(vehicle: Vehicle) {
    const [docs, types] = await Promise.all([
      this.documents.find({ where: { tenantId: vehicle.tenantId, vehicleId: vehicle.id }, order: { status: 'ASC', expiresAt: 'DESC' } }),
      this.listTypes(vehicle.tenantId),
    ]);
    const today = isoDay();
    return docs.map((d) => ({ ...d, typeName: types.find((t) => t.id === d.documentTypeId)?.name ?? null, expired: d.expiresAt < today }));
  }

  /** Adds a document. An older current one of the same type is marked replaced. */
  async addDocument(user: AuthUser, vehicle: Vehicle, dto: CreateDocumentDto) {
    const type = await this.getType(user.tenantId, dto.documentTypeId);
    assertDocDates(dto.issuedAt, dto.expiresAt);
    await this.documents.update(
      { tenantId: user.tenantId, vehicleId: vehicle.id, documentTypeId: type.id, status: DocumentStatus.CURRENT },
      { status: DocumentStatus.REPLACED },
    );
    const doc = await this.documents.save(
      this.documents.create({
        tenantId: user.tenantId,
        vehicleId: vehicle.id,
        documentTypeId: type.id,
        documentNumber: dto.documentNumber || null,
        issuedAt: dto.issuedAt ?? null,
        expiresAt: dto.expiresAt,
      }),
    );
    await this.record(user, 'vehicle_document.added', 'vehicle', vehicle.id, { type: type.name, expiresAt: doc.expiresAt });
    return { ...doc, typeName: type.name, expired: doc.expiresAt < isoDay() };
  }

  /** A renewal of one specific document. */
  async replaceDocument(user: AuthUser, vehicle: Vehicle, documentId: string, dto: ReplaceDocumentDto) {
    const old = await this.documents.findOne({ where: { id: documentId, tenantId: user.tenantId, vehicleId: vehicle.id } });
    if (!old) throw VehicleErrors.documentNotFound();
    if (old.status === DocumentStatus.REPLACED) throw VehicleErrors.documentAlreadyReplaced();
    return this.addDocument(user, vehicle, { ...dto, documentTypeId: old.documentTypeId });
  }

  /**
   * The first reason the vehicles' documents block a trip on `date`, per vehicle.
   * Only required types count. One query for all vehicles, so `assignable` stays fast.
   */
  async documentProblems(tenantId: string, vehicleIds: string[], date = isoDay()): Promise<Map<string, DocumentProblem>> {
    const required = (await this.listTypes(tenantId)).filter((t) => t.isRequired);
    const docs = vehicleIds.length
      ? await this.documents.find({ where: { tenantId, vehicleId: In(vehicleIds), status: DocumentStatus.CURRENT } })
      : [];
    const result = new Map<string, DocumentProblem>();
    for (const vehicleId of vehicleIds) {
      let problem: DocumentProblem = null;
      for (const type of required) {
        const doc = docs.find((d) => d.vehicleId === vehicleId && d.documentTypeId === type.id);
        if (!doc) problem = { kind: 'missing', typeName: type.name };
        else if (doc.expiresAt < date) problem = { kind: 'expired', typeName: type.name, expiresAt: doc.expiresAt };
        if (problem) break;
      }
      result.set(vehicleId, problem);
    }
    return result;
  }

  // ============================================================== schedules

  listSchedules(vehicle: Vehicle) {
    return this.schedules.find({ where: { tenantId: vehicle.tenantId, vehicleId: vehicle.id }, order: { name: 'ASC' } });
  }

  async createSchedule(user: AuthUser, vehicle: Vehicle, dto: CreateScheduleDto) {
    if (!dto.intervalDays && !dto.intervalKm) throw VehicleErrors.intervalRequired();
    const schedule = this.schedules.create({
      tenantId: user.tenantId,
      vehicleId: vehicle.id,
      name: dto.name,
      intervalDays: dto.intervalDays ?? null,
      intervalKm: dto.intervalKm ?? null,
      lastDoneAt: dto.lastDoneAt ?? isoDay(),
      lastDoneKm: dto.lastDoneKm ?? vehicle.odometerKm,
    });
    const saved = await this.schedules.save(withNextDue(schedule));
    await this.record(user, 'service_schedule.created', 'vehicle', vehicle.id, { scheduleId: saved.id, name: saved.name });
    return saved;
  }

  async updateSchedule(user: AuthUser, vehicle: Vehicle, scheduleId: string, dto: UpdateScheduleDto) {
    const schedule = await this.getSchedule(vehicle, scheduleId);
    Object.assign(schedule, withoutUndefined(dto));
    if (!schedule.intervalDays && !schedule.intervalKm) throw VehicleErrors.intervalRequired();
    const saved = await this.schedules.save(withNextDue(schedule));
    await this.record(user, 'service_schedule.updated', 'vehicle', vehicle.id, { scheduleId, changes: withoutUndefined(dto) });
    return saved;
  }

  private async getSchedule(vehicle: Vehicle, id: string) {
    const schedule = await this.schedules.findOne({ where: { id, tenantId: vehicle.tenantId, vehicleId: vehicle.id } });
    if (!schedule) throw VehicleErrors.scheduleNotFound();
    return schedule;
  }

  // ======================================================== service records

  listRecords(vehicle: Vehicle) {
    return this.records.find({ where: { tenantId: vehicle.tenantId, vehicleId: vehicle.id }, order: { servicedAt: 'DESC', createdAt: 'DESC' } });
  }

  async recordService(user: AuthUser, vehicle: Vehicle, dto: CreateServiceRecordDto) {
    const schedule = dto.scheduleId ? await this.getSchedule(vehicle, dto.scheduleId) : null;
    const currency = (await this.settings.getOrganisation(user.tenantId)).currency;

    const record = await this.records.save(
      this.records.create({
        tenantId: user.tenantId,
        vehicleId: vehicle.id,
        scheduleId: schedule?.id ?? null,
        servicedAt: dto.servicedAt,
        odometerKm: dto.odometerKm,
        workDone: dto.workDone,
        workshop: dto.workshop || null,
        cost: dto.cost ?? null,
        currency,
        recordedBy: user.userId,
      }),
    );
    // Move the schedule on, unless this is an older service than the one it already knows about.
    if (schedule && dto.servicedAt >= schedule.lastDoneAt) {
      Object.assign(schedule, { lastDoneAt: dto.servicedAt, lastDoneKm: dto.odometerKm });
      await this.schedules.save(withNextDue(schedule));
    }
    // A higher reading moves the vehicle's odometer up (an old service can't move it down).
    if (dto.odometerKm > vehicle.odometerKm) {
      await this.vehicles.update({ id: vehicle.id, tenantId: user.tenantId }, { odometerKm: dto.odometerKm });
    }
    await this.record(user, 'service.recorded', 'vehicle', vehicle.id, { recordId: record.id, scheduleId: record.scheduleId, odometerKm: record.odometerKm });
    return record;
  }

  // ================================================================ due soon

  /** Services and documents due within `days` (or `km` for services), overdue included. */
  async due(tenantId: string, vehicles: Vehicle[], days: number, km: number) {
    if (vehicles.length === 0) return { services: [], documents: [] };
    const ids = vehicles.map((v) => v.id);
    const byId = new Map(vehicles.map((v) => [v.id, v]));
    const until = isoDay(days);
    const today = isoDay();

    const [schedules, docs, types] = await Promise.all([
      this.schedules.find({ where: { tenantId, vehicleId: In(ids) } }),
      this.documents.find({ where: { tenantId, vehicleId: In(ids), status: DocumentStatus.CURRENT, expiresAt: LessThanOrEqual(until) } }),
      this.listTypes(tenantId),
    ]);

    const services = schedules
      .filter((s) => {
        const odometer = byId.get(s.vehicleId)!.odometerKm;
        return (s.nextDueAt !== null && s.nextDueAt <= until) || (s.nextDueKm !== null && s.nextDueKm - odometer <= km);
      })
      .map((s) => {
        const v = byId.get(s.vehicleId)!;
        const overdue = (s.nextDueAt !== null && s.nextDueAt < today) || (s.nextDueKm !== null && s.nextDueKm <= v.odometerKm);
        return { vehicleId: v.id, registrationNumber: v.registrationNumber, scheduleId: s.id, name: s.name, nextDueAt: s.nextDueAt, nextDueKm: s.nextDueKm, odometerKm: v.odometerKm, overdue };
      });

    const documents = docs.map((d) => {
      const v = byId.get(d.vehicleId)!;
      return { vehicleId: v.id, registrationNumber: v.registrationNumber, documentId: d.id, typeName: types.find((t) => t.id === d.documentTypeId)?.name ?? null, expiresAt: d.expiresAt, expired: d.expiresAt < today };
    });

    return { services, documents };
  }

  // ================================================================ helpers

  private async assertTypeNameFree(tenantId: string, name: string) {
    const all = await this.types.find({ where: { tenantId } });
    if (all.some((t) => t.name.toLowerCase() === name.toLowerCase())) throw VehicleErrors.documentTypeNameTaken(name);
  }

  private async saveType(type: VehicleDocumentType) {
    try {
      return await this.types.save(type);
    } catch (err) {
      if (isUniqueViolation(err)) throw VehicleErrors.documentTypeNameTaken(type.name);
      throw err;
    }
  }

  private record(user: AuthUser, action: string, entityType: string, entityId: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType, entityId, details });
  }
}

/** next due = last done + interval (days and/or km). */
function withNextDue(s: ServiceSchedule): ServiceSchedule {
  s.nextDueAt = s.intervalDays ? addDays(s.lastDoneAt, s.intervalDays) : null;
  s.nextDueKm = s.intervalKm ? s.lastDoneKm + s.intervalKm : null;
  return s;
}

function assertDocDates(issued: string | undefined, expires: string) {
  if (issued && expires <= issued) throw VehicleErrors.documentDatesInvalid();
}

function withoutUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const isUniqueViolation = (err: unknown) => err instanceof QueryFailedError && (err as any).driverError?.code === '23505';
