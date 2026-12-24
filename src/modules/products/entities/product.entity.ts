/**
 * Products, their categories and each business's own units of measure.
 *
 * Products belong to the whole business (not a branch), so they're checked by permission only.
 * Standard units (Carton, Piece, Kg, Litre) live in units.catalog.ts; only a business's
 * own units are stored here. A product saves its unit by code, e.g. "CTN".
 */
import { Column, Entity, Index, ValueTransformer } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';

/** Postgres returns numeric columns as text; this turns them back into numbers. */
const numeric: ValueTransformer = {
  to: (v: number | null | undefined) => v,
  from: (v: string | null) => (v === null ? null : Number(v)),
};

export enum ProductStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive', // stays visible on past orders; refused on new ones
}

@Entity('product_categories')
@Index(['tenantId', 'name'], { unique: true })
export class ProductCategory extends TenantBaseEntity {
  @Column({ length: 100 })
  name: string;

  /** Optional parent, for sub-categories (e.g. Food > Noodles). */
  @Column({ name: 'parent_id', type: 'uuid', nullable: true })
  parentId: string | null;

  @Column({ name: 'is_active', default: true })
  isActive: boolean;
}

@Entity('units')
@Index(['tenantId', 'code'], { unique: true })
export class Unit extends TenantBaseEntity {
  /** Uppercase short code, e.g. "BAG50". */
  @Column({ length: 10 })
  code: string;

  @Column({ length: 50 })
  name: string;

  /** False for things counted whole (cartons); true for things measured (litres). */
  @Column({ name: 'allows_decimals', default: false })
  allowsDecimals: boolean;
}

@Entity('products')
@Index(['tenantId', 'sku'], { unique: true }) // the same SKU can exist in another business
export class Product extends TenantBaseEntity {
  /** Uppercase, e.g. "IND-40". */
  @Column({ length: 40 })
  sku: string;

  @Column({ length: 200 })
  name: string;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  description: string | null;

  @Index()
  @Column({ name: 'category_id', type: 'uuid', nullable: true })
  categoryId: string | null;

  @Column({ name: 'unit_code', length: 10 })
  unitCode: string;

  @Column({ type: 'varchar', length: 50, nullable: true })
  barcode: string | null;

  @Column({ name: 'is_batch_tracked', default: false })
  isBatchTracked: boolean;

  /** Only allowed when batch-tracked: expiry dates are recorded per batch. */
  @Column({ name: 'has_expiry', default: false })
  hasExpiry: boolean;

  /** Warn when stock falls to this level (used by Inventory). */
  @Column({ name: 'reorder_level', type: 'numeric', precision: 14, scale: 3, nullable: true, transformer: numeric })
  reorderLevel: number | null;

  /** Per unit, for load planning later. */
  @Column({ name: 'weight_kg', type: 'numeric', precision: 12, scale: 3, nullable: true, transformer: numeric })
  weightKg: number | null;

  @Column({ name: 'volume_m3', type: 'numeric', precision: 12, scale: 4, nullable: true, transformer: numeric })
  volumeM3: number | null;

  /** What one unit sells for, in the business's currency. Null: not set. Changed only through PUT /products/prices. */
  @Column({ type: 'numeric', precision: 14, scale: 2, nullable: true, transformer: numeric })
  price: number | null;

  /** What one unit cost the business, on average over what is in stock (inventory/cost-prices.ts), or typed in. Null: not known. */
  @Column({ name: 'cost_price', type: 'numeric', precision: 16, scale: 4, nullable: true, transformer: numeric })
  costPrice: number | null;

  /** 'material': bought or made to go into something else (flour, cartons, labels). */
  @Column({ type: 'varchar', length: 10, default: 'goods' })
  kind: 'goods' | 'material';

  @Column({ type: 'enum', enum: ProductStatus, default: ProductStatus.ACTIVE })
  status: ProductStatus;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;
}
