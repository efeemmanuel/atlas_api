/**
 * screen_layouts: where the panels of a screen sit (the command center).
 * One row per person and screen. The row whose owner is the business itself is the layout everyone starts from.
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';

/** Place and size on a grid the screen decides, so it fits a laptop and a TV alike. */
export interface PanelPlace {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

@Entity('screen_layouts')
@Index(['tenantId', 'ownerId', 'screen'], { unique: true })
export class ScreenLayout extends TenantBaseEntity {
  /** A user's id, or the tenant's own id for the starting layout. */
  @Column({ name: 'owner_id', type: 'uuid' })
  ownerId: string;

  @Column({ length: 40 })
  screen: string;

  /** Panels that show, the last one on top. A panel left out is hidden. */
  @Column({ type: 'jsonb' })
  panels: PanelPlace[];
}
