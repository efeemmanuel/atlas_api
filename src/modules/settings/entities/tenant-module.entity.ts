/**
 * Which modules a business has switched on.
 * One row per (business, module). No row means the module is off.
 * Switching a module off only flips `enabled`; its data is never deleted.
 */
import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity('tenant_modules')
export class TenantModule {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @PrimaryColumn({ name: 'module_key', length: 40 })
  moduleKey: string;

  @Column({ default: false })
  enabled: boolean;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
