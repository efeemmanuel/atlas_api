/** A plan: what a business pays, and how many people and branches it may have. */
import { Column, Entity, ValueTransformer } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

const numeric: ValueTransformer = { to: (v) => v, from: (v: string | null) => (v === null ? null : Number(v)) };

export enum CatalogStatus {
  ACTIVE = 'active',
  RETIRED = 'retired', // businesses that have it keep it; it can't be chosen any more
}

@Entity('plans')
export class Plan extends BaseEntity {
  @Column({ length: 80 })
  name: string;

  @Column({ length: 200, default: '' })
  description: string;

  @Column({ type: 'numeric', precision: 14, scale: 2, default: 0, transformer: numeric })
  price: number;

  @Column({ length: 3, default: 'NGN' })
  currency: string;

  @Column({ length: 10, default: 'monthly' })
  period: 'monthly' | 'yearly';

  /** Null = no limit. */
  @Column({ name: 'max_users', type: 'int', nullable: true })
  maxUsers: number | null;

  @Column({ name: 'max_branches', type: 'int', nullable: true })
  maxBranches: number | null;

  /** Questions to Ask Atlas in a month that use the AI. */
  @Column({ name: 'max_questions', type: 'int', nullable: true })
  maxQuestions: number | null;

  @Column({ type: 'int', default: 0 })
  position: number;

  @Column({ type: 'enum', enum: CatalogStatus, default: CatalogStatus.ACTIVE })
  status: CatalogStatus;
}
