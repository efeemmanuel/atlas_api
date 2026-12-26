/**
 * What riders earn for deliveries. A salary is not kept here: that stays outside Atlas.
 *
 *   rider_rates      a rider who is paid another way than the business usually does (Settings, Deliveries)
 *   rider_earnings   one per delivery a rider on record brought: how it is worked out is fixed the moment it is delivered, a later change counts for later deliveries.
 *                    A percentage follows the price until it is paid, so a price added afterwards still counts.
 *   rider_payments   RPY-00001, what was paid to a rider; never deleted, only taken back
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../../common/numbers';
import { PayMethod } from '../invoices/invoice.entity';

const money = { type: 'numeric', precision: 16, scale: 2, transformer: quantity } as const;
/** So much for each delivery, a percentage of its price, or nothing (they have a salary). */
export const PAY_HOW = ['none', 'fixed', 'percent'] as const;
export type PayHow = (typeof PAY_HOW)[number];

@Entity('rider_rates')
export class RiderRate extends TenantBaseEntity {
  @Index({ unique: true }) @Column({ name: 'driver_id', type: 'uuid' }) driverId: string;
  @Column({ type: 'varchar', length: 10 }) how: PayHow;
  @Column({ ...money, default: 0 }) value: number;
}

@Entity('rider_earnings')
export class RiderEarning extends TenantBaseEntity {
  @Index({ unique: true }) @Column({ name: 'shipment_id', type: 'uuid' }) shipmentId: string;
  @Column({ name: 'branch_id', type: 'uuid' }) branchId: string;
  @Index() @Column({ name: 'driver_id', type: 'uuid' }) driverId: string;
  @Column({ length: 3 }) currency: string;
  @Column({ type: 'varchar', length: 10 }) how: PayHow;
  @Column(money) value: number;
  /** Written down when it is paid; until then it is worked out (EARNED). */
  @Column({ ...money, nullable: true }) amount: number | null;
  @Index() @Column({ name: 'payment_id', type: 'uuid', nullable: true }) paymentId: string | null;
}

@Entity('rider_payments')
@Index(['tenantId', 'number'], { unique: true })
export class RiderPayment extends TenantBaseEntity {
  @Column({ length: 20 }) number: string;
  @Index() @Column({ name: 'driver_id', type: 'uuid' }) driverId: string;
  @Column({ length: 3 }) currency: string;
  @Column(money) amount: number;
  @Column({ type: 'varchar', length: 10 }) method: PayMethod;
  @Column({ type: 'varchar', length: 100, nullable: true }) reference: string | null;
  @Column({ name: 'paid_on', type: 'date' }) paidOn: string;
  @Column({ type: 'varchar', length: 500, nullable: true }) note: string | null;
  /** What it was for, with the amounts of that day: readable here when it is taken back. */
  @Column({ type: 'jsonb' }) deliveries: { shipmentId: string; amount: number }[];
  @Column({ name: 'paid_by', type: 'uuid' }) paidBy: string;
  @Column({ name: 'reversed_by', type: 'uuid', nullable: true }) reversedBy: string | null;
  @Column({ name: 'reversed_at', type: 'timestamptz', nullable: true }) reversedAt: Date | null;
  @Column({ name: 'reverse_reason', type: 'varchar', length: 500, nullable: true }) reverseReason: string | null;
}
export const RIDER_PAY_ENTITIES = [RiderRate, RiderEarning, RiderPayment];
