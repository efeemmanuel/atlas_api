/**
 * Base classes for every table.
 *
 * BaseEntity        -> id, created_at, updated_at  (for platform-wide tables like tenants)
 * TenantBaseEntity  -> adds tenant_id               (for every table that belongs to one business)
 *
 * Rule: any table holding a business's data MUST extend TenantBaseEntity,
 * and every query on it MUST filter by tenant_id. That is what keeps
 * one business from ever seeing another's data.
 */
import { Column, CreateDateColumn, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export abstract class BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // timestamptz = stored in UTC, shown in the user's timezone by the frontend.
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

export abstract class TenantBaseEntity extends BaseEntity {
  @Index()
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;
}
