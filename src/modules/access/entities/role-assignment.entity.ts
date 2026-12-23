/**
 * Gives one employee one role, either for the whole business or for some branches.
 *
 *   scopeType = 'tenant'    -> all branches (branchIds is empty)
 *   scopeType = 'branches'  -> only the branches in branchIds
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';

export enum ScopeType {
  TENANT = 'tenant',
  BRANCHES = 'branches',
}

@Entity('role_assignments')
@Index(['userId', 'roleId'], { unique: true }) // the same role can't be given twice
export class RoleAssignment extends TenantBaseEntity {
  @Index()
  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Index()
  @Column({ name: 'role_id', type: 'uuid' })
  roleId: string;

  @Column({ name: 'scope_type', type: 'enum', enum: ScopeType, default: ScopeType.TENANT })
  scopeType: ScopeType;

  @Column({ name: 'branch_ids', type: 'uuid', array: true, default: () => "'{}'" })
  branchIds: string[];

  @Column({ name: 'assigned_by', type: 'uuid', nullable: true })
  assignedBy: string | null;
}
