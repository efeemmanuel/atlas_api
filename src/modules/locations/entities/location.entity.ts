/**
 * A location is a physical place that holds stock: a warehouse, a store, a factory floor,
 * or a warehouse run by another company (third_party_warehouse, with an operator partner).
 *
 * Every location belongs to one branch, and that branch decides who can see it.
 */
import { Column, Entity, Index, ValueTransformer } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';
import { Address } from '../../settings/entities/organisation-settings.entity';

const numeric: ValueTransformer = {
  to: (v: number | null | undefined) => v,
  from: (v: string | null) => (v === null ? null : Number(v)),
};

export enum LocationType {
  WAREHOUSE = 'warehouse',
  STORE = 'store',
  FACTORY_FLOOR = 'factory_floor',
  THIRD_PARTY_WAREHOUSE = 'third_party_warehouse',
}

export enum LocationStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
}

@Entity('locations')
@Index(['tenantId', 'code'], { unique: true })
export class Location extends TenantBaseEntity {
  @Index()
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  /** Uppercase, e.g. "LAG-WH1". */
  @Column({ length: 20 })
  code: string;

  @Column({ length: 150 })
  name: string;

  @Column({ type: 'enum', enum: LocationType })
  type: LocationType;

  /** The partner who runs a third-party warehouse (null for every other type). */
  @Column({ name: 'operator_partner_id', type: 'uuid', nullable: true })
  operatorPartnerId: string | null;

  @Column({ type: 'jsonb', default: {} })
  address: Address;

  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: numeric })
  latitude: number | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: numeric })
  longitude: number | null;

  @Column({ name: 'contact_name', type: 'varchar', length: 150, nullable: true })
  contactName: string | null;

  @Column({ name: 'contact_phone', type: 'varchar', length: 20, nullable: true })
  contactPhone: string | null;

  @Column({ type: 'enum', enum: LocationStatus, default: LocationStatus.ACTIVE })
  status: LocationStatus;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;
}
