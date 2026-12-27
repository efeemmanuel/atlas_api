/**
 * User = a person who signs in. Every user belongs to exactly one tenant.
 *
 * Security: fields marked @Exclude() are removed from every API response by
 * Nest's ClassSerializerInterceptor (turned on in main.ts), so the password
 * hash and lock counters can never leak.
 */
import { Exclude } from 'class-transformer';
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';

export enum UserStatus {
  ACTIVE = 'active',
  INVITED = 'invited',
  DEACTIVATED = 'deactivated',
}

@Entity('users')
export class User extends TenantBaseEntity {
  // Unique across the whole platform; always stored lowercase.
  @Index({ unique: true })
  @Column({ length: 254 })
  email: string;

  @Exclude()
  @Column({ name: 'password_hash', length: 100 })
  passwordHash: string;

  @Column({ name: 'full_name', length: 150 })
  fullName: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  phone: string | null;

  @Column({ type: 'enum', enum: UserStatus, default: UserStatus.ACTIVE })
  status: UserStatus;

  /**
   * TEMPORARY until Module 5 (roles and permissions):
   * marks the person who registered the business as its administrator.
   */
  @Column({ name: 'is_owner', default: false })
  isOwner: boolean;

  // Brute-force protection: after too many failures, login is locked until lockedUntil.
  @Exclude()
  @Column({ name: 'failed_login_count', default: 0 })
  failedLoginCount: number;

  @Exclude()
  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  /** An authenticator app for the second step (second-step.service.ts): its key, locked, and since when it counts. */
  @Exclude()
  @Column({ name: 'app_secret', type: 'varchar', length: 200, nullable: true, select: false })
  appSecret: string | null;

  @Column({ name: 'app_on_at', type: 'timestamptz', nullable: true })
  appOnAt: Date | null;

  @Exclude()
  @Column({ name: 'app_last_step', type: 'int', default: 0 })
  appLastStep: number;

  @Column({ name: 'last_login_at', type: 'timestamptz', nullable: true })
  lastLoginAt: Date | null;

  // True when added with a temporary password: they must set their own at first sign-in.
  @Column({ name: 'must_change_password', default: false })
  mustChangePassword: boolean;

  @Column({ name: 'deactivated_at', type: 'timestamptz', nullable: true })
  deactivatedAt: Date | null;
}
