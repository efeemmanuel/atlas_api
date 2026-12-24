/** notices: something one person should know ("Bisi asked for leave"), shown behind the bell until they open it. */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';

/** The Atlas team's own rows, where a business's rows have its id. No business can have this one. */
export const ATLAS = '00000000-0000-0000-0000-000000000000';

@Entity('notices')
@Index(['tenantId', 'userId', 'readAt'])
export class Notice extends TenantBaseEntity {
  /** An employee, or a platform admin when tenantId is ATLAS. */
  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ length: 160 })
  title: string;

  @Column({ length: 300, default: '' })
  detail: string;

  /** The screen it opens. */
  @Column({ length: 200 })
  href: string;

  @Column({ name: 'read_at', type: 'timestamptz', nullable: true })
  readAt: Date | null;
}
