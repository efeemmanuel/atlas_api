import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** Fingerprint chain per business (append-only). */
@Entity('custody_chain')
@Index(['tenantId', 'seq'], { unique: true })
@Index(['tenantId', 'recordType', 'recordId'], { unique: true })
export class ChainLink {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ type: 'int' })
  seq: number;

  /** custody_record: a loading confirmed, a delivery or a correction. Links from before may say handover. */
  @Column({ name: 'record_type', length: 30 })
  recordType: string;

  @Column({ name: 'record_id', type: 'uuid' })
  recordId: string;

  @Column({ name: 'prev_hash', length: 64 })
  prevHash: string;

  @Column({ length: 64 })
  hash: string;

  @CreateDateColumn({ name: 'linked_at', type: 'timestamptz' })
  linkedAt: Date;
}
