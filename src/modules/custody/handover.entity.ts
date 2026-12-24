/**
 * handovers, handover_counts and custody_chain.
 *
 * A handover is one step where goods change hands (production → store, transfer out, transfer in,
 * shipment loading). A maker counts, a different checker counts blind; stock moves only when the
 * two counts agree. A difference opens a recount round for both; if it stays, a supervisor's count can settle it
 * (settings: supervisorAfter). Every count is kept.
 *
 * custody_chain: each confirmed handover and each delivery custody record gets a fingerprint
 * (SHA-256 of its content + the previous fingerprint), so a direct database edit shows up.
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';

export enum HandoverStage {
  PRODUCTION = 'production',
  TRANSFER_DISPATCH = 'transfer_dispatch',
  TRANSFER_RECEIVE = 'transfer_receive',
  SHIPMENT_LOADING = 'shipment_loading',
}

export enum HandoverStatus {
  AWAITING_CHECK = 'awaiting_check',
  RECOUNT = 'recount',
  /** The two counts stayed different: a third person counts, and that count decides. */
  NEEDS_SUPERVISOR = 'needs_supervisor',
  CONFIRMED = 'confirmed',
  CANCELLED = 'cancelled',
}

export interface HandoverLine {
  /** order of lines; also the key counts refer to (transfer line id, shipment line id, or 'main'). */
  key: string;
  lineNumber: number;
  productId: string | null;
  /** Direct deliveries: what it is, in words. */
  description?: string | null;
  /** Set when confirmed. */
  agreed?: number;
}

export interface Pick {
  userId: string;
  at: string;
  /** Why the person before was let go. */
  why?: 'late' | 'asked' | null;
  note?: string | null;
  /** Who asked for somebody else. */
  by?: string | null;
}

@Entity('handovers')
@Index(['tenantId', 'number'], { unique: true })
// One open handover per step of a transfer or shipment.
@Index(['tenantId', 'stage', 'sourceId'], { unique: true, where: "status IN ('awaiting_check','recount','needs_supervisor') AND source_id IS NOT NULL" })
export class Handover extends TenantBaseEntity {
  /** HND-00001 */
  @Column({ length: 20 })
  number: string;

  @Column({ type: 'enum', enum: HandoverStage })
  stage: HandoverStage;

  /** transfer or shipment id; null for production (the receipt is created on confirm). */
  @Column({ name: 'source_id', type: 'uuid', nullable: true })
  sourceId: string | null;

  /** The record created or moved on confirm (production receipt, transfer, shipment). */
  @Column({ name: 'result_id', type: 'uuid', nullable: true })
  resultId: string | null;

  /** For scope: where the counting happens. */
  @Index()
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @Column({ name: 'location_id', type: 'uuid', nullable: true })
  locationId: string | null;

  @Column({ type: 'enum', enum: HandoverStatus, default: HandoverStatus.AWAITING_CHECK })
  status: HandoverStatus;

  @Column({ type: 'int', default: 1 })
  round: number;

  @Column({ type: 'jsonb' })
  lines: HandoverLine[];

  /** Production: the receipt details (product, batch, dates) apart from the quantity. */
  @Column({ type: 'jsonb', nullable: true })
  payload: Record<string, unknown> | null;

  @Column({ name: 'maker_id', type: 'uuid' })
  makerId: string;

  /** Fixed by the first check. */
  @Column({ name: 'checker_id', type: 'uuid', nullable: true })
  checkerId: string | null;

  /** Who Atlas picked to check, by chance; null = anyone who may. */
  @Column({ name: 'picked_id', type: 'uuid', nullable: true })
  pickedId: string | null;

  @Column({ name: 'picked_at', type: 'timestamptz', nullable: true })
  pickedAt: Date | null;

  /** Everyone picked so far, and why somebody else was. */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  picks: Pick[];

  /** Everyone was asked and nobody came: the supervisors have been told. */
  @Column({ name: 'nobody_left_at', type: 'timestamptz', nullable: true })
  nobodyLeftAt: Date | null;

  @Column({ name: 'supervisor_id', type: 'uuid', nullable: true })
  supervisorId: string | null;

  @Column({ name: 'supervisor_note', type: 'varchar', length: 500, nullable: true })
  supervisorNote: string | null;

  /** What was counted: its batches, transfer, shipment and production record. Finds who counted the same goods elsewhere. */
  @Column({ type: 'uuid', array: true, default: () => "'{}'" })
  goods: string[];

  /** Line numbers that differed in the last compared round (never the figures). */
  @Column({ name: 'mismatched_lines', type: 'jsonb', default: () => "'[]'" })
  mismatchedLines: number[];

  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true })
  confirmedAt: Date | null;

  @Column({ name: 'cancelled_by', type: 'uuid', nullable: true })
  cancelledBy: string | null;

  @Column({ name: 'cancel_reason', type: 'varchar', length: 500, nullable: true })
  cancelReason: string | null;
}

export interface CountLine {
  key: string;
  quantity: number;
  /** Transfer receipt: why less arrived than was sent. */
  reason?: string | null;
}

/** One person's count in one round. Never edited. */
@Entity('handover_counts')
@Index(['handoverId', 'round', 'role'], { unique: true })
export class HandoverCount {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'handover_id', type: 'uuid' })
  handoverId: string;

  @Column({ type: 'int' })
  round: number;

  @Column({ length: 10 })
  role: 'maker' | 'checker' | 'supervisor';

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ type: 'jsonb' })
  lines: CountLine[];

  @CreateDateColumn({ name: 'counted_at', type: 'timestamptz' })
  countedAt: Date;
}

/** Fingerprint chain per business (append-only). */
@Entity('custody_chain')
@Index(['tenantId', 'seq'], { unique: true })
@Index(['tenantId', 'recordType', 'recordId'], { unique: true })
export class ChainLink {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ type: 'int' })
  seq: number;

  /** handover / custody_record */
  @Column({ name: 'record_type', length: 30 })
  recordType: string;

  @Column({ name: 'record_id', type: 'uuid' })
  recordId: string;

  @Column({ name: 'prev_hash', length: 64 })
  prevHash: string;

  @Column({ length: 64 })
  hash: string;

  @CreateDateColumn({ name: 'linked_at', type: 'timestamptz' })
  linkedAt: Date;
}
