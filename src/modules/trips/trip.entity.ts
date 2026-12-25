/**
 * What hangs on one trip, from before it leaves until it is back. A trip is a shipment, or a whole route when one vehicle takes many shipments round:
 * every row has the shipment it was written down with and, when there was one, the route (`onTrip` finds them all).
 *   trip_checks    the safety check before leaving; a failed one holds the vehicle until it is done again or somebody lets it go
 *   trip_seals     the seal on the doors: its number and photo when it was put on, and what was found when it was opened
 *   trip_readings  what the odometer said when it left and when it was back
 *   trip_money     money given for the road, what the driver spent of it (each with a receipt, checked by the office) and what came back
 *   trip_photos    kept here, not with a file service: only people who may see the trip see them
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';

export interface CheckItem { name: string; must: boolean; ok: boolean }

abstract class OnTrip extends TenantBaseEntity {
  @Index() @Column({ name: 'shipment_id', type: 'uuid' }) shipmentId: string;
  @Index() @Column({ name: 'route_id', type: 'uuid', nullable: true }) routeId: string | null;
  /** Null: the driver, on their link. */
  @Column({ name: 'by_user', type: 'uuid', nullable: true }) byUser: string | null;
}

@Entity('trip_checks')
@Index(['tenantId', 'vehicleId', 'createdAt'])
export class TripCheck extends OnTrip {
  @Column({ name: 'vehicle_id', type: 'uuid', nullable: true }) vehicleId: string | null;
  @Column({ type: 'jsonb' }) items: CheckItem[];
  /** Everything that must be right is right. */
  @Column() passed: boolean;
  @Column({ type: 'varchar', length: 500, nullable: true }) note: string | null;
  /** Let go although it failed. */
  @Column({ name: 'released_by', type: 'uuid', nullable: true }) releasedBy: string | null;
  @Column({ name: 'released_at', type: 'timestamptz', nullable: true }) releasedAt: Date | null;
  @Column({ name: 'released_note', type: 'varchar', length: 300, nullable: true }) releasedNote: string | null;
}

@Entity('trip_seals')
export class TripSeal extends OnTrip {
  @Column({ length: 40 }) number: string;
  @Column({ name: 'photo_id', type: 'uuid', nullable: true }) photoId: string | null;
  @Column({ name: 'opened_at', type: 'timestamptz', nullable: true }) openedAt: Date | null;
  @Column({ name: 'opened_shipment_id', type: 'uuid', nullable: true }) openedShipmentId: string | null;
  /** What whoever opened it read on it. Null: it was broken or gone. */
  @Column({ name: 'found_number', type: 'varchar', length: 40, nullable: true }) foundNumber: string | null;
  @Column({ name: 'whole', type: 'boolean', nullable: true }) whole: boolean | null;
}

@Entity('trip_readings')
export class TripReading extends OnTrip {
  @Column({ name: 'vehicle_id', type: 'uuid', nullable: true }) vehicleId: string | null;
  @Column({ length: 5 }) kind: 'start' | 'end';
  @Column({ type: 'int' }) km: number;
}

@Entity('trip_money')
@Index(['tenantId', 'status'])
export class TripMoney extends OnTrip {
  @Column({ length: 5 }) kind: 'given' | 'spent' | 'back';
  /** given: waiting until the driver says they have it. spent: waiting until the office looked at the receipt. */
  @Column({ length: 8 }) status: 'waiting' | 'counted' | 'refused' | 'undone';
  @Column({ type: 'numeric', precision: 14, scale: 2, transformer: quantity }) amount: number;
  @Column({ length: 3 }) currency: string;
  @Column({ name: 'spent_on', type: 'date' }) spentOn: string;
  @Column({ name: 'cost_type_id', type: 'uuid', nullable: true }) costTypeId: string | null;
  @Column({ type: 'numeric', precision: 10, scale: 2, nullable: true, transformer: quantity }) litres: number | null;
  @Column({ name: 'photo_id', type: 'uuid', nullable: true }) photoId: string | null;
  @Column({ type: 'varchar', length: 300, nullable: true }) note: string | null;
  @Column({ name: 'decided_by', type: 'uuid', nullable: true }) decidedBy: string | null;
  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true }) decidedAt: Date | null;
  @Column({ name: 'decided_note', type: 'varchar', length: 300, nullable: true }) decidedNote: string | null;
}

@Entity('trip_photos')
@Index(['tenantId', 'fingerprint'])
export class TripPhoto extends OnTrip {
  @Column({ name: 'mime_type', length: 30 }) mimeType: string;
  /** SHA-256, so one receipt can't be used twice. */
  @Column({ length: 64 }) fingerprint: string;
  @Column({ type: 'bytea', select: false }) data: Buffer;
}
export const TRIP_ENTITIES = [TripCheck, TripSeal, TripReading, TripMoney, TripPhoto];
