/**
 * delivery_links and custody_records.
 *
 * A delivery link opens one shipment for a driver or receiver without a login. Only a hash of its
 * token is stored. The receiver's code is worked out (code.ts), never stored; a link counts the wrong tries made with it, and all links of a delivery count together.
 * rider_pages: one address per rider (/r/<token>) with everything they carry; each delivery on it is opened with "<token>.<delivery id>".
 * Custody records are the handovers (loading confirmed, delivered, corrections): never edited or deleted.
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { locked } from '../../common/link-key';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../../common/numbers';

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

  @Column({ name: 'code_attempts', type: 'int', default: 0 })
  codeAttempts: number;

  /** Opened from the rider's own page: what they agreed to there counts here. */
  @Column({ name: 'rider_page_id', type: 'uuid', nullable: true })
  riderPageId: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

/**
 * It opens on one phone: the one where the rider said it is theirs (`phone_hash`). Another one asks (`ask_…`), and the office lets it in, in place of the first.
 * A new address forgets the phone.
 */
@Entity('rider_pages')
export class RiderPage extends TenantBaseEntity {
  @Index({ unique: true }) @Column({ name: 'driver_id', type: 'uuid' }) driverId: string;
  @Index({ unique: true }) @Column({ name: 'token_hash', length: 64 }) tokenHash: string;
  /** The key in the address, locked in the table (common/link-key.ts). */
  @Column({ name: 'token_locked', type: 'varchar', length: 160, transformer: locked }) token: string;

  @Column({ name: 'phone_hash', type: 'varchar', length: 64, nullable: true }) phoneHash: string | null;
  /** "Chrome on Android". */
  @Column({ name: 'phone_name', type: 'varchar', length: 60, nullable: true }) phoneName: string | null;
  @Column({ name: 'phone_since', type: 'timestamptz', nullable: true }) phoneSince: Date | null;

  @Column({ name: 'ask_hash', type: 'varchar', length: 64, nullable: true }) askHash: string | null;
  @Column({ name: 'ask_name', type: 'varchar', length: 60, nullable: true }) askName: string | null;
  @Column({ name: 'asked_at', type: 'timestamptz', nullable: true }) askedAt: Date | null;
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

  /** code / signature / both / photo (no code) / wrong_code (typed without network, and wrong) / none */
  @Column({ name: 'proof_method', type: 'varchar', length: 20, nullable: true })
  proofMethod: string | null;

  /** PNG data URL, at most ~200 KB. */
  @Column({ type: 'text', nullable: true, select: false })
  signature: string | null;

  /** JPG data URL, taken when the receiver had no code. */
  @Column({ type: 'text', nullable: true, select: false })
  photo: string | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity })
  latitude: number | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity })
  longitude: number | null;

  /** For a correction: the record it corrects. */
  @Column({ name: 'corrects_id', type: 'uuid', nullable: true })
  correctsId: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  /** The phone's own number for it: the same answer sent twice is kept once. */
  @Index({ unique: true })
  @Column({ type: 'uuid', nullable: true })
  ref: string | null;

  /** When it really happened, if the phone had no network and sent it later. */
  @Column({ name: 'happened_at', type: 'timestamptz', nullable: true })
  happenedAt: Date | null;

  @CreateDateColumn({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt: Date;
}
