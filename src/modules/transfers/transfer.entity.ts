/**
 * transfers + transfer_lines: stock moving between two of the business's own locations (TRF-00001).
 *
 *   draft -> confirmed (stock reserved at the source) -> dispatched (left the source, in transit)
 *         -> received (arrived; any shortfall written as transit loss)
 *   draft or confirmed -> cancelled (reservation released)
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';

export enum TransferStatus {
  DRAFT = 'draft',
  CONFIRMED = 'confirmed',
  DISPATCHED = 'dispatched', // in transit
  RECEIVED = 'received',
  CANCELLED = 'cancelled',
}

@Entity('transfers')
@Index(['tenantId', 'number'], { unique: true })
export class Transfer extends TenantBaseEntity {
  /** TRF-00001 */
  @Column({ length: 20 })
  number: string;

  @Column({ name: 'source_location_id', type: 'uuid' })
  sourceLocationId: string;

  @Column({ name: 'destination_location_id', type: 'uuid' })
  destinationLocationId: string;

  /** Copied from the locations; used for scope (either side can see it). */
  @Index()
  @Column({ name: 'source_branch_id', type: 'uuid' })
  sourceBranchId: string;

  @Index()
  @Column({ name: 'destination_branch_id', type: 'uuid' })
  destinationBranchId: string;

  @Column({ type: 'enum', enum: TransferStatus, default: TransferStatus.DRAFT })
  status: TransferStatus;

  /** Set while a shipment carries this transfer (then it is dispatched from the shipment). */
  @Column({ name: 'shipment_id', type: 'uuid', nullable: true })
  shipmentId: string | null;

  @Column({ name: 'expected_arrival_at', type: 'date', nullable: true })
  expectedArrivalAt: string | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note: string | null;

  @Column({ name: 'requested_by', type: 'uuid', nullable: true })
  requestedBy: string | null;

  @Column({ name: 'confirmed_by', type: 'uuid', nullable: true })
  confirmedBy: string | null;

  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true })
  confirmedAt: Date | null;

  @Column({ name: 'dispatched_by', type: 'uuid', nullable: true })
  dispatchedBy: string | null;

  @Column({ name: 'dispatched_at', type: 'timestamptz', nullable: true })
  dispatchedAt: Date | null;

  @Column({ name: 'received_by', type: 'uuid', nullable: true })
  receivedBy: string | null;

  @Column({ name: 'received_at', type: 'timestamptz', nullable: true })
  receivedAt: Date | null;

  @Column({ name: 'cancelled_by', type: 'uuid', nullable: true })
  cancelledBy: string | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt: Date | null;

  @Column({ name: 'cancel_reason', type: 'varchar', length: 500, nullable: true })
  cancelReason: string | null;
}

@Entity('transfer_lines')
@Index(['transferId'])
export class TransferLine extends TenantBaseEntity {
  @Column({ name: 'transfer_id', type: 'uuid' })
  transferId: string;

  @Column({ name: 'line_number', type: 'int' })
  lineNumber: number;

  @Column({ name: 'product_id', type: 'uuid' })
  productId: string;

  /** Required for batch-tracked products by confirm. */
  @Column({ name: 'batch_id', type: 'uuid', nullable: true })
  batchId: string | null;

  @Column({ name: 'quantity_requested', type: 'numeric', precision: 14, scale: 3, transformer: quantity })
  quantityRequested: number;

  /** Held at the source between confirm and dispatch (0 otherwise). */
  @Column({ name: 'quantity_reserved', type: 'numeric', precision: 14, scale: 3, default: 0, transformer: quantity })
  quantityReserved: number;

  @Column({ name: 'quantity_dispatched', type: 'numeric', precision: 14, scale: 3, nullable: true, transformer: quantity })
  quantityDispatched: number | null;

  @Column({ name: 'quantity_received', type: 'numeric', precision: 14, scale: 3, nullable: true, transformer: quantity })
  quantityReceived: number | null;

  @Column({ name: 'shortfall_reason', type: 'varchar', length: 500, nullable: true })
  shortfallReason: string | null;

  /** Why a batch other than the first to expire was chosen. */
  @Column({ name: 'batch_override_reason', type: 'varchar', length: 500, nullable: true })
  batchOverrideReason: string | null;
}
