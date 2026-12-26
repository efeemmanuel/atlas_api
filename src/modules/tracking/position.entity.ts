/**
 * vehicle_positions: the last place each shipment was seen, one row per shipment (updated in place).
 * vehicle_trail: where vehicles have been, for the replay. A point is kept when the vehicle has moved, or every few
 * minutes when it hasn't, and for TRAIL_DAYS days only.
 * Both come from the driver's phone while the delivery link is open and sharing is on. Trackers can write here later.
 */
import { Column, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../../common/numbers';
import type { Step } from './recent';

@Entity('vehicle_positions')
@Index(['tenantId', 'vehicleId'])
export class VehiclePosition extends TenantBaseEntity {
  @Index({ unique: true })
  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  /** Null when a transport company carries the goods. */
  @Column({ name: 'vehicle_id', type: 'uuid', nullable: true })
  vehicleId: string | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, transformer: quantity })
  latitude: number;

  @Column({ type: 'numeric', precision: 9, scale: 6, transformer: quantity })
  longitude: number;

  /** How close the phone thinks it is, in metres. */
  @Column({ name: 'accuracy_m', type: 'int', nullable: true })
  accuracyM: number | null;

  /** Which way it is facing, 0 to 359 from north. Kept from before while it stands still. */
  @Column({ type: 'smallint', nullable: true })
  heading: number | null;

  /** Whose phone it was: the driver's, or, while that is silent, of whoever goes along. */
  @Column({ length: 10, default: 'driver' })
  source: 'driver' | 'follower';

  /** The server's time, so a phone with a wrong clock doesn't matter. */
  @Column({ name: 'seen_at', type: 'timestamptz' })
  seenAt: Date;

  /** Where it last came to rest, and since when. A new place further than a few metres off starts again. */
  @Column({ name: 'rest_latitude', type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity })
  restLatitude: number | null;

  @Column({ name: 'rest_longitude', type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity })
  restLongitude: number | null;

  @Column({ name: 'rest_since', type: 'timestamptz', nullable: true })
  restSince: Date | null;

  /** Where the phone said it was, before it was moved onto the road (see snap.ts). Kept as evidence. */
  @Column({ name: 'raw_latitude', type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity })
  rawLatitude: number | null;

  @Column({ name: 'raw_longitude', type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity })
  rawLongitude: number | null;

  /** The last stretch it drove, corner by corner, so a map can follow the road (see recent.ts). */
  @Column({ type: 'jsonb', nullable: true })
  recent: Step[] | null;

  /** true = latitude/longitude were moved onto the planned road. */
  @Column({ default: false })
  snapped: boolean;
}

/**
 * shipment_arrivals: when each shipment on the road should get there, worked out every few minutes (see arrivals.service.ts).
 * traffic = from the traffic service, with the road it takes; guess = from the distance only.
 */
@Entity('shipment_arrivals')
export class ShipmentArrival {
  @PrimaryColumn({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'arrives_at', type: 'timestamptz' })
  arrivesAt: Date;

  @Column({ name: 'km_left', type: 'real' })
  kmLeft: number;

  /** Minutes of the trip that are only there because of traffic right now. */
  @Column({ name: 'traffic_minutes', type: 'int', default: 0 })
  trafficMinutes: number;

  @Column({ length: 10 })
  source: 'traffic' | 'guess';

  /** How many deliveries the rider brings before this one, in the best order from where they are (or the order of their route). */
  @Column({ name: 'stops_before', type: 'int', default: 0 })
  stopsBefore: number;

  /** False: the phone of the rider is silent, so it is counted from the last place they were surely at. */
  @Column({ default: true })
  heard: boolean;

  /** The road it takes: [latitude, longitude] points. */
  @Column({ type: 'jsonb', nullable: true })
  route: [number, number][] | null;

  /** The road as it was when it set out, or as the office accepted it later: leaving this one is "off the planned road". */
  @Column({ name: 'planned_route', type: 'jsonb', nullable: true })
  plannedRoute: [number, number][] | null;

  @Column({ name: 'off_since', type: 'timestamptz', nullable: true })
  offSince: Date | null;

  @Index()
  @Column({ name: 'checked_at', type: 'timestamptz' })
  checkedAt: Date;

  /** What the first answer of this trip said, and the worst traffic since: read once more when it has ended. */
  @Column({ name: 'first_arrives_at', type: 'timestamptz', nullable: true })
  firstArrivesAt: Date | null;

  @Column({ name: 'first_checked_at', type: 'timestamptz', nullable: true })
  firstCheckedAt: Date | null;

  @Column({ name: 'most_traffic_minutes', type: 'int', nullable: true })
  mostTrafficMinutes: number | null;
}

/** shipment_watch: where whoever goes along with a load was last seen, and what the office was told already (see followers.service.ts). */
@Entity('shipment_watch')
export class ShipmentWatch {
  @PrimaryColumn({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  /** Whose place this is: another follower starts afresh. */
  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity })
  latitude: number | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity })
  longitude: number | null;

  @Column({ name: 'seen_at', type: 'timestamptz', nullable: true })
  seenAt: Date | null;

  @Column({ name: 'silent_told_at', type: 'timestamptz', nullable: true })
  silentToldAt: Date | null;

  /** Since when the truck and the follower are far from each other. Null: together, or not known. */
  @Column({ name: 'apart_since', type: 'timestamptz', nullable: true })
  apartSince: Date | null;

  @Column({ name: 'apart_told_at', type: 'timestamptz', nullable: true })
  apartToldAt: Date | null;
}

@Entity('vehicle_trail')
@Index(['tenantId', 'seenAt'])
@Index(['shipmentId', 'seenAt'])
@Index(['driverId', 'seenAt'])
export class VehicleTrail {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'vehicle_id', type: 'uuid', nullable: true })
  vehicleId: string | null;

  /** Whose phone said so, for the replay: a delivery can go to somebody else later. Null when it wasn't the rider's. */
  @Column({ name: 'driver_id', type: 'uuid', nullable: true })
  driverId: string | null;

  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ type: 'numeric', precision: 9, scale: 6, transformer: quantity })
  latitude: number;

  @Column({ type: 'numeric', precision: 9, scale: 6, transformer: quantity })
  longitude: number;

  @Column({ name: 'seen_at', type: 'timestamptz' })
  seenAt: Date;
}
