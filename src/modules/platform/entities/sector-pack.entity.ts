/** A sector pack: the features one kind of business needs. The platform admin makes and changes them. */
import { Column, Entity } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import type { PackKey } from '../../settings/catalog';
import type { KindChanges } from '../../settings/kinds';

export enum CatalogStatus {
  ACTIVE = 'active',
  RETIRED = 'retired', // tenants who have it keep it; it can't be chosen any more
}

@Entity('sector_packs')
export class SectorPack extends BaseEntity {
  /** One of the three packs Atlas is sold as (settings/catalog.ts). Null: one the Atlas team made. */
  @Column({ type: 'varchar', length: 20, nullable: true, unique: true })
  key: PackKey | null;

  @Column({ length: 80 })
  name: string;

  @Column({ length: 200, default: '' })
  description: string;

  /** Which picture its card shows. */
  @Column({ length: 20, default: 'parcel' })
  art: string;

  @Column({ length: 7, default: '#0f766e' })
  color: string;

  /** Module keys (settings/catalog.ts). */
  @Column({ type: 'text', array: true, default: '{}' })
  features: string[];

  /** What the Atlas team changed about its kinds of business: name, words, and what is ticked to begin with. */
  @Column({ type: 'jsonb', default: {} })
  kinds: KindChanges;

  @Column({ type: 'int', default: 0 })
  position: number;

  @Column({ type: 'enum', enum: CatalogStatus, default: CatalogStatus.ACTIVE })
  status: CatalogStatus;
}
