/**
 * vehicle_positions: the last place each shipment was seen, one row per shipment (updated in place).
 * vehicle_trail: where vehicles have been, for the replay. A point is kept when the vehicle has moved, or every few
 * minutes when it hasn't, and for TRAIL_DAYS days only.
 * Both come from the driver's phone while the delivery link is open and sharing is on. Trackers can write here later.
 */
import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';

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
}

@Entity('vehicle_trail')
@Index(['tenantId', 'seenAt'])
@Index(['shipmentId', 'seenAt'])
export class VehicleTrail {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'vehicle_id', type: 'uuid', nullable: true })
  vehicleId: string | null;

  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ type: 'numeric', precision: 9, scale: 6, transformer: quantity })
  latitude: number;

  @Column({ type: 'numeric', precision: 9, scale: 6, transformer: quantity })
  longitude: number;

  @Column({ name: 'seen_at', type: 'timestamptz' })
  seenAt: Date;
}
