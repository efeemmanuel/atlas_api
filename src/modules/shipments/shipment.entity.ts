/**
 * shipments, shipment_lines, shipment_events and shipment_reasons (SHP-00001).
 *
 *   draft -> assigned -> ready -> dispatched -> in_transit -> delivered
 *                                      |              |
 *                                      +-> delivery_failed -> (retry) in_transit
 *                                                          -> returned
 *   draft / assigned / ready -> cancelled
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';
import type { FeeFrom } from '../cash/cash.entity';
import type { AddressCopy } from '../orders/order.entity';

export enum ShipmentStatus {
  DRAFT = 'draft',
  ASSIGNED = 'assigned',
  READY = 'ready',
  DISPATCHED = 'dispatched',
  IN_TRANSIT = 'in_transit',
  DELIVERED = 'delivered',
  DELIVERY_FAILED = 'delivery_failed',
  RETURNED = 'returned',
  CANCELLED = 'cancelled',
}

export enum ShipmentSource {
  ORDER = 'order',
  TRANSFER = 'transfer',
  /** A delivery on its own: no order, no stock. Goods are described in words. */
  DIRECT = 'direct',
}

export enum Provision {
  INTERNAL = 'internal', // own driver + vehicle
  EXTERNAL = 'external', // a transport provider
}

export enum ReasonKind {
  DELAY = 'delay',
  FAILURE = 'failure',
}

@Entity('shipments')
@Index(['tenantId', 'number'], { unique: true })
export class Shipment extends TenantBaseEntity {
  /** SHP-00001 */
  @Column({ length: 20 })
  number: string;

  /** From the origin location; used for scope. */
  @Index()
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @Column({ name: 'source_type', type: 'enum', enum: ShipmentSource })
  sourceType: ShipmentSource;

  @Index()
  @Column({ name: 'order_id', type: 'uuid', nullable: true })
  orderId: string | null;

  @Index()
  @Column({ name: 'transfer_id', type: 'uuid', nullable: true })
  transferId: string | null;

  /** Direct deliveries: who asked for it, and where the goods are picked up. */
  @Index()
  @Column({ name: 'customer_partner_id', type: 'uuid', nullable: true })
  customerPartnerId: string | null;

  @Column({ name: 'pickup_address', type: 'jsonb', nullable: true })
  pickupAddress: AddressCopy | null;

  /** Where the goods leave from. Null for direct deliveries, and orders placed while Inventory was off. */
  @Column({ name: 'origin_location_id', type: 'uuid', nullable: true })
  originLocationId: string | null;

  /** Orders: copied from the order. */
  @Column({ name: 'destination_address', type: 'jsonb', nullable: true })
  destinationAddress: AddressCopy | null;

  /** Transfers: the receiving location. */
  @Column({ name: 'destination_location_id', type: 'uuid', nullable: true })
  destinationLocationId: string | null;

  @Column({ name: 'receiver_name', type: 'varchar', length: 150, nullable: true })
  receiverName: string | null;

  @Column({ name: 'receiver_phone', type: 'varchar', length: 20, nullable: true })
  receiverPhone: string | null;

  @Column({ name: 'receiver_email', type: 'varchar', length: 254, nullable: true })
  receiverEmail: string | null;

  @Column({ type: 'enum', enum: Provision, nullable: true })
  provision: Provision | null;

  @Index()
  @Column({ name: 'driver_id', type: 'uuid', nullable: true })
  driverId: string | null;

  @Index()
  @Column({ name: 'vehicle_id', type: 'uuid', nullable: true })
  vehicleId: string | null;

  /** The route it goes on with others (modules/routes), and the how-manieth stop it is. */
  @Index()
  @Column({ name: 'route_id', type: 'uuid', nullable: true })
  routeId: string | null;

  @Column({ name: 'route_stop', type: 'int', nullable: true })
  routeStop: number | null;

  /** The delivery whose vehicle takes this one along on its way back (modules/trips). */
  @Column({ name: 'return_of', type: 'uuid', nullable: true })
  returnOf: string | null;

  @Column({ name: 'provider_name', type: 'varchar', length: 150, nullable: true })
  providerName: string | null;

  @Column({ name: 'provider_contact', type: 'varchar', length: 150, nullable: true })
  providerContact: string | null;

  @Column({ name: 'provider_reference', type: 'varchar', length: 100, nullable: true })
  providerReference: string | null;

  /** A rented truck: whose it is stands in providerName, this is the truck itself and who drives it. */
  @Column({ name: 'truck_plate', type: 'varchar', length: 20, nullable: true })
  truckPlate: string | null;

  @Column({ name: 'truck_type', type: 'varchar', length: 20, nullable: true })
  truckType: string | null;

  @Column({ name: 'truck_driver', type: 'varchar', length: 150, nullable: true })
  truckDriver: string | null;

  @Column({ name: 'truck_driver_phone', type: 'varchar', length: 20, nullable: true })
  truckDriverPhone: string | null;

  /** Where their link can go instead of a phone. */
  @Column({ name: 'truck_driver_email', type: 'varchar', length: 254, nullable: true })
  truckDriverEmail: string | null;

  /** Somebody from the business who goes along with the load (tracking/followers.service.ts). */
  @Index()
  @Column({ name: 'followed_by', type: 'uuid', nullable: true })
  followedBy: string | null;

  @Column({ name: 'planned_dispatch_at', type: 'timestamptz', nullable: true })
  plannedDispatchAt: Date | null;

  @Column({ name: 'expected_delivery_from', type: 'date', nullable: true })
  expectedDeliveryFrom: string | null;

  @Column({ name: 'expected_delivery_to', type: 'date', nullable: true })
  expectedDeliveryTo: string | null;

  @Column({ type: 'enum', enum: ShipmentStatus, default: ShipmentStatus.DRAFT })
  status: ShipmentStatus;

  @Column({ name: 'dispatched_at', type: 'timestamptz', nullable: true })
  dispatchedAt: Date | null;

  @Column({ name: 'delivered_at', type: 'timestamptz', nullable: true })
  deliveredAt: Date | null;

  /** Set at delivery: delivered on or before expected_delivery_to (null when there was no window). */
  @Column({ name: 'on_time', type: 'boolean', nullable: true })
  onTime: boolean | null;

  @Column({ name: 'delay_reason_id', type: 'uuid', nullable: true })
  delayReasonId: string | null;

  @Column({ name: 'delay_note', type: 'varchar', length: 500, nullable: true })
  delayNote: string | null;

  @Column({ name: 'failure_reason_id', type: 'uuid', nullable: true })
  failureReasonId: string | null;

  @Column({ name: 'failure_note', type: 'varchar', length: 500, nullable: true })
  failureNote: string | null;

  /** Returns: where the goods went back into stock (null = written off). */
  @Column({ name: 'return_location_id', type: 'uuid', nullable: true })
  returnLocationId: string | null;

  /** What the customer said when asked if somebody can receive it (delivery-updates), and the day or address they gave. */
  @Column({ name: 'customer_answer', type: 'varchar', length: 14, nullable: true })
  customerAnswer: 'yes' | 'another_day' | 'wrong_address' | null;

  @Column({ name: 'customer_day', type: 'date', nullable: true })
  customerDay: string | null;

  @Column({ name: 'customer_note', type: 'varchar', length: 300, nullable: true })
  customerNote: string | null;

  @Column({ name: 'customer_answered_at', type: 'timestamptz', nullable: true })
  customerAnsweredAt: Date | null;

  /** What the customer pays for bringing it, and for waiting. Null = not written down; then no profit is worked out. */
  @Column({ type: 'numeric', precision: 14, scale: 2, nullable: true, transformer: quantity })
  charge: number | null;

  /** Collected at the door for the goods themselves, and who pays `charge` (modules/cash). */
  @Column({ name: 'collect_goods', type: 'numeric', precision: 14, scale: 2, nullable: true, transformer: quantity })
  collectGoods: number | null;

  @Column({ name: 'fee_from', type: 'varchar', length: 8, nullable: true })
  feeFrom: FeeFrom | null;

  @Column({ name: 'waiting_charge', type: 'numeric', precision: 14, scale: 2, nullable: true, transformer: quantity })
  waitingCharge: number | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;
}

@Entity('shipment_lines')
@Index(['shipmentId'])
export class ShipmentLine extends TenantBaseEntity {
  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ name: 'line_number', type: 'int' })
  lineNumber: number;

  @Column({ name: 'order_line_id', type: 'uuid', nullable: true })
  orderLineId: string | null;

  @Column({ name: 'transfer_line_id', type: 'uuid', nullable: true })
  transferLineId: string | null;

  /** Null on direct deliveries, which have a description instead. */
  @Column({ name: 'product_id', type: 'uuid', nullable: true })
  productId: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  description: string | null;

  @Column({ name: 'quantity_planned', type: 'numeric', precision: 14, scale: 3, transformer: quantity })
  quantityPlanned: number;

  @Column({ name: 'quantity_loaded', type: 'numeric', precision: 14, scale: 3, nullable: true, transformer: quantity })
  quantityLoaded: number | null;

  /** Which batches were loaded (orders: from the order's reservation). */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  batches: { batchId: string | null; quantity: number }[];

  @Column({ name: 'quantity_delivered', type: 'numeric', precision: 14, scale: 3, nullable: true, transformer: quantity })
  quantityDelivered: number | null;
}

/** One row per status change. Never edited. */
@Entity('shipment_events')
@Index(['tenantId', 'shipmentId'])
export class ShipmentEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ name: 'from_status', type: 'varchar', length: 30, nullable: true })
  fromStatus: string | null;

  @Column({ name: 'to_status', type: 'varchar', length: 30 })
  toStatus: string;

  /** user now; delivery_link and system come with Module 16 and notifications. */
  @Column({ name: 'actor_type', length: 20, default: 'user' })
  actorType: string;

  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity })
  latitude: number | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity })
  longitude: number | null;

  @CreateDateColumn({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt: Date;
}

/** Per-business lists of delay and failure reasons (defaults created the first time). */
@Entity('shipment_reasons')
@Index(['tenantId', 'kind', 'name'], { unique: true })
export class ShipmentReason extends TenantBaseEntity {
  @Column({ type: 'enum', enum: ReasonKind })
  kind: ReasonKind;

  @Column({ length: 80 })
  name: string;

  @Column({ name: 'is_active', default: true })
  isActive: boolean;
}
