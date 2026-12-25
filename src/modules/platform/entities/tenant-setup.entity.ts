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
  /** 3D packs, for this business only. Null = every pack. */
  scenePacks?: string[] | null;
  /** What it has on top and pays for, at its plan's price: ['theme:tower', 'feature:costs']. */
  extras?: string[];
  /** Prices it keeps after the plan changed them for new businesses only, or stopped offering them. */
  prices?: Record<string, number>;
}

@Entity('tenant_setups')
export class TenantSetup {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'pack_ids', type: 'uuid', array: true, default: '{}' })
  packIds: string[];

  /** What kind of business it is, one for each pack at most (MODELS in settings/catalog.ts). A pack without one comes whole. */
  @Column({ type: 'varchar', length: 30, array: true, default: '{}' })
  models: string[];

  /** From when a business had one model only. Moved to `models` at the next start. */
  @Column({ type: 'varchar', length: 30, nullable: true, select: false })
  model?: string | null;

  @Column({ name: 'plan_id', type: 'uuid', nullable: true })
  planId: string | null;

  /** Features ticked or unticked for this tenant only: { fleet: true, costs: false }. */
  @Column({ type: 'jsonb', default: {} })
  features: Record<string, boolean>;

  @Column({ type: 'jsonb', default: {} })
  limits: OwnLimits;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
