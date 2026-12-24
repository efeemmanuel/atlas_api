/**
 * routes: one vehicle, one driver, one day, and the shipments it takes round. How far along it is comes from those shipments
 * (their route_id), so it can never say something else than they do.
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';
import { Point } from '../tracking/traffic.service';

export interface RouteStop {
  shipmentId: string;
  kind: 'pickup' | 'drop';
  /** Null: not on the map. Such stops come last and aren't counted in the times. */
  lat: number | null;
  lng: number | null;
  /** From the place before. */
  km: number | null;
  minutes: number | null;
  arrivesAt: string | null;
}

@Entity('routes')
@Index(['tenantId', 'number'], { unique: true })
@Index(['tenantId', 'day'])
export class Route extends TenantBaseEntity {
  @Column({ length: 20 }) number: string;
  @Index() @Column({ name: 'branch_id', type: 'uuid' }) branchId: string;
  @Column({ type: 'date' }) day: string;
  @Column({ name: 'leaves_at', type: 'timestamptz' }) leavesAt: Date;
  @Column({ name: 'start_location_id', type: 'uuid' }) startLocationId: string;
  @Column({ name: 'comes_back', default: true }) comesBack: boolean;
  /** How long each stop takes. */
  @Column({ name: 'stop_minutes', type: 'int', default: 15 }) stopMinutes: number;
  @Index() @Column({ name: 'driver_id', type: 'uuid' }) driverId: string;
  @Index() @Column({ name: 'vehicle_id', type: 'uuid' }) vehicleId: string;
  /** In the order they are visited. */
  @Column({ type: 'jsonb' }) stops: RouteStop[];
  /** Somebody chose the order, instead of Atlas. */
  @Column({ name: 'own_order', default: false }) ownOrder: boolean;
  /** The whole way, back to the start when it comes back. Driving only, without the stops. */
  @Column({ type: 'numeric', precision: 10, scale: 1, transformer: quantity }) km: number;
  @Column({ type: 'int' }) minutes: number;
  @Column({ name: 'traffic_minutes', type: 'int', default: 0 }) trafficMinutes: number;
  @Column({ name: 'back_at', type: 'timestamptz', nullable: true }) backAt: Date | null;
  /** 'traffic': real roads and traffic from TomTom. 'learned': from how fast this business's own vehicles drove there. 'guess': from the distance. */
  @Column({ length: 10 }) source: 'traffic' | 'learned' | 'guess';
  @Column({ type: 'jsonb', nullable: true }) path: Point[] | null;
  @Column({ type: 'varchar', length: 500, nullable: true }) note: string | null;
  /** Atlas put these deliveries together and somebody (createdBy) accepted it as it was. */
  @Column({ default: false }) suggested: boolean;
  @Column({ name: 'created_by', type: 'uuid' }) createdBy: string;
  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true }) cancelledAt: Date | null;
}
