/**
 * What the platform admin chose for one tenant: its packs, its plan, and changes for this tenant only.
 * The features that come out of it are written to tenant_modules, which the rest of the API reads.
 */
import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/** A key that is there wins over the plan; null means no limit. */
export interface OwnLimits {
  maxUsers?: number | null;
  maxBranches?: number | null;
  price?: number;
  /** Themes, for this business only. Null = every theme. */
  themes?: string[] | null;
}

@Entity('tenant_setups')
export class TenantSetup {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'pack_ids', type: 'uuid', array: true, default: '{}' })
  packIds: string[];

  @Column({ name: 'plan_id', type: 'uuid', nullable: true })
  planId: string | null;

  /** Features switched on or off for this tenant only: { fleet: true, costs: false }. */
  @Column({ type: 'jsonb', default: {} })
  features: Record<string, boolean>;

  @Column({ type: 'jsonb', default: {} })
  limits: OwnLimits;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
