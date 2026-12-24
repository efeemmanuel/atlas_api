/**
 * On screen a run is a plan: a target, a start and an end, and the steps of a process.
 * processes          a way of working with a name (PRC-00001); points at the version in use
 * process_versions   its steps, one row per change. A change waits until somebody else approves it; old versions are kept
 * process_runs       one real job that follows a version (RUN-00001). It keeps that version, whatever changes later
 * process_run_steps  the steps of that job, with planned and real times
 * process_run_links  the orders, shipments... the job is about; they move its steps by themselves
 * process_run_events its history: every move, note and problem. Never edited
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import type { GoodsKind } from './goods.entity';

/** What can finish a step by itself, and the module it needs. */
export const MOMENTS = [
  { key: 'order_confirmed', name: 'The order is confirmed', module: 'orders' },
  { key: 'goods_received', name: 'The goods receipt is added to stock', module: 'inventory' },
  { key: 'goods_made', name: 'Production is recorded', module: 'production' },
  { key: 'transfer_sent', name: 'The transfer leaves', module: 'transfers' },
  { key: 'transfer_received', name: 'The transfer is received', module: 'transfers' },
  { key: 'driver_assigned', name: 'Every shipment has a driver and vehicle', module: 'shipments' },
  { key: 'goods_left', name: 'Every shipment has left', module: 'shipments' },
  { key: 'goods_delivered', name: 'Everything is delivered', module: 'shipments' },
] as const;
export type Moment = (typeof MOMENTS)[number]['key'];
export const MOMENT_KEYS = MOMENTS.map((m) => m.key);

/** A handover stands for the production two people are still counting. */
export const LINK_TYPES = ['order', 'shipment', 'transfer', 'goods_receipt', 'production', 'handover'] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export interface StepDef {
  name: string;
  help: string | null;
  /** How long it should take. */
  minutes: number | null;
  /** What finishes it by itself. Null: somebody says it is done. */
  doneWhen: Moment | null;
  /** A second person has to agree that it is done. */
  needsCheck: boolean;
  /** The customer sees it on the shared page. */
  shared: boolean;
  /** Goods are counted here by one person and approved by another. Left out: nothing is counted. */
  goods?: GoodsKind | null;
}

export type VersionStatus = 'waiting' | 'approved' | 'refused' | 'withdrawn' | 'replaced';
/** On screen: draft, open, closed. Planned: it starts by itself on its day; one with goods waits until somebody else opens it, and stays open until it is closed. */
export type RunStatus = 'planned' | 'running' | 'done' | 'cancelled';
export type StepStatus = 'waiting' | 'active' | 'checking' | 'done' | 'skipped';

@Entity('processes')
@Index(['tenantId', 'templateKey'], { unique: true })
@Index(['tenantId', 'number'], { unique: true })
export class Process extends TenantBaseEntity {
  @Column({ length: 20 })
  number: string;

  /** From the version in use (or the first one, while it waits). */
  @Column({ length: 120 })
  name: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  description: string | null;

  /** The ready-made process it is, used as Atlas wrote it. */
  @Column({ name: 'template_key', type: 'varchar', length: 40, nullable: true })
  templateKey: string | null;

  @Column({ name: 'is_active', default: true })
  isActive: boolean;

  /** Null until the first version is approved: nothing can be started from it yet. */
  @Column({ name: 'current_version_id', type: 'uuid', nullable: true })
  currentVersionId: string | null;
}

@Entity('process_versions')
@Index(['processId', 'version'], { unique: true })
@Index(['processId'], { unique: true, where: `status = 'waiting'` }) // one change at a time
export class ProcessVersion extends TenantBaseEntity {
  @Column({ name: 'process_id', type: 'uuid' })
  processId: string;

  @Column({ type: 'int' })
  version: number;

  @Column({ length: 120 })
  name: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  description: string | null;

  @Column({ type: 'jsonb' })
  steps: StepDef[];

  @Column({ type: 'varchar', length: 20, default: 'waiting' })
  status: VersionStatus;

  /** What changed and why. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt: Date | null;

  @Column({ name: 'decision_note', type: 'varchar', length: 500, nullable: true })
  decisionNote: string | null;
}

export interface PlannedGoods {
  productId: string | null;
  name: string;
  unit: string;
  planned: number;
}

@Entity('process_runs')
@Index(['tenantId', 'number'], { unique: true })
@Index(['tenantId', 'status'])
export class ProcessRun extends TenantBaseEntity {
  @Column({ length: 20 })
  number: string;

  @Column({ name: 'process_id', type: 'uuid' })
  processId: string;

  @Column({ name: 'version_id', type: 'uuid' })
  versionId: string;

  @Index()
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @Column({ length: 150 })
  title: string;

  @Column({ type: 'varchar', length: 20, default: 'running' })
  status: RunStatus;

  @Column({ name: 'starts_on', type: 'date', nullable: true })
  startsOn: string | null;

  @Column({ name: 'begun_at', type: 'timestamptz', nullable: true })
  begunAt: Date | null;

  @Column({ name: 'due_on', type: 'date', nullable: true })
  dueOn: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  goods: PlannedGoods[];

  /** Where the goods will be stored. */
  @Column({ name: 'location_id', type: 'uuid', nullable: true })
  locationId: string | null;

  @Column({ name: 'planned_vehicles', type: 'int', nullable: true })
  plannedVehicles: number | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note: string | null;

  /** Its goods are counted from step to step (goods.entity.ts). */
  @Column({ name: 'has_goods', default: false })
  hasGoods: boolean;

  /** Bought from a supplier, made by the business itself, or already in the warehouse. */
  @Column({ name: 'comes_from', type: 'varchar', length: 10, default: 'bought' })
  comesFrom: 'bought' | 'made' | 'stock';

  @Column({ name: 'supplier_partner_id', type: 'uuid', nullable: true })
  supplierPartnerId: string | null;

  @Column({ name: 'closed_by', type: 'uuid', nullable: true })
  closedBy: string | null;

  /** Who made it; for a draft with goods, whoever wrote down the numbers last. */
  @Column({ name: 'started_by', type: 'uuid', nullable: true })
  startedBy: string | null;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt: Date | null;

  /** The key of the customer's page while it is shared. */
  @Index({ unique: true })
  @Column({ name: 'share_token', type: 'varchar', length: 40, nullable: true })
  shareToken: string | null;
}

@Entity('process_run_steps')
@Index(['runId', 'position'], { unique: true })
export class ProcessRunStep extends TenantBaseEntity {
  @Column({ name: 'run_id', type: 'uuid' })
  runId: string;

  @Column({ type: 'int' })
  position: number;

  @Column({ length: 100 })
  name: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  help: string | null;

  @Column({ type: 'int', nullable: true })
  minutes: number | null;

  @Column({ name: 'done_when', type: 'varchar', length: 30, nullable: true })
  doneWhen: Moment | null;

  @Column({ name: 'needs_check', default: false })
  needsCheck: boolean;

  @Column({ type: 'varchar', length: 10, nullable: true })
  goods: GoodsKind | null;

  @Column({ default: false })
  shared: boolean;

  @Column({ type: 'varchar', length: 20, default: 'waiting' })
  status: StepStatus;

  /** When it should be finished, worked out when the run starts. */
  @Column({ name: 'planned_at', type: 'timestamptz', nullable: true })
  plannedAt: Date | null;

  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt: Date | null;

  @Column({ name: 'done_at', type: 'timestamptz', nullable: true })
  doneAt: Date | null;

  /** Null when Atlas moved it by itself. */
  @Column({ name: 'done_by', type: 'uuid', nullable: true })
  doneBy: string | null;

  @Column({ default: false })
  automatic: boolean;

  /** What is wrong, while it is not sorted out. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  problem: string | null;

  @Column({ name: 'problem_at', type: 'timestamptz', nullable: true })
  problemAt: Date | null;
}

@Entity('process_run_links')
@Index(['runId', 'recordType', 'recordId'], { unique: true })
@Index(['tenantId', 'recordType', 'recordId'])
export class ProcessRunLink extends TenantBaseEntity {
  @Column({ name: 'run_id', type: 'uuid' })
  runId: string;

  @Column({ name: 'record_type', type: 'varchar', length: 30 })
  recordType: LinkType;

  @Column({ name: 'record_id', type: 'uuid' })
  recordId: string;

  @Column({ length: 30 })
  label: string;
}

export type RunEventKind = 'planned' | 'changed' | 'started' | 'done' | 'checked' | 'sent_back' | 'skipped' | 'reopened' | 'note' | 'problem' | 'solved' | 'linked' | 'unlinked' | 'finished' | 'closed' | 'counted' | 'recount' | 'approved' | 'asked' | 'dropped' | 'joined' | 'paid' | 'unpaid' | 'cancelled' | 'shared' | 'unshared';

@Entity('process_run_events')
@Index(['runId', 'at'])
export class ProcessRunEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'run_id', type: 'uuid' })
  runId: string;

  @Column({ type: 'varchar', length: 20 })
  kind: RunEventKind;

  /** The step's name, or the linked record's number. */
  @Column({ type: 'varchar', length: 100, nullable: true })
  about: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  /** Null: Atlas did it by itself. */
  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  at: Date;
}
