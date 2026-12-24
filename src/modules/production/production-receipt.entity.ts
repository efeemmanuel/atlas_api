/**
 * production_receipts: finished goods made at a factory or warehouse (PRD-00001).
 * Posted at once (adds stock through StockService); voiding writes a reversal. Both stay visible.
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';

export enum ProductionStatus {
  POSTED = 'posted',
  VOIDED = 'voided',
}

export interface UsedMaterial {
  productId: string;
  /** What the recipe says for this quantity. */
  expected: number;
  used: number;
  /** Further from the recipe than it allows. */
  off: boolean;
  reason: string | null;
  batches: { batchId: string | null; batchNumber: string | null; quantity: number }[];
}

@Entity('production_receipts')
@Index(['tenantId', 'number'], { unique: true })
export class ProductionReceipt extends TenantBaseEntity {
  /** PRD-00001 */
  @Column({ length: 20 })
  number: string;

  @Column({ name: 'location_id', type: 'uuid' })
  locationId: string;

  /** Copied from the location; used for branch scope. */
  @Index()
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @Index()
  @Column({ name: 'product_id', type: 'uuid' })
  productId: string;

  @Column({ type: 'numeric', precision: 14, scale: 3, transformer: quantity })
  quantity: number;

  /** Null for products without batches. */
  @Column({ name: 'batch_id', type: 'uuid', nullable: true })
  batchId: string | null;

  @Column({ name: 'batch_number', type: 'varchar', length: 50, nullable: true })
  batchNumber: string | null;

  @Column({ name: 'manufactured_at', type: 'date', nullable: true })
  manufacturedAt: string | null;

  @Column({ name: 'expires_at', type: 'date', nullable: true })
  expiresAt: string | null;

  @Column({ name: 'produced_at', type: 'date' })
  producedAt: string;

  @Column({ type: 'varchar', length: 50, nullable: true })
  shift: string | null;

  @Column({ name: 'production_line', type: 'varchar', length: 50, nullable: true })
  productionLine: string | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note: string | null;

  /** The recipe it followed; null for a product that had none. */
  @Column({ name: 'recipe_id', type: 'uuid', nullable: true })
  recipeId: string | null;

  @Column({ type: 'jsonb', default: [] })
  materials: UsedMaterial[];

  /** What one unit cost to make, from its materials. Null: no recipe, or a material's cost isn't known. */
  @Column({ name: 'unit_cost', type: 'numeric', precision: 16, scale: 4, nullable: true, transformer: quantity })
  unitCost: number | null;

  @Column({ name: 'materials_location_id', type: 'uuid', nullable: true })
  materialsLocationId: string | null;

  @Column({ type: 'enum', enum: ProductionStatus, default: ProductionStatus.POSTED })
  status: ProductionStatus;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @Column({ name: 'voided_by', type: 'uuid', nullable: true })
  voidedBy: string | null;

  @Column({ name: 'voided_at', type: 'timestamptz', nullable: true })
  voidedAt: Date | null;

  @Column({ name: 'void_reason', type: 'varchar', length: 500, nullable: true })
  voidReason: string | null;
}
