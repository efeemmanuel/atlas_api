/** pack_requests: a business asks for one more sector pack, with the kind of business it is there. The Atlas team answers; a yes changes its setup and goes on its next bill. */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { PackKey } from '../../settings/catalog';

export const REQUEST_STATUSES = ['waiting', 'approved', 'refused', 'cancelled'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

@Entity('pack_requests')
@Index(['tenantId', 'createdAt'])
@Index('one_waiting_request', ['tenantId', 'pack'], { unique: true, where: `status = 'waiting'` })
export class PackRequest {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ type: 'varchar', length: 20 })
  pack: PackKey;

  /** MODELS in settings/catalog.ts. Null: the pack comes whole. */
  @Column({ type: 'varchar', length: 30, nullable: true })
  model: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  @Column({ type: 'varchar', length: 12, default: 'waiting' })
  status: RequestStatus;

  @Column({ name: 'asked_by', type: 'uuid' })
  askedBy: string;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt: Date | null;

  /** Why not. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  answer: string | null;

  /** What it was agreed to cost, in the currency and period of the plan. Null without a plan. */
  @Column({ type: 'numeric', precision: 14, scale: 2, nullable: true, transformer: { to: (v: number | null) => v, from: (v: string | null) => (v === null ? null : Number(v)) } })
  price: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
