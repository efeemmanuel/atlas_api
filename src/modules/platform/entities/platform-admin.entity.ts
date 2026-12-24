/**
 * PlatformAdmin = a person who runs Atlas itself. Not a tenant's user: a separate table, sign-in and session.
 * The first is made on the server (npm run platform:admin), the rest on the Team screen; never from a public page.
 */
import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

@Entity('platform_admins')
export class PlatformAdmin extends BaseEntity {
  @Index({ unique: true })
  @Column({ length: 254 })
  email: string;

  @Column({ name: 'full_name', length: 150 })
  fullName: string;

  @Column({ name: 'password_hash', length: 100, select: false })
  passwordHash: string;

  /** PlatformRole ids. No role = may only sign in. */
  @Column({ name: 'role_ids', type: 'uuid', array: true, default: () => "'{}'" })
  roleIds: string[];

  /** Authenticator app key, encrypted. In use once totpConfirmedAt is set. */
  @Column({ name: 'totp_secret', type: 'varchar', length: 200, nullable: true, select: false })
  totpSecret: string | null;

  @Column({ name: 'totp_confirmed_at', type: 'timestamptz', nullable: true })
  totpConfirmedAt: Date | null;

  /** The time step of the last code used, so one code can't be used twice. */
  @Column({ name: 'totp_last_step', type: 'int', default: 0 })
  totpLastStep: number;

  @Column({ default: true })
  active: boolean;

  @Column({ name: 'failed_login_count', default: 0 })
  failedLoginCount: number;

  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  @Column({ name: 'last_login_at', type: 'timestamptz', nullable: true })
  lastLoginAt: Date | null;
}
