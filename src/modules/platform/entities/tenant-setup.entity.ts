/** What the platform admin chose for one business: its plan, and what differs for this business only. */
import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/** A key that is there wins over the plan; null means no limit. */
export interface OwnLimits {
  maxUsers?: number | null;
  maxBranches?: number | null;
  maxQuestions?: number | null;
  price?: number;
}

@Entity('tenant_setups')
export class TenantSetup {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'plan_id', type: 'uuid', nullable: true })
  planId: string | null;

  @Column({ type: 'jsonb', default: {} })
  limits: OwnLimits;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
