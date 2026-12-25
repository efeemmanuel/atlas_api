/** A list or report sent as a file every day, week or month; and each file it made, kept for 30 days. */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { Every } from './when';

@Entity('report_schedules')
@Index(['tenantId', 'ownerId'])
export class ReportSchedule {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ name: 'owner_id', type: 'uuid' }) ownerId: string;
  @Column({ length: 80 }) name: string;
  /** Which download (exports/export-kinds.ts), with the filters of its screen. */
  @Column({ name: 'export', length: 40 }) export: string;
  @Column({ type: 'jsonb', default: () => "'{}'" }) filters: Record<string, string>;
  @Column({ length: 4, default: 'xlsx' }) format: 'xlsx' | 'csv';
  @Column({ length: 5 }) every: Every;
  /** Weekday 1–7 (Monday first) for weekly, day 1–28 for monthly. */
  @Column({ type: 'smallint', default: 1 }) day: number;
  /** In the business's own time. */
  @Column({ type: 'smallint', default: 8 }) hour: number;
  /** Who gets it: people of the business. Each gets a file built with their own rights. */
  @Column({ type: 'uuid', array: true, default: () => "'{}'" }) recipients: string[];
  @Column({ default: true }) active: boolean;
  @Column({ name: 'next_run_at', type: 'timestamptz' }) nextRunAt: Date;
  @Column({ name: 'last_run_at', type: 'timestamptz', nullable: true }) lastRunAt: Date | null;
  /** Who could not be sent it last time, and why. */
  @Column({ name: 'last_problem', type: 'varchar', length: 500, nullable: true }) lastProblem: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}

@Entity('report_files')
@Index(['tenantId', 'userId', 'createdAt'])
export class ReportFile {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ name: 'schedule_id', type: 'uuid' }) scheduleId: string;
  /** Who it was made for; only they can open it. */
  @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  @Column({ length: 80 }) name: string;
  @Column({ name: 'file_name', length: 120 }) fileName: string;
  @Column({ name: 'content_type', length: 100 }) contentType: string;
  @Column({ type: 'bytea', select: false }) file: Buffer;
  @Column({ type: 'int' }) size: number;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt: Date;
  @Column({ name: 'opened_at', type: 'timestamptz', nullable: true }) openedAt: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}
