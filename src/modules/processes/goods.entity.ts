/**
 * The goods of a process, from the day they come in to the day they leave.
 * process_counts  one count at one step: what should be there, what was counted, by whom, and who agreed. Nothing moves before a second person approves
 * process_goods   the process's own book: every approved count adds or takes away here. `origin_run_id` is the process the goods first came in with, so goods
 *                 that were joined to a later process stay apart from its own
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';

/** What a step does with the goods. */
export const GOODS_KINDS = [
  { key: 'in', name: 'Goods come in', module: 'inventory' },
  { key: 'count', name: 'Count what is in the warehouse', module: 'inventory' },
  { key: 'move', name: 'Move to another warehouse', module: 'inventory' },
  { key: 'out', name: 'Goods go out to customers', module: 'orders' },
] as const;
export type GoodsKind = (typeof GOODS_KINDS)[number]['key'];
export const GOODS_KEYS = GOODS_KINDS.map((k) => k.key);

/** A move is counted twice: when it leaves, and when it arrives. */
export type CountKind = 'in' | 'count' | 'send' | 'arrive' | 'out';
/** Open: to be counted. Counted: waits for a second person. */
export type CountStatus = 'open' | 'counted' | 'approved' | 'cancelled';
export const PAYERS = ['business', 'person', 'supplier', 'carrier', 'customer'] as const;
export type Payer = (typeof PAYERS)[number];

export interface Entry { batchNumber: string | null; expiresAt: string | null; quantity: number }
export interface CountLine {
  productId: string;
  name: string;
  unit: string;
  batched: boolean;
  expires: boolean;
  expected: number;
  counted: number | null;
  /** Goods coming in with batch numbers: what was counted of each. */
  entries?: Entry[];
}
/** Goods of one origin, on their way with a transfer. */
export interface Lot { originRunId: string; productId: string; batchId: string | null; quantity: number }
export interface Round { lines: { productId: string; counted: number | null }[]; by: string | null; at: string; sentBackBy: string; why: string }

@Entity('process_counts')
@Index(['runId', 'stepId'])
@Index(['tenantId', 'status'])
export class ProcessCount extends TenantBaseEntity {
  @Column({ name: 'run_id', type: 'uuid' })
  runId: string;

  @Column({ name: 'step_id', type: 'uuid' })
  stepId: string;

  @Column({ type: 'varchar', length: 10 })
  kind: CountKind;

  @Column({ type: 'varchar', length: 10, default: 'open' })
  status: CountStatus;

  /** Where the counting happens. */
  @Column({ name: 'location_id', type: 'uuid' })
  locationId: string;

  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  /** Leaving: where the goods go. Arriving: where they came from. */
  @Column({ name: 'other_location_id', type: 'uuid', nullable: true })
  otherLocationId: string | null;

  @Column({ name: 'order_id', type: 'uuid', nullable: true })
  orderId: string | null;

  @Column({ type: 'jsonb' })
  lines: CountLine[];

  @Column({ type: 'jsonb', default: () => "'[]'" })
  lots: Lot[];

  /** Counts that were sent back. */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  rounds: Round[];

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  @Column({ name: 'counted_by', type: 'uuid', nullable: true })
  countedBy: string | null;

  @Column({ name: 'counted_at', type: 'timestamptz', nullable: true })
  countedAt: Date | null;

  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy: string | null;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt: Date | null;

  /** Why the count differs from what was expected, in words of whoever approved. */
  @Column({ name: 'gap_reason', type: 'varchar', length: 500, nullable: true })
  gapReason: string | null;

  @Column({ type: 'varchar', length: 10, nullable: true })
  payer: Payer | null;

  @Column({ name: 'payer_name', type: 'varchar', length: 150, nullable: true })
  payerName: string | null;

  @Column({ name: 'pay_amount', type: 'numeric', precision: 14, scale: 2, nullable: true, transformer: quantity })
  payAmount: number | null;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt: Date | null;

  @Column({ name: 'paid_noted_by', type: 'uuid', nullable: true })
  paidNotedBy: string | null;

  /** The record the approved count made: a goods receipt, a transfer, a shipment... */
  @Column({ name: 'record_type', type: 'varchar', length: 30, nullable: true })
  recordType: string | null;

  @Column({ name: 'record_id', type: 'uuid', nullable: true })
  recordId: string | null;
}

export type BookKind = 'in' | 'sent' | 'arrived' | 'out' | 'missing' | 'found' | 'joined' | 'passed_on';

/** Only ever added to. */
@Entity('process_goods')
@Index(['runId', 'productId'])
export class ProcessGoods {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'run_id', type: 'uuid' })
  runId: string;

  @Column({ name: 'origin_run_id', type: 'uuid' })
  originRunId: string;

  @Column({ name: 'product_id', type: 'uuid' })
  productId: string;

  @Column({ name: 'location_id', type: 'uuid' })
  locationId: string;

  @Column({ name: 'batch_id', type: 'uuid', nullable: true })
  batchId: string | null;

  @Column({ type: 'varchar', length: 10 })
  kind: BookKind;

  @Column({ type: 'numeric', precision: 14, scale: 3, transformer: quantity })
  quantity: number;

  @Column({ name: 'count_id', type: 'uuid', nullable: true })
  countId: string | null;

  /** Joined or passed on: the process on the other side. */
  @Index()
  @Column({ name: 'other_run_id', type: 'uuid', nullable: true })
  otherRunId: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  at: Date;
}
