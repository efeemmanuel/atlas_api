/**
 * Bulk jobs: one uploaded file, checked row by row, then run after someone confirms.
 * `type` lets other modules reuse this later (products, customers...).
 *
 * Flow:  upload -> ready (preview) -> confirm -> running -> completed
 *                            \-> cancel -> cancelled
 */
import { Column, Entity, Index, ManyToOne, JoinColumn } from 'typeorm';
import { TenantBaseEntity } from '../entities/base.entity';

export enum BulkJobStatus {
  READY = 'ready', // checked; waiting for the owner to confirm
  RUNNING = 'running',
  COMPLETED = 'completed',
  FAILED = 'failed', // the job itself crashed (individual row failures don't fail the job)
  CANCELLED = 'cancelled',
}

export enum BulkRowStatus {
  VALID = 'valid',
  INVALID = 'invalid',
  DONE = 'done',
  FAILED = 'failed',
  SKIPPED = 'skipped', // not run because the job was cancelled
}

@Entity('bulk_jobs')
@Index(['tenantId', 'status'])
export class BulkJob extends TenantBaseEntity {
  @Column({ length: 30 })
  type: string;

  @Column({ name: 'file_name', length: 255 })
  fileName: string;

  @Column({ type: 'enum', enum: BulkJobStatus, default: BulkJobStatus.READY })
  status: BulkJobStatus;

  @Column({ name: 'total_rows', default: 0 })
  totalRows: number;

  @Column({ name: 'valid_rows', default: 0 })
  validRows: number;

  @Column({ name: 'success_count', default: 0 })
  successCount: number;

  @Column({ name: 'failed_count', default: 0 })
  failedCount: number;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy: string;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt: Date | null;
}

@Entity('bulk_job_rows')
@Index(['jobId', 'rowNumber'], { unique: true })
export class BulkJobRow {
  @Column({ primary: true, type: 'uuid', generated: 'uuid' })
  id: string;

  @Column({ name: 'job_id', type: 'uuid' })
  jobId: string;

  @ManyToOne(() => BulkJob, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'job_id' })
  job?: BulkJob;

  /** Row number as the user sees it in their file (header is row 1). */
  @Column({ name: 'row_number' })
  rowNumber: number;

  /** The row exactly as uploaded. */
  @Column({ type: 'jsonb' })
  data: Record<string, string>;

  @Column({ type: 'enum', enum: BulkRowStatus })
  status: BulkRowStatus;

  @Column({ name: 'error_code', type: 'varchar', length: 50, nullable: true })
  errorCode: string | null;

  @Column({ name: 'error_message', type: 'varchar', length: 300, nullable: true })
  errorMessage: string | null;
}
