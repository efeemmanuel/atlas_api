/**
 * tasks: follow-ups people give each other ("call Bisi about the short delivery").
 * A task can point at a record (an order, a shipment, a customer...) and can belong to a branch.
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';

export enum TaskStatus {
  TODO = 'todo',
  IN_PROGRESS = 'in_progress',
  DONE = 'done',
}

export enum TaskPriority {
  LOW = 'low',
  NORMAL = 'normal',
  HIGH = 'high',
  URGENT = 'urgent',
}

/** Records a task can point at. */
export const TASK_RECORD_TYPES = ['order', 'shipment', 'transfer', 'partner', 'vehicle', 'driver', 'goods_receipt', 'product'] as const;
export type TaskRecordType = (typeof TASK_RECORD_TYPES)[number];

@Entity('tasks')
@Index(['tenantId', 'number'], { unique: true })
@Index(['tenantId', 'assigneeId', 'status'])
@Index(['tenantId', 'recordType', 'recordId'])
export class Task extends TenantBaseEntity {
  @Column({ length: 20 })
  number: string;

  @Column({ length: 200 })
  title: string;

  @Column({ type: 'varchar', length: 2000, nullable: true })
  description: string | null;

  @Column({ type: 'enum', enum: TaskStatus, default: TaskStatus.TODO })
  status: TaskStatus;

  @Column({ type: 'enum', enum: TaskPriority, default: TaskPriority.NORMAL })
  priority: TaskPriority;

  @Column({ name: 'due_date', type: 'date', nullable: true })
  dueDate: string | null;

  @Column({ name: 'assignee_id', type: 'uuid', nullable: true })
  assigneeId: string | null;

  /** None: the whole business can see it (with tasks.view). */
  @Column({ name: 'branch_id', type: 'uuid', nullable: true })
  branchId: string | null;

  @Column({ name: 'record_type', type: 'varchar', length: 30, nullable: true })
  recordType: TaskRecordType | null;

  @Column({ name: 'record_id', type: 'uuid', nullable: true })
  recordId: string | null;

  /** The record's number or name when the task was made, so lists need no lookups. */
  @Column({ name: 'record_label', type: 'varchar', length: 150, nullable: true })
  recordLabel: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;

  @Column({ name: 'completed_by', type: 'uuid', nullable: true })
  completedBy: string | null;

  /** Whose task it is while they are out of office and somebody else has it. It returns to them (modules/staff/away.service.ts). */
  @Column({ name: 'passed_from_id', type: 'uuid', nullable: true })
  passedFromId: string | null;
}
