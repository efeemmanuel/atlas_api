/**
 * Drivers are records, not logins. They will act through delivery links (later module).
 * Each driver belongs to one branch, which decides who can see them.
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';

export enum EmploymentType {
  EMPLOYEE = 'employee',
  CONTRACTOR = 'contractor',
  PAYS_FOR_VEHICLE = 'pays_for_vehicle', // finds their own jobs and pays the business for the vehicle
  CLIENT = 'client', // works for a client who has the vehicle
}

export enum DriverAvailability {
  AVAILABLE = 'available',
  ON_TRIP = 'on_trip', // set by Shipments only
  OFF_DUTY = 'off_duty',
}

export enum DriverStatus {
  ACTIVE = 'active',
  SUSPENDED = 'suspended',
  INACTIVE = 'inactive',
}

@Entity('drivers')
@Index(['tenantId', 'code'], { unique: true })
@Index(['tenantId', 'licenceNumber'], { unique: true })
export class Driver extends TenantBaseEntity {
  @Index()
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  /** DRV-00001, given by the system. */
  @Column({ length: 20 })
  code: string;

  @Column({ name: 'full_name', length: 150 })
  fullName: string;

  /** International format; delivery links are sent here. */
  @Column({ length: 20 })
  phone: string;

  @Column({ type: 'varchar', length: 254, nullable: true })
  email: string | null;

  /** Uppercase, no spaces. Null: not filled in, where the forms don't ask for it (settings/form-fields.ts). */
  @Column({ name: 'licence_number', type: 'varchar', length: 30, nullable: true })
  licenceNumber: string | null;

  @Column({ name: 'licence_class', type: 'varchar', length: 20, nullable: true })
  licenceClass: string | null;

  @Column({ name: 'licence_issued_at', type: 'date', nullable: true })
  licenceIssuedAt: string | null;

  /** YYYY-MM-DD. An expired licence can't be assigned to a trip; one that isn't filled in doesn't stop anybody. */
  @Column({ name: 'licence_expires_at', type: 'date', nullable: true })
  licenceExpiresAt: string | null;

  @Column({ name: 'employment_type', type: 'enum', enum: EmploymentType, default: EmploymentType.EMPLOYEE })
  employmentType: EmploymentType;

  @Column({ name: 'emergency_contact_name', type: 'varchar', length: 150, nullable: true })
  emergencyContactName: string | null;

  @Column({ name: 'emergency_contact_phone', type: 'varchar', length: 20, nullable: true })
  emergencyContactPhone: string | null;

  @Column({ type: 'enum', enum: DriverAvailability, default: DriverAvailability.AVAILABLE })
  availability: DriverAvailability;

  @Column({ type: 'enum', enum: DriverStatus, default: DriverStatus.ACTIVE })
  status: DriverStatus;

  /** Required while suspended; cleared on reinstatement. */
  @Column({ name: 'suspension_reason', type: 'varchar', length: 300, nullable: true })
  suspensionReason: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;
}
