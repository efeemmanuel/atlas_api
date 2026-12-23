/**
 * Branch = an office or regional unit of a business (e.g. Lagos, Abuja).
 * Warehouses, staff, orders and vehicles will belong to a branch.
 *
 * Every business has one default branch ("Head Office") so records always
 * have a branch, even when Branch management is switched off.
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';
import { Address } from '../../settings/entities/organisation-settings.entity';

export enum BranchStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
}

@Entity('branches')
@Index(['tenantId', 'code'], { unique: true }) // a code is unique within one business only
export class Branch extends TenantBaseEntity {
  // Short code, always uppercase, e.g. "LAG".
  @Column({ length: 10 })
  code: string;

  @Column({ length: 150 })
  name: string;

  @Column({ type: 'jsonb', default: {} })
  address: Address;

  @Column({ name: 'contact_name', type: 'varchar', length: 150, nullable: true })
  contactName: string | null;

  // International format, e.g. +2348031234567.
  @Column({ name: 'contact_phone', type: 'varchar', length: 20, nullable: true })
  contactPhone: string | null;

  @Column({ name: 'contact_email', type: 'varchar', length: 254, nullable: true })
  contactEmail: string | null;

  @Column({ name: 'is_default', default: false })
  isDefault: boolean;

  @Column({ type: 'enum', enum: BranchStatus, default: BranchStatus.ACTIVE })
  status: BranchStatus;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;
}
