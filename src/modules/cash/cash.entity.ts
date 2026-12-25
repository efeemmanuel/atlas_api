/**
 * Money collected at the door, from the receiver's hand to the client's.
 *
 *   cash_collections   one per delivery that had something to collect: what should have been paid, what was, and whose it is
 *                        driver -> handing -> office   (a transfer goes from driver to office once somebody saw it in the bank)
 *   cash_handovers     CSH-00001, a driver gives in what they hold: one person counts, a second one counts again. What is missing stays on it
 *   cash_payouts       CPO-00001, what was collected for a client, paid to them; never deleted, only taken back
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';
import { PayMethod } from '../invoices/invoice.entity';

const money = { type: 'numeric', precision: 16, scale: 2, transformer: quantity } as const;
/** Who pays for the delivery: the receiver on top of the goods, out of the money for the goods, the client later, or it is paid already. */
export const FEE_FROM = ['receiver', 'goods', 'client', 'paid'] as const;
export type FeeFrom = (typeof FEE_FROM)[number];

@Entity('cash_collections')
@Index(['tenantId', 'status'])
export class CashCollection extends TenantBaseEntity {
  @Index({ unique: true }) @Column({ name: 'shipment_id', type: 'uuid' }) shipmentId: string;
  @Column({ name: 'branch_id', type: 'uuid' }) branchId: string;
  /** Who holds it: one of the business's drivers, or (null) somebody from outside, by name. */
  @Index() @Column({ name: 'driver_id', type: 'uuid', nullable: true }) driverId: string | null;
  @Column({ type: 'varchar', length: 150, nullable: true }) carrier: string | null;
  @Index() @Column({ name: 'customer_partner_id', type: 'uuid', nullable: true }) customerPartnerId: string | null;
  @Column({ length: 3 }) currency: string;
  @Column(money) expected: number;
  @Column(money) collected: number;
  @Column({ type: 'varchar', length: 8 }) method: 'cash' | 'transfer';
  /** Why it was less, or was put right later. */
  @Column({ type: 'varchar', length: 300, nullable: true }) note: string | null;
  @Column({ name: 'fee_from', type: 'varchar', length: 8 }) feeFrom: FeeFrom;
  /** Of what was collected: what the business keeps for the delivery, and what belongs to the client. Together they are `collected`. */
  @Column({ ...money, name: 'fee_kept' }) feeKept: number;
  @Column({ ...money, name: 'for_client' }) forClient: number;
  @Column({ type: 'varchar', length: 8, default: 'driver' }) status: 'driver' | 'handing' | 'office';
  @Index() @Column({ name: 'handover_id', type: 'uuid', nullable: true }) handoverId: string | null;
  @Index() @Column({ name: 'payout_id', type: 'uuid', nullable: true }) payoutId: string | null;
  /** Null: said on the delivery link. */
  @Column({ name: 'said_by', type: 'uuid', nullable: true }) saidBy: string | null;
}

export interface Settlement { kind: 'paid' | 'let_off'; amount: number; note: string | null; by: string; at: string }

@Entity('cash_handovers')
@Index(['tenantId', 'number'], { unique: true })
export class CashHandover extends TenantBaseEntity {
  @Column({ length: 20 }) number: string;
  @Column({ name: 'branch_id', type: 'uuid' }) branchId: string;
  @Index() @Column({ name: 'driver_id', type: 'uuid', nullable: true }) driverId: string | null;
  @Column({ type: 'varchar', length: 150, nullable: true }) carrier: string | null;
  @Column({ length: 3 }) currency: string;
  @Column({ type: 'varchar', length: 10, default: 'waiting' }) status: 'waiting' | 'confirmed' | 'cancelled';
  @Column(money) expected: number;
  @Column(money) counted: number;
  @Column({ name: 'counted_by', type: 'uuid' }) countedBy: string;
  @Column({ name: 'confirmed_by', type: 'uuid', nullable: true }) confirmedBy: string | null;
  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true }) confirmedAt: Date | null;
  /** How often the second count was another one. */
  @Column({ type: 'int', default: 0 }) differed: number;
  /** Still missing. More than expected isn't kept here: `counted` says it. */
  @Column({ ...money, default: 0 }) short: number;
  @Column({ type: 'jsonb', default: () => "'[]'" }) settled: Settlement[];
  @Column({ type: 'varchar', length: 500, nullable: true }) note: string | null;
}

@Entity('cash_payouts')
@Index(['tenantId', 'number'], { unique: true })
export class CashPayout extends TenantBaseEntity {
  @Column({ length: 20 }) number: string;
  @Index() @Column({ name: 'customer_partner_id', type: 'uuid' }) customerPartnerId: string;
  @Column({ length: 3 }) currency: string;
  @Column(money) amount: number;
  @Column({ type: 'varchar', length: 10 }) method: PayMethod;
  @Column({ type: 'varchar', length: 100, nullable: true }) reference: string | null;
  @Column({ name: 'paid_on', type: 'date' }) paidOn: string;
  @Column({ type: 'varchar', length: 500, nullable: true }) note: string | null;
  /** Which deliveries it was for: they stay readable here when it is taken back. */
  @Column({ type: 'jsonb' }) collections: string[];
  @Column({ name: 'paid_by', type: 'uuid' }) paidBy: string;
  @Column({ name: 'reversed_by', type: 'uuid', nullable: true }) reversedBy: string | null;
  @Column({ name: 'reversed_at', type: 'timestamptz', nullable: true }) reversedAt: Date | null;
  @Column({ name: 'reverse_reason', type: 'varchar', length: 500, nullable: true }) reverseReason: string | null;
}
export const CASH_ENTITIES = [CashCollection, CashHandover, CashPayout];
