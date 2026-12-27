/**
 * known_devices: every phone or computer somebody signed in on. `trusted_until`: the second step was done there and it may skip it until then.
 * Taking one away, or a new password, ends the sign-in there at once (JwtStrategy looks for the row). Only a hash of its key is kept.
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';

@Entity('known_devices')
export class KnownDevice extends TenantBaseEntity {
  @Index() @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  @Index({ unique: true }) @Column({ name: 'key_hash', length: 64 }) keyHash: string;
  /** "Chrome on Android": what the browser says it is. */
  @Column({ length: 60 }) name: string;
  @Column({ name: 'trusted_until', type: 'timestamptz', nullable: true }) trustedUntil: Date | null;
  @Column({ name: 'last_seen_at', type: 'timestamptz' }) lastSeenAt: Date;
}
