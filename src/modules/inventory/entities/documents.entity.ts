/**
 * The documents that change stock:
 *   goods_receipts + lines        stock coming in (draft -> posted -> voided)
 *   stock_adjustments + lines     counts, damage, loss, found, opening balances (posted at once)
 *   adjustment_reasons            per business, with defaults
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';
import { quantity } from './stock.entity';

export enum ReceiptStatus {
  DRAFT = 'draft',
  POSTED = 'posted',
  VOIDED = 'voided',
}

export enum AdjustmentType {
  COUNT = 'count', // counted quantity -> the difference is worked out
  DAMAGE = 'damage', // removes
  LOSS = 'loss', // removes
  FOUND = 'found', // adds
  OPENING = 'opening', // first stock at a location (POST /stock/opening-balances)
}

@Entity('goods_receipts')
@Index(['tenantId', 'number'], { unique: true })
export class GoodsReceipt extends TenantBaseEntity {
  /** GRN-00001 */
  @Column({ length: 20 })
  number: string;

  @Column({ name: 'location_id', type: 'uuid' })
  locationId: string;

  @Index()
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @Column({ name: 'supplier_partner_id', type: 'uuid', nullable: true })
  supplierPartnerId: string | null;

  /** e.g. the supplier's delivery note or invoice number */
  @Column({ type: 'varchar', length: 100, nullable: true })
  reference: string | null;

  @Column({ name: 'received_at', type: 'date' })
  receivedAt: string;

  @Column({ type: 'enum', enum: ReceiptStatus, default: ReceiptStatus.DRAFT })
  status: ReceiptStatus;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @Column({ name: 'posted_by', type: 'uuid', nullable: true })
  postedBy: string | null;

  @Column({ name: 'posted_at', type: 'timestamptz', nullable: true })
  postedAt: Date | null;

  @Column({ name: 'voided_by', type: 'uuid', nullable: true })
  voidedBy: string | null;

  @Column({ name: 'voided_at', type: 'timestamptz', nullable: true })
  voidedAt: Date | null;

  @Column({ name: 'void_reason', type: 'varchar', length: 500, nullable: true })
  voidReason: string | null;
}

@Entity('goods_receipt_lines')
@Index(['receiptId'])
export class GoodsReceiptLine extends TenantBaseEntity {
  @Column({ name: 'receipt_id', type: 'uuid' })
  receiptId: string;

  @Column({ name: 'line_number', type: 'int' })
  lineNumber: number;

  @Column({ name: 'product_id', type: 'uuid' })
  productId: string;

  @Column({ type: 'numeric', precision: 14, scale: 3, transformer: quantity })
  quantity: number;

  /** What one unit cost. Null: not known. */
  @Column({ name: 'unit_cost', type: 'numeric', precision: 16, scale: 4, nullable: true, transformer: quantity })
  unitCost: number | null;

  @Column({ name: 'batch_number', type: 'varchar', length: 50, nullable: true })
  batchNumber: string | null;

  @Column({ name: 'manufactured_at', type: 'date', nullable: true })
  manufacturedAt: string | null;

  @Column({ name: 'expires_at', type: 'date', nullable: true })
  expiresAt: string | null;

  /** Filled in when the receipt is posted. */
  @Column({ name: 'batch_id', type: 'uuid', nullable: true })
  batchId: string | null;
}

@Entity('stock_adjustments')
@Index(['tenantId', 'number'], { unique: true })
export class StockAdjustment extends TenantBaseEntity {
  /** ADJ-00001 */
  @Column({ length: 20 })
  number: string;

  @Column({ name: 'location_id', type: 'uuid' })
  locationId: string;

  @Index()
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @Column({ type: 'enum', enum: AdjustmentType })
  type: AdjustmentType;

  /** Null only for opening balances. */
  @Column({ name: 'reason_id', type: 'uuid', nullable: true })
  reasonId: string | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;
}

@Entity('stock_adjustment_lines')
@Index(['adjustmentId'])
export class StockAdjustmentLine extends TenantBaseEntity {
  @Column({ name: 'adjustment_id', type: 'uuid' })
  adjustmentId: string;

  @Column({ name: 'product_id', type: 'uuid' })
  productId: string;

  @Column({ name: 'batch_id', type: 'uuid', nullable: true })
  batchId: string | null;

  /** Counts only: what was counted. */
  @Column({ name: 'counted_quantity', type: 'numeric', precision: 14, scale: 3, nullable: true, transformer: quantity })
  countedQuantity: number | null;

  /** What actually changed (+/-). 0 when a count matched. */
  @Column({ name: 'quantity_change', type: 'numeric', precision: 14, scale: 3, transformer: quantity })
  quantityChange: number;
}

@Entity('adjustment_reasons')
@Index(['tenantId', 'name'], { unique: true })
export class AdjustmentReason extends TenantBaseEntity {
  @Column({ length: 80 })
  name: string;

  @Column({ name: 'is_active', default: true })
  isActive: boolean;
}
