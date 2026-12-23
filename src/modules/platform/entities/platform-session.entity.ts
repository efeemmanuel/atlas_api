/** Platform refresh tokens, one row per signed-in device. Only a hash is stored; each refresh replaces the token. */
import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

@Entity('platform_sessions')
export class PlatformSession extends BaseEntity {
  @Index()
  @Column({ name: 'admin_id', type: 'uuid' })
  adminId: string;

  @Index({ unique: true })
  @Column({ name: 'token_hash', length: 64 })
  tokenHash: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;
}
