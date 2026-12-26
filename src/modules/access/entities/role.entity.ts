/**
 * A role in one business, e.g. "Dispatcher", with the permissions it allows.
 *
 * The system role "Administrator" (isSystem = true) always has EVERY permission,
 * including ones added later, and can't be edited or deleted.
 */
import { Column, Entity, Index } from 'typeorm';
import type { Waiting } from '../permissions.catalog';
import { TenantBaseEntity } from '../../../common/entities/base.entity';

@Entity('roles')
@Index(['tenantId', 'name'], { unique: true })
export class Role extends TenantBaseEntity {
  @Column({ length: 80 })
  name: string;

  @Column({ type: 'varchar', length: 300, nullable: true })
  description: string | null;

  @Column({ name: 'is_system', default: false })
  isSystem: boolean;

  /** Permission keys this role allows, e.g. ["shipments.view", "shipments.manage"]. Empty for Administrator (it has all). */
  @Column({ type: 'jsonb', default: [] })
  permissions: string[];

  /** Which version of the permission list this role was saved with (see permissions.catalog.ts). */
  @Column({ name: 'permissions_version', type: 'int', default: 0 })
  permissionsVersion: number;

  /** Joined permissions it held only a part of when the list got shorter, until somebody chooses. */
  @Column({ type: 'jsonb', default: [] })
  waiting: Waiting[];
}
