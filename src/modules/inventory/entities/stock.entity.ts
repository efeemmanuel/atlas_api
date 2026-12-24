/**
 * The stock tables. Only StockService writes stock_movements and stock_balances.
 *
 *   batches           one batch of a product (number unique per product), with its expiry
 *   stock_movements   THE LEDGER: one row per change, only ever added, never edited or deleted
 *   stock_balances    fast totals per product + location + batch, updated in the same transaction
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn, ValueTransformer } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';

/** numeric columns come back from Postgres as strings: turn them into numbers. */
export const quantity: ValueTransformer = {
  to: (v: number | null | undefined) => v,
  from: (v: string | null) => (v === null ? null : Number(v)),
};

export enum BatchStatus {
  ACTIVE = 'active',
  RECALLED = 'recalled', // blocked; expired is worked out from expires_at
}

export enum MovementType {
  OPENING = 'opening',
  RECEIPT = 'receipt',
  PRODUCTION = 'production',
  /** Used up to make something else. */
  CONSUMPTION = 'consumption',
  ISSUE = 'issue',
  TRANSFER_OUT = 'transfer_out',
  TRANSFER_IN = 'transfer_in',
  RETURN = 'return',
  ADJUSTMENT = 'adjustment',
  TRANSIT_LOSS = 'transit_loss',
  REVERSAL = 'reversal',
}

@Entity('batches')
@Index(['tenantId', 'productId', 'batchNumber'], { unique: true })
export class Batch extends TenantBaseEntity {
  @Column({ name: 'product_id', type: 'uuid' })
  productId: string;

  /** Uppercase, e.g. B2311 */
  @Column({ name: 'batch_number', length: 50 })
  batchNumber: string;

  @Column({ name: 'manufactured_at', type: 'date', nullable: true })
  manufacturedAt: string | null;

  /** Required when the product has expiry dates. */
  @Column({ name: 'expires_at', type: 'date', nullable: true })
  expiresAt: string | null;

  @Column({ type: 'enum', enum: BatchStatus, default: BatchStatus.ACTIVE })
  status: BatchStatus;

  @Column({ name: 'recall_reason', type: 'varchar', length: 500, nullable: true })
  recallReason: string | null;
}

/** No updated_at: a movement never changes. */
@Entity('stock_movements')
@Index(['tenantId', 'productId', 'locationId'])
@Index(['tenantId', 'batchId'])
@Index(['tenantId', 'sourceType', 'sourceId'])
export class StockMovement {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'product_id', type: 'uuid' })
  productId: string;

  @Column({ name: 'location_id', type: 'uuid' })
  locationId: string;

  /** Copied from the location; used for branch scope. */
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  /** Null for products without batches. */
  @Column({ name: 'batch_id', type: 'uuid', nullable: true })
  batchId: string | null;

  @Column({ type: 'enum', enum: MovementType })
  type: MovementType;

  /** Positive adds, negative removes. */
  @Column({ type: 'numeric', precision: 14, scale: 3, transformer: quantity })
  quantity: number;

  /** The document behind it, e.g. goods_receipt + its id. */
  @Column({ name: 'source_type', length: 30 })
  sourceType: string;

  @Column({ name: 'source_id', type: 'uuid' })
  sourceId: string;

  @Column({ name: 'reason_code', type: 'varchar', length: 50, nullable: true })
  reasonCode: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  /** Set on a reversal: the movement it cancels. */
  @Column({ name: 'reverses_movement_id', type: 'uuid', nullable: true })
  reversesMovementId: string | null;

  /** When it happened (can be earlier than created_at, e.g. offline). */
  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt: Date;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

/**
 * One row per product + location + batch. Two partial unique indexes because a NULL batch
 * would otherwise never clash with another NULL.
 */
@Entity('stock_balances')
@Index('uq_balance_batch', ['tenantId', 'productId', 'locationId', 'batchId'], { unique: true, where: 'batch_id IS NOT NULL' })
@Index('uq_balance_no_batch', ['tenantId', 'productId', 'locationId'], { unique: true, where: 'batch_id IS NULL' })
export class StockBalance {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'product_id', type: 'uuid' })
  productId: string;

  @Column({ name: 'location_id', type: 'uuid' })
  locationId: string;

  @Index()
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @Column({ name: 'batch_id', type: 'uuid', nullable: true })
  batchId: string | null;

  /** Sum of the movements. */
  @Column({ name: 'on_hand', type: 'numeric', precision: 14, scale: 3, default: 0, transformer: quantity })
  onHand: number;

  /** Held for confirmed orders and transfers (used from the Orders module on). */
  @Column({ type: 'numeric', precision: 14, scale: 3, default: 0, transformer: quantity })
  reserved: number;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
