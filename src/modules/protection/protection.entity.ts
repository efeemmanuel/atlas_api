/**
 * Theft protection:
 *   loss_reports        damage, losses and finds (LSS-00001): to_confirm -> to_approve -> approved | rejected, or cancelled
 *   loss_report_lines   one product (and batch) on it. Until it is decided, what would go out is held
 *   loss_photos         kept here, not with a file service: only people who may open the report see them
 *   surprise_counts     moments drawn by chance for each warehouse and month. No screen and no answer of the API shows the ones still to come
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { AdjustmentType } from '../inventory/entities/documents.entity';
import { quantity } from '../inventory/entities/stock.entity';

export const LOSS_STATUSES = ['to_confirm', 'to_approve', 'approved', 'rejected', 'cancelled'] as const;
export type LossStatus = (typeof LOSS_STATUSES)[number];

@Entity('loss_reports')
@Index(['tenantId', 'number'], { unique: true })
@Index(['tenantId', 'status'])
export class LossReport extends TenantBaseEntity {
  @Column({ length: 20 }) number: string;
  @Column({ type: 'varchar', length: 12 }) type: AdjustmentType;
  @Column({ name: 'location_id', type: 'uuid' }) locationId: string;
  @Column({ name: 'branch_id', type: 'uuid' }) branchId: string;
  @Column({ name: 'reason_id', type: 'uuid' }) reasonId: string;
  @Column({ type: 'varchar', length: 1000, nullable: true }) note: string | null;
  @Column({ type: 'varchar', length: 12 }) status: LossStatus;
  /** The rules as they were when it was reported, so loosening them later doesn't let an open report through. */
  @Column({ name: 'needs_witness', default: false }) needsWitness: boolean;
  @Column({ name: 'needs_outside', default: false }) needsOutside: boolean;
  @Column({ name: 'reported_by', type: 'uuid' }) reportedBy: string;
  @Column({ name: 'witness_id', type: 'uuid', nullable: true }) witnessId: string | null;
  /** False: they looked and it isn't so. */
  @Column({ name: 'witness_agrees', type: 'boolean', nullable: true }) witnessAgrees: boolean | null;
  @Column({ name: 'witness_note', type: 'varchar', length: 500, nullable: true }) witnessNote: string | null;
  @Column({ name: 'witnessed_at', type: 'timestamptz', nullable: true }) witnessedAt: Date | null;
  @Column({ name: 'decided_by', type: 'uuid', nullable: true }) decidedBy: string | null;
  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true }) decidedAt: Date | null;
  @Column({ name: 'decision_note', type: 'varchar', length: 500, nullable: true }) decisionNote: string | null;
  @Column({ name: 'adjustment_id', type: 'uuid', nullable: true }) adjustmentId: string | null;
}

@Entity('loss_report_lines')
@Index(['reportId', 'position'])
export class LossReportLine extends TenantBaseEntity {
  @Column({ name: 'report_id', type: 'uuid' }) reportId: string;
  @Column({ type: 'int' }) position: number;
  @Column({ name: 'product_id', type: 'uuid' }) productId: string;
  @Column({ name: 'batch_id', type: 'uuid', nullable: true }) batchId: string | null;
  /** Counts only: what was counted. */
  @Column({ type: 'numeric', precision: 14, scale: 3, nullable: true, transformer: quantity }) counted: number | null;
  /** What would change (+/-). */
  @Column({ type: 'numeric', precision: 14, scale: 3, transformer: quantity }) change: number;
}

@Entity('loss_photos')
@Index(['tenantId', 'fingerprint'])
export class LossPhoto extends TenantBaseEntity {
  /** Null while the form is still open. */
  @Index() @Column({ name: 'report_id', type: 'uuid', nullable: true }) reportId: string | null;
  @Column({ name: 'uploaded_by', type: 'uuid' }) uploadedBy: string;
  @Column({ name: 'mime_type', length: 30 }) mimeType: string;
  /** SHA-256, so the same picture can't prove two losses. */
  @Column({ length: 64 }) fingerprint: string;
  @Column({ type: 'bytea', select: false }) data: Buffer;
}

@Entity('surprise_counts')
@Index(['tenantId', 'locationId', 'month'])
export class SurpriseCount extends TenantBaseEntity {
  @Column({ name: 'location_id', type: 'uuid' }) locationId: string;
  /** 2026-12, in the business's own time. */
  @Column({ length: 7 }) month: string;
  @Column({ name: 'due_at', type: 'timestamptz' }) dueAt: Date;
  @Column({ type: 'varchar', length: 10, default: 'planned' }) status: 'planned' | 'started' | 'skipped';
  @Column({ name: 'count_id', type: 'uuid', nullable: true }) countId: string | null;
  /** Why it was skipped. */
  @Column({ type: 'varchar', length: 200, nullable: true }) note: string | null;
  /** The owners were told that nobody has counted. */
  @Column({ name: 'told_at', type: 'timestamptz', nullable: true }) toldAt: Date | null;
  /** ... and that goods are missing. */
  @Column({ name: 'short_told', default: false }) shortTold: boolean;
}

export const PROTECTION_ENTITIES = [LossReport, LossReportLine, LossPhoto, SurpriseCount];
