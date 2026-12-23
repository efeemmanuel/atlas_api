/**
 * Refresh tokens (one row per signed-in device).
 *
 * The short-lived access token (15 min) is used on every request.
 * The long-lived refresh token (7 days) is used only to get a new access token.
 *
 * We store only a HASH of the refresh token, so a database leak doesn't
 * hand out working tokens. Each refresh rotates the token (old one revoked),
 * and logout revokes it.
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';

@Entity('refresh_tokens')
export class RefreshToken extends TenantBaseEntity {
  @Index()
  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Index({ unique: true })
  @Column({ name: 'token_hash', length: 64 })
  tokenHash: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;
}
