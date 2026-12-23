/**
 * sync_actions: every action a device queued offline, by its device-made key (unique per business).
 * It is what makes a retry harmless: the second time, the stored outcome is returned and nothing runs.
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export enum SyncStatus {
  PROCESSING = 'processing',
  APPLIED = 'applied',
  REJECTED = 'rejected',
  DISMISSED = 'dismissed', // a rejected action the user has dealt with
}

@Entity('sync_actions')
@Index(['tenantId', 'key'], { unique: true })
@Index(['tenantId', 'userId', 'status'])
export class SyncAction {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  /** Made on the device (a UUID is best). */
  @Column({ length: 100 })
  key: string;

  /** Who sent it: a signed-in user, or a driver/receiver link. */
  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ name: 'link_id', type: 'uuid', nullable: true })
  linkId: string | null;

  @Column({ name: 'device_id', type: 'varchar', length: 100, nullable: true })
  deviceId: string | null;

  @Column({ length: 40 })
  type: string;

  @Column({ type: 'jsonb' })
  payload: Record<string, unknown>;

  /** When it happened on the device (as the device reported it). */
  @Column({ name: 'happened_at', type: 'timestamptz' })
  happenedAt: Date;

  @Column({ type: 'enum', enum: SyncStatus, default: SyncStatus.PROCESSING })
  status: SyncStatus;

  /** Applied: what was created or changed (type + id). */
  @Column({ type: 'jsonb', nullable: true })
  result: Record<string, unknown> | null;

  /** Rejected: { code, message } exactly as the online route would have said it. */
  @Column({ type: 'jsonb', nullable: true })
  error: Record<string, unknown> | null;

  @CreateDateColumn({ name: 'received_at', type: 'timestamptz' })
  receivedAt: Date;

  @Column({ name: 'applied_at', type: 'timestamptz', nullable: true })
  appliedAt: Date | null;
}
