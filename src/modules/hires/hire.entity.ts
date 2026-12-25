/**
 * Vehicles given out: to a driver who pays for the one they drive, or to a client for a day, a week, a month or longer.
 *
 *   vehicle_hires   HIR-00001, who has which vehicle, since when, and what they pay every day, week or month: running -> ended
 *   hire_charges    one payment day each: what is owed from that day on. Written when the day comes (or earlier, when somebody pays ahead)
 *   hire_payments   HPY-00001, money that came in and which payment days it covered; never deleted, only reversed
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';
import { PayMethod } from '../invoices/invoice.entity';

const money = { type: 'numeric', precision: 16, scale: 2, transformer: quantity } as const;
export const HIRE_EVERY = ['day', 'week', 'month'] as const;
export type HireEvery = (typeof HIRE_EVERY)[number];

@Entity('vehicle_hires')
@Index(['tenantId', 'number'], { unique: true })
@Index('one_running_hire', ['vehicleId'], { unique: true, where: `status = 'running'` })
export class VehicleHire extends TenantBaseEntity {
  @Column({ length: 20 }) number: string;
  @Column({ name: 'branch_id', type: 'uuid' }) branchId: string;
  @Index() @Column({ name: 'vehicle_id', type: 'uuid' }) vehicleId: string;
  /** Who pays: the driver, or the client. Always exactly one of them. */
  @Index() @Column({ name: 'driver_id', type: 'uuid', nullable: true }) driverId: string | null;
  @Index() @Column({ name: 'customer_partner_id', type: 'uuid', nullable: true }) customerPartnerId: string | null;
  @Column({ type: 'varchar', length: 10 }) every: HireEvery;
  /** For the payment days that still have to come; those already written keep theirs. */
  @Column(money) amount: number;
  @Column({ length: 3 }) currency: string;
  @Column({ name: 'starts_on', type: 'date' }) startsOn: string;
  @Column({ name: 'first_due_on', type: 'date' }) firstDueOn: string;
  /** When it should come back, and the last day somebody can owe for. Null: until somebody ends it. */
  @Column({ name: 'ends_on', type: 'date', nullable: true }) endsOn: string | null;
  /** The next payment day nobody wrote down yet, and which one it is. Null: none comes any more. */
  @Index() @Column({ name: 'next_due_on', type: 'date', nullable: true }) nextDueOn: string | null;
  @Column({ name: 'next_n', type: 'int', default: 0 }) nextN: number;
  @Column({ type: 'varchar', length: 10, default: 'running' }) status: 'running' | 'ended';
  @Column({ name: 'ended_on', type: 'date', nullable: true }) endedOn: string | null;
  @Column({ name: 'ended_by', type: 'uuid', nullable: true }) endedBy: string | null;
  @Column({ type: 'varchar', length: 1000, nullable: true }) note: string | null;
  @Column({ name: 'end_note', type: 'varchar', length: 500, nullable: true }) endNote: string | null;
  @Column({ name: 'created_by', type: 'uuid' }) createdBy: string;
}

@Entity('hire_charges')
@Index(['hireId', 'n'], { unique: true })
export class HireCharge extends TenantBaseEntity {
  @Column({ name: 'hire_id', type: 'uuid' }) hireId: string;
  /** Which payment day it is, from 0. Null: something for the last days, when it came back. */
  @Column({ type: 'int', nullable: true }) n: number | null;
  @Column({ name: 'due_on', type: 'date' }) dueOn: string;
  @Column(money) amount: number;
  @Column({ ...money, default: 0 }) paid: number;
  @Column({ type: 'varchar', length: 10, default: 'open' }) status: 'open' | 'paid' | 'let_off';
  @Column({ name: 'let_off_by', type: 'uuid', nullable: true }) letOffBy: string | null;
  @Column({ name: 'let_off_reason', type: 'varchar', length: 500, nullable: true }) letOffReason: string | null;
}

@Entity('hire_payments')
@Index(['tenantId', 'number'], { unique: true })
export class HirePayment extends TenantBaseEntity {
  @Column({ length: 20 }) number: string;
  @Index() @Column({ name: 'hire_id', type: 'uuid' }) hireId: string;
  @Column(money) amount: number;
  @Column({ type: 'varchar', length: 10 }) method: PayMethod;
  @Column({ type: 'varchar', length: 100, nullable: true }) reference: string | null;
  @Column({ name: 'paid_on', type: 'date' }) paidOn: string;
  @Column({ type: 'varchar', length: 500, nullable: true }) note: string | null;
  /** Which payment days it covered, and how much of each. */
  @Column({ type: 'jsonb' }) parts: { chargeId: string; amount: number }[];
  @Column({ name: 'recorded_by', type: 'uuid' }) recordedBy: string;
  @Column({ name: 'reversed_by', type: 'uuid', nullable: true }) reversedBy: string | null;
  @Column({ name: 'reversed_at', type: 'timestamptz', nullable: true }) reversedAt: Date | null;
  @Column({ name: 'reverse_reason', type: 'varchar', length: 500, nullable: true }) reverseReason: string | null;
}
export const HIRE_ENTITIES = [VehicleHire, HireCharge, HirePayment];
