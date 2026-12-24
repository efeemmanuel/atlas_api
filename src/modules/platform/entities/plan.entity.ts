/** A plan: what a tenant pays, which features and themes it may have, and how many users and branches. */
import { Column, Entity, ValueTransformer } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { CatalogStatus } from './sector-pack.entity';

const numeric: ValueTransformer = { to: (v) => v, from: (v: string | null) => (v === null ? null : Number(v)) };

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

  /** Features it allows. Null = every feature. */
  @Column({ type: 'text', array: true, nullable: true })
  features: string[] | null;

  /** Themes a business on it can choose from. Null = every theme, also ones added later. */
  @Column({ type: 'text', array: true, nullable: true })
  themes: string[] | null;

  /** Null = no limit. */
  @Column({ name: 'max_users', type: 'int', nullable: true })
  maxUsers: number | null;

  @Column({ name: 'max_branches', type: 'int', nullable: true })
  maxBranches: number | null;

  @Column({ type: 'int', default: 0 })
  position: number;

  @Column({ type: 'enum', enum: CatalogStatus, default: CatalogStatus.ACTIVE })
  status: CatalogStatus;
}
