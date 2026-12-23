/**
 * delivery_links and custody_records.
 *
 * A delivery link opens one shipment for a driver or receiver without a login. Only a hash of its
 * token is stored. A one-time code for the receiver lives on the link (hashed, 15 minutes, 5 tries).
 * Custody records are the handovers (loading confirmed, delivered, corrections): never edited or deleted.
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { quantity } from '../inventory/entities/stock.entity';

export enum LinkRole {
  DRIVER = 'driver',
  RECEIVER = 'receiver',
}

export enum CustodyKind {
  LOADING_CONFIRMED = 'loading_confirmed',
  DELIVERED = 'delivered',
  CORRECTION = 'correction',
}

@Entity('delivery_links')
@Index(['tenantId', 'shipmentId'])
export class DeliveryLink {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ type: 'enum', enum: LinkRole })
  role: LinkRole;

  @Index({ unique: true })
  @Column({ name: 'token_hash', length: 64 })
  tokenHash: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  /** Set when the delivery is recorded through it (or a newer link replaces it). */
  @Column({ name: 'used_at', type: 'timestamptz', nullable: true })
  usedAt: Date | null;

  @Column({ name: 'code_hash', type: 'varchar', length: 64, nullable: true })
  codeHash: string | null;

  @Column({ name: 'code_expires_at', type: 'timestamptz', nullable: true })
  codeExpiresAt: Date | null;

  @Column({ name: 'code_attempts', type: 'int', default: 0 })
  codeAttempts: number;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

export interface CustodyLine {
  shipmentLineId: string;
  quantity: number;
  /** Shortage or damage. */
  reason?: string | null;
}

/** Append-only: there is no update path in code. */
@Entity('custody_records')
@Index(['tenantId', 'shipmentId'])
export class CustodyRecord {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ type: 'enum', enum: CustodyKind })
  kind: CustodyKind;

  /** user / delivery_link */
  @Column({ name: 'actor_type', length: 20 })
  actorType: string;

  /** The user id, or the delivery link id. */
  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId: string | null;

  @Column({ type: 'jsonb' })
  lines: CustodyLine[];

  @Column({ name: 'receiver_name', type: 'varchar', length: 150, nullable: true })
  receiverName: string | null;

  /** code / signature / both / none */
  @Column({ name: 'proof_method', type: 'varchar', length: 20, nullable: true })
  proofMethod: string | null;

  /** PNG data URL, at most ~200 KB. */
  @Column({ type: 'text', nullable: true, select: false })
  signature: string | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity })
  latitude: number | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity })
  longitude: number | null;

  /** For a correction: the record it corrects. */
  @Column({ name: 'corrects_id', type: 'uuid', nullable: true })
  correctsId: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  @CreateDateColumn({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt: Date;
}
