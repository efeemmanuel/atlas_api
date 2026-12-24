/**
 * The permanent store every report, forecast and plan reads from. It only holds figures worked out from the real records, which stay where they
 * are: anything here can be worked out again, except what comes from vehicle_trail (kept 30 days), so trips and road speeds are never thrown away.
 *
 *   day_totals    what happened each day, added up by branch, warehouse, product, customer, driver, vehicle and reason
 *   trip_facts    one row for each finished trip
 *   road_speeds   how fast vehicles moved through each square of about 1 km, by month, weekday and hour
 *   fact_progress how far each of them has been worked out
 */
import { Column, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';
import { quantity } from '../inventory/entities/stock.entity';

@Entity('day_totals')
@Index(['tenantId', 'kind', 'day'])
@Index(['source', 'tenantId', 'day'])
export class DayTotal {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  /** Which part of facts.sources.ts it came from. */
  @Column({ length: 30 })
  source: string;

  /** The business's own day. */
  @Column({ type: 'date' })
  day: string;

  /** What is counted: 'orders', 'sales', 'stock.production', 'cost'… */
  @Column({ length: 40 })
  kind: string;

  @Column({ name: 'branch_id', type: 'uuid', nullable: true })
  branchId: string | null;

  @Column({ name: 'location_id', type: 'uuid', nullable: true })
  locationId: string | null;

  @Column({ name: 'product_id', type: 'uuid', nullable: true })
  productId: string | null;

  @Column({ name: 'partner_id', type: 'uuid', nullable: true })
  partnerId: string | null;

  @Column({ name: 'driver_id', type: 'uuid', nullable: true })
  driverId: string | null;

  @Column({ name: 'vehicle_id', type: 'uuid', nullable: true })
  vehicleId: string | null;

  /** The kind of cost, the reason of an adjustment, the stage of a handover… */
  @Column({ type: 'varchar', length: 120, nullable: true })
  reason: string | null;

  @Column({ type: 'int' })
  count: number;

  @Column({ type: 'numeric', precision: 18, scale: 3, default: 0, transformer: quantity })
  quantity: number;

  /** Money, in the business's currency. */
  @Column({ type: 'numeric', precision: 18, scale: 2, default: 0, transformer: quantity })
  amount: number;
}

@Entity('trip_facts')
@Index(['tenantId', 'day'])
export class TripFact {
  @PrimaryColumn({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @Column({ name: 'source_type', length: 10 })
  sourceType: string;

  @Column({ length: 10 })
  outcome: 'delivered' | 'failed';

  /** Day, weekday (1 = Monday) and hour it left, on the business's own clock. */
  @Column({ type: 'date' })
  day: string;

  @Column({ type: 'smallint' })
  weekday: number;

  @Column({ type: 'smallint' })
  hour: number;

  @Column({ name: 'left_at', type: 'timestamptz' })
  leftAt: Date;

  @Column({ name: 'ended_at', type: 'timestamptz' })
  endedAt: Date;

  @Column({ type: 'int' })
  minutes: number;

  /** What the first answer about its arrival said, to learn how far off such answers are. */
  @Column({ name: 'expected_minutes', type: 'int', nullable: true })
  expectedMinutes: number | null;

  @Column({ name: 'on_time', type: 'boolean', nullable: true })
  onTime: boolean | null;

  @Column({ name: 'origin_location_id', type: 'uuid', nullable: true })
  originLocationId: string | null;

  @Column({ name: 'destination_location_id', type: 'uuid', nullable: true })
  destinationLocationId: string | null;

  /** The town or area it went to, as written in the address. */
  @Column({ type: 'varchar', length: 120, nullable: true })
  area: string | null;

  @Column({ name: 'from_lat', type: 'real', nullable: true })
  fromLat: number | null;

  @Column({ name: 'from_lng', type: 'real', nullable: true })
  fromLng: number | null;

  @Column({ name: 'to_lat', type: 'real', nullable: true })
  toLat: number | null;

  @Column({ name: 'to_lng', type: 'real', nullable: true })
  toLng: number | null;

  @Column({ name: 'partner_id', type: 'uuid', nullable: true })
  partnerId: string | null;

  @Column({ name: 'driver_id', type: 'uuid', nullable: true })
  driverId: string | null;

  @Column({ name: 'vehicle_id', type: 'uuid', nullable: true })
  vehicleId: string | null;

  @Column({ name: 'vehicle_type', type: 'varchar', length: 30, nullable: true })
  vehicleType: string | null;

  /** Driven, by the positions the vehicle sent. Null when it sent too few. */
  @Column({ type: 'real', nullable: true })
  km: number | null;

  /** Minutes it stood still, by the same positions. */
  @Column({ name: 'still_minutes', type: 'int', nullable: true })
  stillMinutes: number | null;

  /** The most delay by traffic seen while it was on the road. */
  @Column({ name: 'traffic_minutes', type: 'int', nullable: true })
  trafficMinutes: number | null;

  @Column({ type: 'numeric', precision: 18, scale: 3, transformer: quantity })
  units: number;

  /** Null when a product on it has no weight. */
  @Column({ name: 'weight_kg', type: 'real', nullable: true })
  weightKg: number | null;

  /** The way it went, at most 120 points [latitude, longitude]. */
  @Column({ type: 'jsonb', nullable: true })
  path: [number, number][] | null;

  @Column({ name: 'worked_out_at', type: 'timestamptz' })
  workedOutAt: Date;
}

/** Only this business's own vehicles: never mixed with another's. */
@Entity('road_speeds')
export class RoadSpeed {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  /** The south-west corner of the square, in hundredths of a degree. */
  @PrimaryColumn({ type: 'int' })
  lat: number;

  @PrimaryColumn({ type: 'int' })
  lng: number;

  /** The first day of the month. */
  @PrimaryColumn({ type: 'date' })
  month: string;

  /** 1 = Monday. */
  @PrimaryColumn({ type: 'smallint' })
  weekday: number;

  @PrimaryColumn({ type: 'smallint' })
  hour: number;

  @Column({ type: 'int' })
  passes: number;

  /** km / minutes * 60 is the average speed. Only moving counts, not parking. */
  @Column({ type: 'double precision' })
  km: number;

  @Column({ type: 'double precision' })
  minutes: number;
}

@Entity('fact_progress')
export class FactProgress {
  @PrimaryColumn({ length: 30 })
  source: string;

  /** Everything that changed before this is in. */
  @Column({ type: 'timestamptz' })
  until: Date;
}
