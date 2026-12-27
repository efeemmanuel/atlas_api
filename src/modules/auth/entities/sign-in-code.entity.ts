/** sign_in_codes: the code somebody was emailed to finish signing in, one per person, as a hash. Wrong tries count as wrong passwords do (tries.ts). */
import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('sign_in_codes')
export class SignInCode {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' }) userId: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ name: 'code_hash', type: 'varchar', length: 64, nullable: true }) codeHash: string | null;
  @Column({ name: 'ends_at', type: 'timestamptz' }) endsAt: Date;
  @Column({ name: 'sent_at', type: 'timestamptz' }) sentAt: Date;
  /** How many went out since `sent_from`, for the limit an hour. */
  @Column({ type: 'int', default: 1 }) sent: number;
  @Column({ name: 'sent_from', type: 'timestamptz' }) sentFrom: Date;
}
