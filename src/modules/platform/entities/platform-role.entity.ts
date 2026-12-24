/** A role for the people who run Atlas, e.g. "Finance". Super admin (isSystem) holds every permission and can't be changed. */
import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

@Entity('platform_roles')
export class PlatformRole extends BaseEntity {
  @Index({ unique: true })
  @Column({ length: 80 })
  name: string;

  @Column({ type: 'varchar', length: 300, nullable: true })
  description: string | null;

  @Column({ name: 'is_system', default: false })
  isSystem: boolean;

  /** Keys from platform-permissions.ts. Empty for Super admin. */
  @Column({ type: 'jsonb', default: [] })
  permissions: string[];

  /** Which version of the list it was saved with (0 = before versions). Older ones are brought up to date when the API starts. */
  @Column({ name: 'permissions_version', type: 'int', default: 0 })
  permissionsVersion: number;
}
