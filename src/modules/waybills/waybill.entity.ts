/**
 * The papers of a load:
 *   waybills      one per shipment: its number, what the load weighs and is worth, and the papers that must be on board
 *   checkpoints   the places it passes on its way, and when it did
 *   load_counts   what one person counted at loading or unloading. Never changed: counting again is a new row, and the newest of each person counts
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';

export interface Paper { name: string; onBoard: boolean; number: string | null }

@Entity('waybills')
@Index(['tenantId', 'number'], { unique: true })
export class Waybill extends TenantBaseEntity {
  /** WAY-00001 */
  @Column({ length: 20 }) number: string;
  @Index({ unique: true }) @Column({ name: 'shipment_id', type: 'uuid' }) shipmentId: string;
  @Column({ name: 'weight_kg', type: 'numeric', precision: 14, scale: 3, nullable: true, transformer: quantity }) weightKg: number | null;
  @Column({ name: 'declared_value', type: 'numeric', precision: 16, scale: 2, nullable: true, transformer: quantity }) declaredValue: number | null;
  @Column({ type: 'varchar', length: 500, nullable: true }) note: string | null;
  @Column({ name: 'crosses_border', default: false }) crossesBorder: boolean;
  /** Everything here must be on board before it leaves. */
  @Column({ type: 'jsonb', default: [] }) papers: Paper[];
  /** Null: Atlas made it when the load left. */
  @Column({ name: 'made_by', type: 'uuid', nullable: true }) madeBy: string | null;
}

export const POINT_KINDS = ['town', 'checkpoint', 'weighbridge', 'toll', 'border'] as const;
export type PointKind = (typeof POINT_KINDS)[number];

@Entity('checkpoints')
@Index(['tenantId', 'shipmentId'])
export class Checkpoint extends TenantBaseEntity {
  @Column({ name: 'shipment_id', type: 'uuid' }) shipmentId: string;
  @Column({ type: 'smallint' }) position: number;
  @Column({ length: 80 }) name: string;
  @Column({ length: 12, default: 'town' }) kind: PointKind;
  /** With a place on the map it is ticked by itself when the load gets there. */
  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity }) latitude: number | null;
  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: quantity }) longitude: number | null;
  @Column({ name: 'passed_at', type: 'timestamptz', nullable: true }) passedAt: Date | null;
  @Column({ name: 'passed_how', type: 'varchar', length: 8, nullable: true }) passedHow: 'driver' | 'office' | 'phone' | null;
  @Column({ name: 'passed_by', type: 'uuid', nullable: true }) passedBy: string | null;
  @Column({ type: 'varchar', length: 300, nullable: true }) note: string | null;
}

export type CountAt = 'loading' | 'unloading';
export interface CountedLine { lineId: string; quantity: number }

@Entity('load_counts')
@Index(['tenantId', 'shipmentId'])
export class LoadCount extends TenantBaseEntity {
  @Column({ name: 'shipment_id', type: 'uuid' }) shipmentId: string;
  @Column({ length: 9 }) at: CountAt;
  @Column({ type: 'jsonb' }) lines: CountedLine[];
  /** Null: the driver, on their link. */
  @Column({ name: 'by_user', type: 'uuid', nullable: true }) byUser: string | null;
  @Column({ type: 'varchar', length: 300, nullable: true }) note: string | null;
}
export const WAYBILL_ENTITIES = [Waybill, Checkpoint, LoadCount];
