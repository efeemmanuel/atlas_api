/**
 * client_links: a client's own page (/s/<token>), one per client. This address always asks who they are: their phone number, then a code. `closed_at`: the business cut them off.
 * client_days: the address that goes out in a message. It opens that day without signing in for 24 hours, and asks who they are after that.
 * client_sessions: a phone or computer that signed in with the code.
 * delivery_requests: a delivery the client typed there. It is only a wish until the office accepts it; then it becomes a delivery (shipment_id).
 */
import { Column, Entity, Index } from 'typeorm';
import { locked } from '../../common/link-key';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import type { RequestDto } from './client-links.dto';

@Entity('client_links')
export class ClientLink extends TenantBaseEntity {
  @Index({ unique: true })
  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId: string;

  @Index({ unique: true })
  @Column({ name: 'token_hash', length: 64 })
  tokenHash: string;

  /** The key in the address, locked in the table (common/link-key.ts). */
  @Column({ name: 'token_locked', type: 'varchar', length: 160, transformer: locked })
  token: string;

  /** Cut off by the business: no address of theirs opens until somebody there gives them the page again. */
  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt: Date | null;

  /** The code to sign in, hashed, and how often it was tried. */
  @Column({ name: 'code_hash', type: 'varchar', length: 64, nullable: true })
  codeHash: string | null;

  @Column({ name: 'code_ends_at', type: 'timestamptz', nullable: true })
  codeEndsAt: Date | null;

  @Column({ name: 'code_tries', type: 'int', default: 0 })
  codeTries: number;

  /** So many codes were sent since `codes_from`, at most a few an hour: each can cost the business an SMS. */
  @Column({ name: 'codes_sent', type: 'int', default: 0 })
  codesSent: number;

  @Column({ name: 'codes_from', type: 'timestamptz', nullable: true })
  codesFrom: Date | null;

  @Column({ name: 'code_sent_at', type: 'timestamptz', nullable: true })
  codeSentAt: Date | null;
}

@Entity('client_days')
@Index(['partnerId', 'day'], { unique: true })
export class ClientDay extends TenantBaseEntity {
  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId: string;

  /** Their day, in the time zone of the business. */
  @Column({ type: 'date' })
  day: string;

  @Index({ unique: true })
  @Column({ name: 'token_hash', length: 64 })
  tokenHash: string;

  /** The key in the address, locked in the table (common/link-key.ts). */
  @Column({ name: 'token_locked', type: 'varchar', length: 160, transformer: locked })
  token: string;

  /** 24 hours after it was made. */
  @Column({ name: 'open_until', type: 'timestamptz' })
  openUntil: Date;
}

@Entity('client_sessions')
export class ClientSession extends TenantBaseEntity {
  @Index()
  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId: string;

  @Index({ unique: true })
  @Column({ name: 'token_hash', length: 64 })
  tokenHash: string;

  @Column({ name: 'ends_at', type: 'timestamptz' })
  endsAt: Date;
}
export const CLIENT_LINK_ENTITIES = [ClientLink, ClientDay, ClientSession];

export const REQUEST_STATUS = ['waiting', 'accepted', 'refused', 'withdrawn'] as const;
export type RequestStatus = (typeof REQUEST_STATUS)[number];

@Entity('delivery_requests')
@Index(['tenantId', 'status'])
export class DeliveryRequest extends TenantBaseEntity {
  @Index()
  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId: string;

  /** The branch that sees it: the client's own, else the main one. */
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  /** As they typed it. Never a price: that is the office's. */
  @Column({ type: 'jsonb' })
  details: RequestDto;

  @Column({ type: 'varchar', length: 10, default: 'waiting' })
  status: RequestStatus;

  @Column({ name: 'shipment_id', type: 'uuid', nullable: true })
  shipmentId: string | null;

  /** Why the office refused it; the client reads this. */
  @Column({ type: 'varchar', length: 300, nullable: true })
  reason: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt: Date | null;
}
