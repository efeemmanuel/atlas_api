/**
 * Tenant = one business using Atlas (e.g. "Chi Foods").
 * Every business record in the system points back to a tenant.
 */
import { Exclude } from 'class-transformer';
import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

export enum TenantStatus {
  ACTIVE = 'active',
  SUSPENDED = 'suspended',
}

@Entity('tenants')
export class Tenant extends BaseEntity {
  @Column({ length: 150 })
  name: string;

  // URL-friendly unique name, e.g. "chi-foods".
  @Index({ unique: true })
  @Column({ length: 80 })
  slug: string;

  // ISO country code, e.g. "NG". Drives defaults like currency and timezone.
  @Column({ length: 2 })
  country: string;

  @Column({ type: 'enum', enum: TenantStatus, default: TenantStatus.ACTIVE })
  status: TenantStatus;

  /** Set by the platform admin; never sent to the business. */
  @Exclude()
  @Column({ name: 'suspended_reason', type: 'varchar', length: 500, nullable: true })
  suspendedReason: string | null;

  @Exclude()
  @Column({ name: 'suspended_at', type: 'timestamptz', nullable: true })
  suspendedAt: Date | null;
}
