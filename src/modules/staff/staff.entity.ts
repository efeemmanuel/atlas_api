/**
 * Staff management, for a business's people and for the Atlas team (tenantId ATLAS, people from platform_admins).
 *   staff_settings      one per workplace: working days, public holidays, whether leave needs a relief
 *   staff_departments   with a head
 *   staff_teams         groups inside a department or across several, with a lead
 *   staff_profiles      where a person sits: department, teams, job, line manager. No row = not placed yet
 *   staff_leave_types   annual, sick… and how many days a year
 *   staff_leave         one request, from asking to coming back
 *   staff_absences      out of office: from leave, or switched on by hand
 */
import { Column, Entity, Index, Unique } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';

export interface Holiday { date: string; name: string }

@Entity('staff_settings')
@Unique(['tenantId'])
export class StaffSettings extends TenantBaseEntity {
  /** 0 = Sunday … 6 = Saturday. */
  @Column({ name: 'work_days', type: 'int', array: true, default: () => "'{1,2,3,4,5}'" }) workDays: number[];
  @Column({ type: 'jsonb', default: [] }) holidays: Holiday[];
  @Column({ name: 'relief_required', default: false }) reliefRequired: boolean;
}

@Entity('staff_departments')
export class StaffDepartment extends TenantBaseEntity {
  @Column({ length: 80 }) name: string;
  @Column({ type: 'varchar', length: 300, nullable: true }) description: string | null;
  @Column({ name: 'head_id', type: 'uuid', nullable: true }) headId: string | null;
}

@Entity('staff_teams')
export class StaffTeam extends TenantBaseEntity {
  @Column({ length: 80 }) name: string;
  @Column({ type: 'varchar', length: 300, nullable: true }) description: string | null;
  /** None: a team across departments. */
  @Column({ name: 'department_id', type: 'uuid', nullable: true }) departmentId: string | null;
  @Column({ name: 'lead_id', type: 'uuid', nullable: true }) leadId: string | null;
}

@Entity('staff_profiles')
@Index(['tenantId', 'userId'], { unique: true })
@Index(['tenantId', 'managerId'])
export class StaffProfile extends TenantBaseEntity {
  @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  @Column({ name: 'job_title', type: 'varchar', length: 100, nullable: true }) jobTitle: string | null;
  @Column({ name: 'staff_number', type: 'varchar', length: 30, nullable: true }) staffNumber: string | null;
  @Column({ name: 'started_on', type: 'date', nullable: true }) startedOn: string | null;
  @Column({ name: 'branch_id', type: 'uuid', nullable: true }) branchId: string | null;
  @Column({ name: 'department_id', type: 'uuid', nullable: true }) departmentId: string | null;
  @Column({ name: 'team_ids', type: 'uuid', array: true, default: () => "'{}'" }) teamIds: string[];
  /** Line manager. Optional: without one, whoever may approve leave decides. */
  @Column({ name: 'manager_id', type: 'uuid', nullable: true }) managerId: string | null;
  /** Days a year that differ from the leave type, by type id. */
  @Column({ type: 'jsonb', default: {} }) allowances: Record<string, number>;
}

@Entity('staff_leave_types')
export class LeaveType extends TenantBaseEntity {
  @Column({ length: 60 }) name: string;
  /** None: no limit. */
  @Column({ name: 'days_per_year', type: 'int', nullable: true }) daysPerYear: number | null;
  @Column({ default: true }) paid: boolean;
  @Column({ default: true }) active: boolean;
  @Column({ type: 'int', default: 0 }) position: number;
}

export const LEAVE_STATUSES = ['waiting', 'approved', 'declined', 'cancelled'] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];

@Entity('staff_leave')
@Index(['tenantId', 'number'], { unique: true })
@Index(['tenantId', 'userId', 'status'])
@Index(['tenantId', 'startsOn'])
export class LeaveRequest extends TenantBaseEntity {
  @Column({ length: 20 }) number: string;
  @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  @Column({ name: 'type_id', type: 'uuid' }) typeId: string;
  @Column({ name: 'starts_on', type: 'date' }) startsOn: string;
  @Column({ name: 'ends_on', type: 'date' }) endsOn: string;
  /** Working days it takes, without weekends and holidays. */
  @Column({ type: 'int' }) days: number;
  @Column({ type: 'varchar', length: 500, nullable: true }) reason: string | null;
  @Column({ name: 'relief_id', type: 'uuid', nullable: true }) reliefId: string | null;
  @Column({ name: 'pass_work', default: true }) passWork: boolean;
  @Column({ type: 'varchar', length: 12, default: 'waiting' }) status: LeaveStatus;
  @Column({ name: 'decided_by', type: 'uuid', nullable: true }) decidedBy: string | null;
  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true }) decidedAt: Date | null;
  @Column({ name: 'decision_note', type: 'varchar', length: 500, nullable: true }) decisionNote: string | null;
  /** Set when they came back before the day that was approved. */
  @Column({ name: 'first_ends_on', type: 'date', nullable: true }) firstEndsOn: string | null;
}

@Entity('staff_absences')
@Index(['tenantId', 'userId'])
@Index(['closedAt'])
export class StaffAbsence extends TenantBaseEntity {
  @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  @Column({ name: 'starts_on', type: 'date' }) startsOn: string;
  /** None: until they say they are back. */
  @Column({ name: 'ends_on', type: 'date', nullable: true }) endsOn: string | null;
  @Column({ name: 'relief_id', type: 'uuid', nullable: true }) reliefId: string | null;
  /** Give open tasks to the relief, and take unfinished ones back afterwards. */
  @Column({ name: 'pass_work', default: true }) passWork: boolean;
  @Column({ type: 'varchar', length: 300, nullable: true }) note: string | null;
  @Column({ name: 'leave_id', type: 'uuid', nullable: true }) leaveId: string | null;
  /** They are back (or it was called off) and their work was returned. */
  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true }) closedAt: Date | null;
}

export const STAFF_ENTITIES = [StaffSettings, StaffDepartment, StaffTeam, StaffProfile, LeaveType, LeaveRequest, StaffAbsence];
