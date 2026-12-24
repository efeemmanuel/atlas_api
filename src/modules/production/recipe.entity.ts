/**
 * recipes: what a product is made of. Every change is a new version that somebody else approves; the one in use before is kept as history,
 * so each production record can always show which recipe it followed.
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';

export const RECIPE_STATUSES = ['waiting', 'active', 'refused', 'taken_back', 'retired'] as const;
export type RecipeStatus = (typeof RECIPE_STATUSES)[number];
export interface RecipeLine {
  productId: string;
  /** For `makes` units of the product. */
  quantity: number;
  /** What is always lost on the way (spills, trimming), in percent on top. */
  waste: number;
}

@Entity('recipes')
@Index(['tenantId', 'productId', 'version'], { unique: true })
export class Recipe extends TenantBaseEntity {
  @Column({ name: 'product_id', type: 'uuid' }) productId: string;
  @Column({ type: 'int' }) version: number;
  @Column({ type: 'varchar', length: 12, default: 'waiting' }) status: RecipeStatus;
  /** How many units the quantities below make. */
  @Column({ type: 'numeric', precision: 14, scale: 3, transformer: quantity }) makes: number;
  /** How far what was really used may be from the recipe, in percent, before it needs a reason. */
  @Column({ type: 'numeric', precision: 5, scale: 2, default: 2, transformer: quantity }) allowance: number;
  @Column({ type: 'jsonb' }) lines: RecipeLine[];
  @Column({ type: 'varchar', length: 1000, nullable: true }) note: string | null;
  @Column({ name: 'created_by', type: 'uuid' }) createdBy: string;
  @Column({ name: 'decided_by', type: 'uuid', nullable: true }) decidedBy: string | null;
  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true }) decidedAt: Date | null;
  @Column({ name: 'decision_note', type: 'varchar', length: 500, nullable: true }) decisionNote: string | null;
  @Column({ name: 'retired_by', type: 'uuid', nullable: true }) retiredBy: string | null;
  @Column({ name: 'retired_at', type: 'timestamptz', nullable: true }) retiredAt: Date | null;
}
