/**
 * Vehicles and everything that keeps them on the road:
 *   vehicles                  the vehicle itself (belongs to a branch, which decides who sees it)
 *   vehicle_document_types    per business, e.g. Insurance; a vehicle can't go out without a required one, the others are a warning
 *   vehicle_documents         a vehicle's documents; "expired" is worked out from expires_at
 *   vehicle_service_schedules e.g. Oil change every 90 days or 5,000 km, with the next due date/km
 *   vehicle_service_records   each service done
 */
import { Column, Entity, Index, ValueTransformer } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';

const numeric: ValueTransformer = {
  to: (v: number | null | undefined) => v,
  from: (v: string | null) => (v === null ? null : Number(v)),
};

export enum VehicleType {
  TRUCK = 'truck',
  VAN = 'van',
  BUS = 'bus',
  TANKER = 'tanker',
  MOTORBIKE = 'motorbike',
  TRICYCLE = 'tricycle',
  BICYCLE = 'bicycle',
  PICKUP = 'pickup',
  TRAILER = 'trailer',
  CAR = 'car',
  OTHER = 'other',
}

export enum Ownership {
  OWNED = 'owned',
  LEASED = 'leased',
  EXTERNAL = 'external',
}

export enum VehicleAvailability {
  AVAILABLE = 'available',
  ON_TRIP = 'on_trip', // set by Shipments only
  UNAVAILABLE = 'unavailable',
}

export enum VehicleStatus {
  ACTIVE = 'active',
  IN_MAINTENANCE = 'in_maintenance',
  RETIRED = 'retired', // final
}

export enum DocumentStatus {
  CURRENT = 'current',
  REPLACED = 'replaced', // a renewal was recorded
}

@Entity('vehicles')
@Index(['tenantId', 'code'], { unique: true })
@Index(['tenantId', 'registrationNumber'], { unique: true })
export class Vehicle extends TenantBaseEntity {
  @Index()
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  /** VEH-00001, given by the system. */
  @Column({ length: 20 })
  code: string;

  /** Uppercase, e.g. KJA-123-XY. */
  @Column({ name: 'registration_number', length: 20 })
  registrationNumber: string;

  @Column({ type: 'enum', enum: VehicleType })
  type: VehicleType;

  @Column({ type: 'varchar', length: 50, nullable: true })
  make: string | null;

  @Column({ type: 'varchar', length: 50, nullable: true })
  model: string | null;

  @Column({ type: 'int', nullable: true })
  year: number | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  colour: string | null;

  @Column({ type: 'numeric', precision: 12, scale: 2, nullable: true, transformer: numeric })
  capacity: number | null;

  /** e.g. tonnes, litres, pallets */
  @Column({ name: 'capacity_unit', type: 'varchar', length: 20, nullable: true })
  capacityUnit: string | null;

  /** Km it should do on a litre. Null = Atlas learns it from its trips. */
  @Column({ name: 'km_per_litre', type: 'numeric', precision: 5, scale: 1, nullable: true, transformer: numeric })
  kmPerLitre: number | null;

  @Column({ type: 'enum', enum: Ownership, default: Ownership.OWNED })
  ownership: Ownership;

  /** Latest reading. Never goes down. */
  @Column({ name: 'odometer_km', type: 'int', default: 0 })
  odometerKm: number;

  @Column({ type: 'enum', enum: VehicleAvailability, default: VehicleAvailability.AVAILABLE })
  availability: VehicleAvailability;

  @Column({ type: 'enum', enum: VehicleStatus, default: VehicleStatus.ACTIVE })
  status: VehicleStatus;

  /** Whose vehicle it is from day to day, on a trip or not. A driver has at most one. Null = nobody's. */
  @Index({ unique: true })
  @Column({ name: 'assigned_driver_id', type: 'uuid', nullable: true })
  assignedDriverId: string | null;

  @Column({ name: 'assigned_at', type: 'timestamptz', nullable: true })
  assignedAt: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;
}

@Entity('vehicle_document_types')
@Index(['tenantId', 'name'], { unique: true })
export class VehicleDocumentType extends TenantBaseEntity {
  @Column({ length: 80 })
  name: string;

  /** A vehicle can't be assigned to a trip without a valid one. */
  @Column({ name: 'is_required', default: false })
  isRequired: boolean;
}

@Entity('vehicle_documents')
@Index(['vehicleId', 'documentTypeId'])
export class VehicleDocument extends TenantBaseEntity {
  @Column({ name: 'vehicle_id', type: 'uuid' })
  vehicleId: string;

  @Column({ name: 'document_type_id', type: 'uuid' })
  documentTypeId: string;

  @Column({ name: 'document_number', type: 'varchar', length: 60, nullable: true })
  documentNumber: string | null;

  @Column({ name: 'issued_at', type: 'date', nullable: true })
  issuedAt: string | null;

  /** YYYY-MM-DD. After this date the document is expired. */
  @Column({ name: 'expires_at', type: 'date' })
  expiresAt: string;

  @Column({ type: 'enum', enum: DocumentStatus, default: DocumentStatus.CURRENT })
  status: DocumentStatus;
}

@Entity('vehicle_service_schedules')
@Index(['vehicleId'])
export class ServiceSchedule extends TenantBaseEntity {
  @Column({ name: 'vehicle_id', type: 'uuid' })
  vehicleId: string;

  /** e.g. Oil change */
  @Column({ length: 100 })
  name: string;

  @Column({ name: 'interval_days', type: 'int', nullable: true })
  intervalDays: number | null;

  @Column({ name: 'interval_km', type: 'int', nullable: true })
  intervalKm: number | null;

  @Column({ name: 'last_done_at', type: 'date' })
  lastDoneAt: string;

  @Column({ name: 'last_done_km', type: 'int' })
  lastDoneKm: number;

  /** Calculated: last_done_at + interval_days. */
  @Column({ name: 'next_due_at', type: 'date', nullable: true })
  nextDueAt: string | null;

  /** Calculated: last_done_km + interval_km. */
  @Column({ name: 'next_due_km', type: 'int', nullable: true })
  nextDueKm: number | null;
}

@Entity('vehicle_service_records')
@Index(['vehicleId'])
export class ServiceRecord extends TenantBaseEntity {
  @Column({ name: 'vehicle_id', type: 'uuid' })
  vehicleId: string;

  /** Optional: the schedule this service completes. */
  @Column({ name: 'schedule_id', type: 'uuid', nullable: true })
  scheduleId: string | null;

  @Column({ name: 'serviced_at', type: 'date' })
  servicedAt: string;

  @Column({ name: 'odometer_km', type: 'int' })
  odometerKm: number;

  @Column({ name: 'work_done', length: 1000 })
  workDone: string;

  @Column({ type: 'varchar', length: 150, nullable: true })
  workshop: string | null;

  @Column({ type: 'numeric', precision: 14, scale: 2, nullable: true, transformer: numeric })
  cost: number | null;

  /** The business's currency when recorded, e.g. NGN. */
  @Column({ length: 3 })
  currency: string;

  @Column({ name: 'recorded_by', type: 'uuid', nullable: true })
  recordedBy: string | null;
}
