/** A company that is signing up by itself, and how the Atlas team has set that up. */
import { Column, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { Delivers } from '../settings/entities/organisation-settings.entity';
import { BaseEntity } from '../../common/entities/base.entity';

/** One try. The business is made only once the code is right (and approved, when that is on); then the row goes. */
@Entity('sign_ups')
@Index(['email'])
export class SignUp extends BaseEntity {
  @Column({ name: 'business_name', length: 150 }) businessName: string;
  @Column({ name: 'full_name', length: 150 }) fullName: string;
  @Column({ length: 254 }) email: string;
  /** Whose goods they deliver. */
  @Column({ type: 'varchar', length: 10, default: 'others' }) delivers: Delivers;
  /** Asked, never checked. */
  @Column({ type: 'varchar', length: 20, nullable: true }) phone: string | null;
  @Column({ name: 'password_hash', length: 100, select: false }) passwordHash: string;
  /** The version of the terms they ticked; null when none were asked. */
  @Column({ name: 'terms_version', type: 'int', nullable: true }) termsVersion: number | null;
  /** Null when the email already has an account: then no code is right, and nobody is told why. */
  @Column({ name: 'code_hash', type: 'varchar', length: 64, nullable: true, select: false }) codeHash: string | null;
  @Column({ name: 'code_ends_at', type: 'timestamptz' }) codeEndsAt: Date;
  @Column({ type: 'int', default: 0 }) tries: number;
  @Column({ type: 'int', default: 1 }) sends: number;
  @Column({ name: 'sent_at', type: 'timestamptz' }) sentAt: Date;
  @Column({ type: 'varchar', length: 64, nullable: true }) ip: string | null;
  /** The code was right, and the Atlas team still has to say yes. */
  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true }) confirmedAt: Date | null;
}

/** One row (id 1), like the billing settings. */
@Entity('sign_up_settings')
export class SignUpSettings {
  @PrimaryColumn({ type: 'int', default: 1 }) id: number;
  /** Off: the page says companies can't sign up by themselves now. */
  @Column({ default: true }) open: boolean;
  @Column({ name: 'approve_first', default: false }) approveFirst: boolean;
  /** What a new business gets. Null: no plan. */
  @Column({ name: 'plan_id', type: 'uuid', nullable: true }) planId: string | null;
  /** AI questions a month when there is no plan to say so, because Atlas pays for them. Null = no limit. */
  @Column({ name: 'max_questions', type: 'int', nullable: true, default: 50 }) maxQuestions: number | null;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}
