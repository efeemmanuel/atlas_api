/**
 * orders, order_lines and order_status_history (ORD-00001).
 *
 *   draft -> confirmed (stock reserved per line, batches chosen first expiry first)
 *         -> processing (first shipment) -> partially_fulfilled -> fulfilled (from shipments)
 *   draft or confirmed/processing with nothing delivered -> cancelled (reservations released)
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';

export enum OrderStatus {
  DRAFT = 'draft',
  CONFIRMED = 'confirmed',
  PROCESSING = 'processing',
  PARTIALLY_FULFILLED = 'partially_fulfilled',
  FULFILLED = 'fulfilled',
  CANCELLED = 'cancelled',
}

export enum OrderSource {
  MANUAL = 'manual',
  AI_MESSAGE = 'ai_message', // Module 22
}

/** The delivery address as it was when the order was placed. */
export interface AddressCopy {
  label: string | null;
  line1: string;
  line2: string | null;
  city: string | null;
  state: string | null;
  country: string;
  postalCode: string | null;
  latitude: number | null;
  longitude: number | null;
}

/** Which batches a confirmed line holds (null batch for products without batches). */
export interface Allocation {
  batchId: string | null;
  quantity: number;
}

@Entity('orders')
@Index(['tenantId', 'number'], { unique: true })
export class Order extends TenantBaseEntity {
  /** ORD-00001 */
  @Column({ length: 20 })
  number: string;

  /** The branch that owns the order (used for scope). */
  @Index()
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @Index()
  @Column({ name: 'customer_partner_id', type: 'uuid' })
  customerPartnerId: string;

  @Column({ name: 'delivery_address', type: 'jsonb' })
  deliveryAddress: AddressCopy;

  @Column({ name: 'delivery_contact_name', type: 'varchar', length: 150, nullable: true })
  deliveryContactName: string | null;

  @Column({ name: 'delivery_contact_phone', type: 'varchar', length: 20, nullable: true })
  deliveryContactPhone: string | null;

  @Column({ name: 'order_date', type: 'date' })
  orderDate: string;

  @Column({ name: 'expected_delivery_from', type: 'date', nullable: true })
  expectedDeliveryFrom: string | null;

  @Column({ name: 'expected_delivery_to', type: 'date', nullable: true })
  expectedDeliveryTo: string | null;

  @Column({ length: 3 })
  currency: string;

  @Column({ type: 'numeric', precision: 16, scale: 2, default: 0, transformer: quantity })
  subtotal: number;

  /** No tax in phase 1, so total = subtotal. */
  @Column({ type: 'numeric', precision: 16, scale: 2, default: 0, transformer: quantity })
  total: number;

  @Column({ type: 'enum', enum: OrderStatus, default: OrderStatus.DRAFT })
  status: OrderStatus;

  @Column({ type: 'enum', enum: OrderSource, default: OrderSource.MANUAL })
  source: OrderSource;

  /** e.g. the customer's own purchase order number */
  @Column({ name: 'customer_reference', type: 'varchar', length: 100, nullable: true })
  customerReference: string | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note: string | null;

  /** Selling below the price, where prices are fixed: waiting for approval, approved or refused. */
  @Column({ name: 'discount_status', type: 'varchar', length: 10, default: 'none' })
  discountStatus: 'none' | 'waiting' | 'approved' | 'refused';

  /** Whoever last typed the prices: they never approve their own discount. */
  @Column({ name: 'priced_by', type: 'uuid', nullable: true })
  pricedBy: string | null;

  @Column({ name: 'discount_by', type: 'uuid', nullable: true })
  discountBy: string | null;

  @Column({ name: 'discount_at', type: 'timestamptz', nullable: true })
  discountAt: Date | null;

  @Column({ name: 'discount_note', type: 'varchar', length: 500, nullable: true })
  discountNote: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @Column({ name: 'confirmed_by', type: 'uuid', nullable: true })
  confirmedBy: string | null;

  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true })
  confirmedAt: Date | null;

  @Column({ name: 'cancelled_by', type: 'uuid', nullable: true })
  cancelledBy: string | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt: Date | null;

  @Column({ name: 'cancel_reason', type: 'varchar', length: 500, nullable: true })
  cancelReason: string | null;
}

@Entity('order_lines')
@Index(['orderId'])
export class OrderLine extends TenantBaseEntity {
  @Column({ name: 'order_id', type: 'uuid' })
  orderId: string;

  @Column({ name: 'line_number', type: 'int' })
  lineNumber: number;

  @Column({ name: 'product_id', type: 'uuid' })
  productId: string;

  /** Required when Inventory is on. */
  @Column({ name: 'ship_from_location_id', type: 'uuid', nullable: true })
  shipFromLocationId: string | null;

  @Column({ type: 'numeric', precision: 14, scale: 3, transformer: quantity })
  quantity: number;

  /** The product's own price when this was saved. Null: it had none. */
  @Column({ name: 'list_price', type: 'numeric', precision: 14, scale: 2, nullable: true, transformer: quantity })
  listPrice: number | null;

  @Column({ name: 'unit_price', type: 'numeric', precision: 14, scale: 2, transformer: quantity })
  unitPrice: number;

  @Column({ name: 'line_total', type: 'numeric', precision: 16, scale: 2, transformer: quantity })
  lineTotal: number;

  /** Batches held for this line since confirm, used up at dispatch (Module 15). */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  allocations: Allocation[];

  @Column({ name: 'quantity_shipped', type: 'numeric', precision: 14, scale: 3, default: 0, transformer: quantity })
  quantityShipped: number;

  @Column({ name: 'quantity_delivered', type: 'numeric', precision: 14, scale: 3, default: 0, transformer: quantity })
  quantityDelivered: number;

  @Column({ name: 'quantity_returned', type: 'numeric', precision: 14, scale: 3, default: 0, transformer: quantity })
  quantityReturned: number;
}

/** One row per status change. Never edited. */
@Entity('order_status_history')
@Index(['tenantId', 'orderId'])
export class OrderStatusHistory {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'order_id', type: 'uuid' })
  orderId: string;

  @Column({ name: 'from_status', type: 'varchar', length: 30, nullable: true })
  fromStatus: string | null;

  @Column({ name: 'to_status', type: 'varchar', length: 30 })
  toStatus: string;

  @Column({ name: 'changed_by', type: 'uuid', nullable: true })
  changedBy: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  @CreateDateColumn({ name: 'changed_at', type: 'timestamptz' })
  changedAt: Date;
}
