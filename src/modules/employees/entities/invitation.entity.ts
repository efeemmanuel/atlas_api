/**
 * An invitation for someone to join a business.
 * The person opens the link, sets a password, and their user account is created then.
 *
 * Only a hash of the link token is stored, never the token itself.
 * "Expired" isn't stored: a pending invite past expiresAt is reported as expired.
 */
import { Exclude } from 'class-transformer';
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';

export enum InvitationStatus {
  PENDING = 'pending',
  ACCEPTED = 'accepted',
  REVOKED = 'revoked',
  EXPIRED = 'expired', // never saved; shown for pending invites past their expiry
}

/** Roles and branches to give the person. Applied when roles arrive in Module 5. */
export interface InvitationAccess {
  roles?: string[];
  branches?: string[];
  /** The first person of a new business (set only by the platform admin): becomes its owner. */
  owner?: boolean;
}

@Entity('invitations')
@Index(['tenantId', 'email'])
export class Invitation extends TenantBaseEntity {
  @Column({ length: 254 })
  email: string;

  @Column({ name: 'full_name', length: 150 })
  fullName: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  phone: string | null;

  @Exclude()
  @Index({ unique: true })
  @Column({ name: 'token_hash', length: 64 })
  tokenHash: string;

  @Column({ type: 'jsonb', default: {} })
  access: InvitationAccess;

  @Column({ name: 'invited_by', type: 'uuid' })
  invitedBy: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ name: 'accepted_at', type: 'timestamptz', nullable: true })
  acceptedAt: Date | null;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @Column({ type: 'enum', enum: InvitationStatus, default: InvitationStatus.PENDING })
  status: InvitationStatus;
}
