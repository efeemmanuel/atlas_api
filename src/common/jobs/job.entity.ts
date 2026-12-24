/**
 * background_jobs: work to be done outside a request, kept in the database so a restart loses nothing. A finished job's row is
 * removed; one that failed for good stays a month, with the reason.
 * background_timers: work that repeats. The row says when it is next due, so only one server does it, and a restart neither skips nor delays it.
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';

export type JobStatus = 'waiting' | 'running' | 'failed';

@Entity('background_jobs')
@Index(['status', 'runAt'])
@Index(['key'], { unique: true, where: "key IS NOT NULL AND status <> 'failed'" })
export class BackgroundJob {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  /** Null for Atlas's own work. */
  @Index()
  @Column({ name: 'tenant_id', type: 'uuid', nullable: true })
  tenantId: string | null;

  @Column({ length: 60 })
  kind: string;

  /** What the job needs to know: ids where possible. Never a password, a sign-in link or a code. */
  @Column({ type: 'jsonb' })
  payload: Record<string, unknown>;

  /** The same work asked for twice is kept once, until it has been done. */
  @Column({ type: 'varchar', length: 160, nullable: true })
  key: string | null;

  @Column({ length: 10, default: 'waiting' })
  status: JobStatus;

  @Column({ name: 'run_at', type: 'timestamptz', default: () => 'now()' })
  runAt: Date;

  @Column({ type: 'int', default: 0 })
  tries: number;

  /** While it runs, its server keeps moving this forward. Once it has passed, that server is gone and another may take over. */
  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  @Column({ name: 'last_error', type: 'varchar', length: 500, nullable: true })
  lastError: string | null;
}

@Entity('background_timers')
export class BackgroundTimer {
  @PrimaryColumn({ length: 60 })
  name: string;

  @Column({ name: 'every_ms', type: 'int' })
  everyMs: number;

  @Column({ name: 'next_at', type: 'timestamptz' })
  nextAt: Date;

  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  @Column({ name: 'last_ok_at', type: 'timestamptz', nullable: true })
  lastOkAt: Date | null;

  @Column({ name: 'last_error', type: 'varchar', length: 500, nullable: true })
  lastError: string | null;
}
