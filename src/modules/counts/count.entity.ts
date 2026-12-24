/**
 * Stock counts (CNT-00001): a sheet for one warehouse. counting -> submitted -> approved, or back to counting for a recount.
 *   stock_counts         the sheet
 *   stock_count_lines    one product (and batch) on it
 *   stock_count_events   who did what, and when
 * A line keeps `expected`: what the system said at the moment it was counted. The difference from that is what is put right, so goods
 * that come and go before the approval don't spoil the count.
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';

export type CountStatus = 'counting' | 'submitted' | 'approved' | 'cancelled';
export type CountScope = 'all' | 'categories' | 'products';
/** What a line said before it was sent back. */
export interface EarlierCount { counted: number; expected: number; by: string | null; at: string | null }

@Entity('stock_counts')
@Index(['tenantId', 'number'], { unique: true })
export class StockCount extends TenantBaseEntity {
  @Column({ length: 20 }) number: string;
  @Column({ type: 'varchar', length: 100, nullable: true }) name: string | null;
  @Column({ name: 'location_id', type: 'uuid' }) locationId: string;
  @Index() @Column({ name: 'branch_id', type: 'uuid' }) branchId: string;
  @Column({ type: 'varchar', length: 12, default: 'counting' }) status: CountStatus;
  @Column({ type: 'varchar', length: 12, default: 'all' }) scope: CountScope;
  /** Whoever counts is not shown what the system says. */
  @Column({ default: true }) blind: boolean;
  /** Started by Atlas at a moment nobody knew. Only an owner can cancel it. */
  @Column({ default: false }) surprise: boolean;
  /** Who counts. Empty: anyone here who may count. */
  @Column({ name: 'counter_ids', type: 'uuid', array: true, default: () => "'{}'" }) counterIds: string[];
  @Column({ name: 'due_on', type: 'date', nullable: true }) dueOn: string | null;
  @Column({ type: 'varchar', length: 1000, nullable: true }) note: string | null;
  @Column({ name: 'created_by', type: 'uuid', nullable: true }) createdBy: string | null;
  @Column({ name: 'submitted_by', type: 'uuid', nullable: true }) submittedBy: string | null;
  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true }) submittedAt: Date | null;
  @Column({ name: 'decided_by', type: 'uuid', nullable: true }) decidedBy: string | null;
  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true }) decidedAt: Date | null;
  /** The stock adjustment the approval made. */
  @Column({ name: 'adjustment_id', type: 'uuid', nullable: true }) adjustmentId: string | null;
  /** How often lines were sent back. */
  @Column({ type: 'int', default: 0 }) recounts: number;
}

@Entity('stock_count_lines')
@Index(['countId', 'position'])
export class StockCountLine extends TenantBaseEntity {
  @Column({ name: 'count_id', type: 'uuid' }) countId: string;
  @Column({ type: 'int' }) position: number;
  @Column({ name: 'product_id', type: 'uuid' }) productId: string;
  @Column({ name: 'batch_id', type: 'uuid', nullable: true }) batchId: string | null;
  @Column({ type: 'numeric', precision: 14, scale: 3, nullable: true, transformer: quantity }) counted: number | null;
  @Column({ type: 'numeric', precision: 14, scale: 3, nullable: true, transformer: quantity }) expected: number | null;
  @Column({ type: 'varchar', length: 300, nullable: true }) note: string | null;
  @Column({ name: 'counted_by', type: 'uuid', nullable: true }) countedBy: string | null;
  @Column({ name: 'counted_at', type: 'timestamptz', nullable: true }) countedAt: Date | null;
  /** Not on the sheet at first: somebody found it on the shelf. */
  @Column({ default: false }) added: boolean;
  /** Sent back: must be counted again. */
  @Column({ default: false }) recount: boolean;
  @Column({ type: 'jsonb', default: () => "'[]'" }) earlier: EarlierCount[];
}

@Entity('stock_count_events')
@Index(['countId', 'createdAt'])
export class StockCountEvent extends TenantBaseEntity {
  @Column({ name: 'count_id', type: 'uuid' }) countId: string;
  @Column({ type: 'varchar', length: 20 }) what: 'started' | 'submitted' | 'taken_back' | 'recount' | 'approved' | 'cancelled';
  @Column({ type: 'varchar', length: 500, nullable: true }) note: string | null;
  @Column({ name: 'user_id', type: 'uuid', nullable: true }) userId: string | null;
}

export const COUNT_ENTITIES = [StockCount, StockCountLine, StockCountEvent];
