/**
 * map_zones     places a business marked on the map: somewhere to know about, or a danger area
 * road_events   what happened to a load on the road, one row each, with when it began and ended:
 *                 visit      it was at a zone, an office of the business or the customer
 *                 stopped    it stood still for long, away from those places
 *                 off_route  it left the planned road
 *                 late_ahead it will arrive after the day it was promised for
 *                 never_came   the rider said nobody was there, the receiver says the rider never came
 *                 no_code      the rider closed it with a photo instead of the code; it stays until somebody looked at it
 *                 not_ready    the customer was asked and can't receive it that day, or there (modules/delivery-updates)
 *                 sos and the REPORTS   what the driver told the office
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../../common/numbers';

export const TELLS = ['none', 'enter', 'leave', 'both'] as const;
export type Tell = (typeof TELLS)[number];
export const REPORTS = ['breakdown', 'accident', 'checkpoint', 'bad_road', 'police', 'other'] as const;
export type Report = (typeof REPORTS)[number];
export type RoadKind = 'visit' | 'stopped' | 'off_route' | 'late_ahead' | 'sos' | 'not_ready' | 'never_came' | 'no_code' | Report;
/** What a driver can say when Atlas asks why. */
export const REASONS = ['rest', 'fuel', 'traffic', 'checkpoint', 'road_closed', 'customer', 'other'] as const;
export type Reason = (typeof REASONS)[number];
/** Stands in for "no place", so two open rows for the same thing can't exist. */
export const NOWHERE = '00000000-0000-0000-0000-000000000000';

@Entity('map_zones')
export class MapZone extends TenantBaseEntity {
  /** Null = for every branch. */
  @Column({ name: 'branch_id', type: 'uuid', nullable: true }) branchId: string | null;
  @Column({ length: 100 }) name: string;
  @Column({ default: false }) danger: boolean;
  @Column({ type: 'numeric', precision: 9, scale: 6, transformer: quantity }) latitude: number;
  @Column({ type: 'numeric', precision: 9, scale: 6, transformer: quantity }) longitude: number;
  @Column({ name: 'radius_m', type: 'int' }) radiusM: number;
  /** When the office hears about it. */
  @Column({ length: 5, default: 'enter' }) tell: Tell;
  @Column({ name: 'created_by', type: 'uuid', nullable: true }) createdBy: string | null;
}

@Entity('road_events')
@Index(['shipmentId', 'kind', 'placeId'], { unique: true, where: 'ended_at IS NULL' })
@Index(['tenantId', 'startedAt'])
export class RoadEvent extends TenantBaseEntity {
  @Column({ name: 'shipment_id', type: 'uuid' }) shipmentId: string;
  @Column({ name: 'vehicle_id', type: 'uuid', nullable: true }) vehicleId: string | null;
  @Column({ name: 'driver_id', type: 'uuid', nullable: true }) driverId: string | null;
  @Column({ length: 12 }) kind: RoadKind;
  /** A visit: which place, and what it was called then. */
  @Column({ name: 'place_id', type: 'uuid', default: NOWHERE }) placeId: string;
  @Column({ name: 'place_kind', type: 'varchar', length: 10, nullable: true }) placeKind: 'zone' | 'office' | 'customer' | null;
  @Column({ type: 'varchar', length: 200, nullable: true }) place: string | null;
  @Column({ default: false }) danger: boolean;
  /** Whether the office hears when it gets there and when it leaves, as the zone said at that time. */
  @Column({ length: 5, default: 'none' }) tell: Tell;
  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity }) latitude: number | null;
  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity }) longitude: number | null;
  @Column({ name: 'started_at', type: 'timestamptz' }) startedAt: Date;
  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true }) endedAt: Date | null;
  /** What the driver wrote, or what Atlas worked out. */
  @Column({ type: 'varchar', length: 300, nullable: true }) note: string | null;
  /** When the question was shown on the driver's phone, and the answer. */
  @Column({ name: 'asked_at', type: 'timestamptz', nullable: true }) askedAt: Date | null;
  @Column({ type: 'varchar', length: 12, nullable: true }) answer: Reason | null;
  @Column({ name: 'answer_note', type: 'varchar', length: 300, nullable: true }) answerNote: string | null;
  @Column({ name: 'answered_at', type: 'timestamptz', nullable: true }) answeredAt: Date | null;
  @Column({ name: 'told_at', type: 'timestamptz', nullable: true }) toldAt: Date | null;
  @Column({ name: 'left_told_at', type: 'timestamptz', nullable: true }) leftToldAt: Date | null;
  @Column({ name: 'handled_by', type: 'uuid', nullable: true }) handledBy: string | null;
  @Column({ name: 'handled_at', type: 'timestamptz', nullable: true }) handledAt: Date | null;
  @Column({ name: 'handled_note', type: 'varchar', length: 300, nullable: true }) handledNote: string | null;
}
export const ROAD_ENTITIES = [MapZone, RoadEvent];
