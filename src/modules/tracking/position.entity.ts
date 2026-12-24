/**
 * vehicle_positions: the last place each shipment was seen, one row per shipment (updated in place, no trail kept).
 * It comes from the driver's phone while the delivery link is open and sharing is on. Trackers can write here later.
 */
import { Column, Entity, Index } from 'typeorm';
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
}
