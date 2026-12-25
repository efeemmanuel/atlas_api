/**
 * delivery_costs and cost_types.
 *
 * Costs are never edited or deleted. A wrong entry gets a reversing entry: the opposite amount,
 * pointing at the original (reverses_id), with a reason. Both stay visible; totals simply add up.
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';

@Entity('cost_types')
@Index(['tenantId', 'name'], { unique: true })
export class CostType extends TenantBaseEntity {
  @Column({ length: 80 })
  name: string;

  @Column({ name: 'is_active', default: true })
  isActive: boolean;
}

/** Append-only. */
@Entity('delivery_costs')
@Index(['tenantId', 'shipmentId'])
export class DeliveryCost {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ name: 'cost_type_id', type: 'uuid' })
  costTypeId: string;

  /** Negative for a reversal. */
  @Column({ type: 'numeric', precision: 14, scale: 2, transformer: quantity })
  amount: number;

  @Column({ length: 3 })
  currency: string;

  @Column({ name: 'cost_date', type: 'date' })
  costDate: string;

  @Column({ name: 'receipt_reference', type: 'varchar', length: 100, nullable: true })
  receiptReference: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  /** Set on a reversal: the entry it cancels. Unique, so an entry can be reversed only once. */
  @Index({ unique: true, where: 'reverses_id IS NOT NULL' })
  @Column({ name: 'reverses_id', type: 'uuid', nullable: true })
  reversesId: string | null;

  /** It came from a receipt of trip money (modules/trips), and can only be undone there. */
  @Column({ name: 'trip_money_id', type: 'uuid', nullable: true })
  tripMoneyId: string | null;

  @Column({ name: 'recorded_by', type: 'uuid', nullable: true })
  recordedBy: string | null;

  @CreateDateColumn({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt: Date;
}
