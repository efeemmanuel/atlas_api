/**
 * document_captures: one document (photo or PDF) read by AI, kept as the record of where a goods
 * receipt, shipment carrier details or delivery cost came from.
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { CaptureStatus } from '../ai-orders/order-capture.entity';

export enum DocumentKind {
  RECEIPT = 'receipt', // supplier invoice / delivery note → draft goods receipt
  WAYBILL = 'waybill', // carrier waybill → shipment carrier details
  COST = 'cost', // fuel / toll / loading receipt → delivery cost
}

@Entity('document_captures')
@Index(['tenantId', 'createdAt'])
export class DocumentCapture extends TenantBaseEntity {
  @Column({ type: 'enum', enum: DocumentKind })
  kind: DocumentKind;

  @Column({ type: 'enum', enum: CaptureStatus, enumName: 'document_capture_status', default: CaptureStatus.REVIEW })
  status: CaptureStatus;

  /** Receipts: where the goods arrive. */
  @Column({ name: 'location_id', type: 'uuid', nullable: true })
  locationId: string | null;

  /** Waybills and costs: the shipment. */
  @Column({ name: 'shipment_id', type: 'uuid', nullable: true })
  shipmentId: string | null;

  /** For scope. */
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @Column({ name: 'file_name', length: 255 })
  fileName: string;

  @Column({ name: 'mime_type', length: 100 })
  mimeType: string;

  /** The stored file, when file storage is set up. */
  @Column({ name: 'source_file_id', type: 'uuid', nullable: true })
  sourceFileId: string | null;

  @Column({ name: 'ai_provider', type: 'varchar', length: 30, nullable: true })
  aiProvider: string | null;

  @Column({ name: 'ai_model', type: 'varchar', length: 100, nullable: true })
  aiModel: string | null;

  @Column({ name: 'ai_reading', type: 'jsonb', nullable: true })
  aiReading: Record<string, any> | null;

  @Column({ name: 'ai_raw', type: 'text', nullable: true })
  aiRaw: string | null;

  /** Matching result, shaped for the review screen. */
  @Column({ type: 'jsonb', nullable: true })
  draft: Record<string, any> | null;

  /** What was created or updated on save: goods receipt, shipment, or delivery cost. */
  @Column({ name: 'result_type', type: 'varchar', length: 30, nullable: true })
  resultType: string | null;

  @Column({ name: 'result_id', type: 'uuid', nullable: true })
  resultId: string | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy: string;

  @Column({ name: 'saved_by', type: 'uuid', nullable: true })
  savedBy: string | null;

  @Column({ name: 'saved_at', type: 'timestamptz', nullable: true })
  savedAt: Date | null;

  @Column({ name: 'discarded_by', type: 'uuid', nullable: true })
  discardedBy: string | null;
}
