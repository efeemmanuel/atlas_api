/**
 * Passenger transport.
 *   terminals     where buses leave from and arrive
 *   bus_lines     from one terminal to another: the usual fare and how long it takes
 *   bus_trips     one bus on one line at one time (TRP-00001): scheduled -> boarding -> departed -> arrived, or cancelled before it left
 *   bus_tickets   one seat for one person (TKT-00001). Never deleted, only cancelled
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';

export const TRIP_STATUSES = ['scheduled', 'boarding', 'departed', 'arrived', 'cancelled'] as const;
export type BusTripStatus = (typeof TRIP_STATUSES)[number];
export const PAID_BY = ['cash', 'transfer', 'card'] as const;
export type PaidBy = (typeof PAID_BY)[number];

@Entity('terminals')
@Index(['tenantId', 'name'], { unique: true })
export class Terminal extends TenantBaseEntity {
  @Column({ name: 'branch_id', type: 'uuid' }) branchId: string;
  @Column({ length: 80 }) name: string;
  @Column({ length: 80 }) city: string;
  @Column({ type: 'varchar', length: 200, nullable: true }) address: string | null;
  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity }) latitude: number | null;
  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity }) longitude: number | null;
  @Column({ default: true }) active: boolean;
}

@Entity('bus_lines')
@Index(['tenantId', 'fromId', 'toId'], { unique: true })
export class BusLine extends TenantBaseEntity {
  @Column({ name: 'from_id', type: 'uuid' }) fromId: string;
  @Column({ name: 'to_id', type: 'uuid' }) toId: string;
  @Column({ type: 'numeric', precision: 14, scale: 2, transformer: quantity }) fare: number;
  /** How long it usually takes. */
  @Column({ type: 'int' }) minutes: number;
  @Column({ default: true }) active: boolean;
}

@Entity('bus_trips')
@Index(['tenantId', 'number'], { unique: true })
@Index(['tenantId', 'departsAt'])
export class BusTrip extends TenantBaseEntity {
  @Column({ length: 20 }) number: string;
  @Column({ name: 'line_id', type: 'uuid' }) lineId: string;
  /** Of the terminal it leaves from, and of the one it goes to: both offices see it. */
  @Column({ name: 'branch_id', type: 'uuid' }) branchId: string;
  @Column({ name: 'to_branch_id', type: 'uuid' }) toBranchId: string;
  @Column({ name: 'departs_at', type: 'timestamptz' }) departsAt: Date;
  /** Copied from the line, so a later change of the line leaves it alone. */
  @Column({ type: 'int' }) minutes: number;
  @Column({ type: 'numeric', precision: 14, scale: 2, transformer: quantity }) fare: number;
  @Column({ type: 'int' }) seats: number;
  @Index() @Column({ name: 'vehicle_id', type: 'uuid', nullable: true }) vehicleId: string | null;
  @Index() @Column({ name: 'driver_id', type: 'uuid', nullable: true }) driverId: string | null;
  @Column({ type: 'varchar', length: 10, default: 'scheduled' }) status: BusTripStatus;
  /** The driver's link: only its hash is kept. A new link closes the one before, and so does another driver. */
  @Index({ unique: true }) @Column({ name: 'driver_link', type: 'varchar', length: 64, nullable: true }) driverLink: string | null;
  /** Names that link where the driver agreed to share a position. */
  @Column({ name: 'driver_link_id', type: 'uuid', nullable: true }) driverLinkId: string | null;
  @Column({ name: 'departed_at', type: 'timestamptz', nullable: true }) departedAt: Date | null;
  @Column({ name: 'arrived_at', type: 'timestamptz', nullable: true }) arrivedAt: Date | null;
  @Column({ type: 'varchar', length: 500, nullable: true }) note: string | null;
  @Column({ name: 'cancel_reason', type: 'varchar', length: 300, nullable: true }) cancelReason: string | null;
  @Column({ name: 'created_by', type: 'uuid', nullable: true }) createdBy: string | null;
}

@Entity('bus_tickets')
@Index(['tenantId', 'number'], { unique: true })
@Index('one_person_per_seat', ['tripId', 'seat'], { unique: true, where: `status <> 'cancelled'` })
export class BusTicket extends TenantBaseEntity {
  @Column({ length: 20 }) number: string;
  @Column({ name: 'trip_id', type: 'uuid' }) tripId: string;
  @Column({ type: 'int' }) seat: number;
  @Column({ length: 120 }) name: string;
  @Column({ type: 'varchar', length: 20, nullable: true }) phone: string | null;
  /** Who to call if something happens on the way. */
  @Column({ name: 'kin_name', type: 'varchar', length: 120, nullable: true }) kinName: string | null;
  @Column({ name: 'kin_phone', type: 'varchar', length: 20, nullable: true }) kinPhone: string | null;
  @Column({ type: 'numeric', precision: 14, scale: 2, transformer: quantity }) fare: number;
  @Column({ name: 'paid_by', type: 'varchar', length: 10, nullable: true }) paidBy: PaidBy | null;
  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true }) paidAt: Date | null;
  /** Who took the money: it is with them until they bring it in. */
  @Column({ name: 'paid_to', type: 'uuid', nullable: true }) paidTo: string | null;
  /** missed: had a seat, but the bus left without them. */
  @Column({ type: 'varchar', length: 10, default: 'booked' }) status: 'booked' | 'boarded' | 'missed' | 'cancelled';
  @Column({ name: 'cancel_reason', type: 'varchar', length: 300, nullable: true }) cancelReason: string | null;
  /** The money went back to them. */
  @Column({ default: false }) refunded: boolean;
  @Column({ name: 'refunded_at', type: 'timestamptz', nullable: true }) refundedAt: Date | null;
  @Column({ name: 'refunded_by', type: 'uuid', nullable: true }) refundedBy: string | null;
  /** The key to their own page. */
  @Index({ unique: true }) @Column({ length: 43 }) token: string;
  @Column({ name: 'sold_by', type: 'uuid', nullable: true }) soldBy: string | null;
}

export const BUS_ENTITIES = [Terminal, BusLine, BusTrip, BusTicket];
