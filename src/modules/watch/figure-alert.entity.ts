/** Alerts people set themselves: "tell me when this figure goes above, below, up or down". */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export const WINDOWS = ['today', 'week', 'month', '7d', '30d'] as const;
export type Window = (typeof WINDOWS)[number];
export const TESTS = ['above', 'below', 'rise', 'fall'] as const;
export type Test = (typeof TESTS)[number];

@Entity('figure_alerts')
@Index(['tenantId', 'userId'])
export class FigureAlert {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  /** Who set it, and who is told. It sees only what they may see. */
  @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  @Column({ length: 80 }) name: string;
  /** A standard figure (e.g. "late"), or "c:<id>" for one of the business's own. */
  @Column({ length: 60 }) figure: string;
  @Column({ length: 10 }) window: Window;
  @Column({ length: 10 }) test: Test;
  /** The number for above/below; the percentage for rise/fall. */
  @Column({ type: 'float8' }) value: number;
  @Column({ name: 'branch_id', type: 'uuid', nullable: true }) branchId: string | null;
  @Column({ default: true }) email: boolean;
  @Column({ default: false }) sms: boolean;
  @Column({ default: true }) active: boolean;
  /** The period it last fired in, so it says so once a period. */
  @Column({ name: 'fired_for', type: 'varchar', length: 20, nullable: true }) firedFor: string | null;
  @Column({ name: 'last_value', type: 'float8', nullable: true }) lastValue: number | null;
  @Column({ name: 'checked_at', type: 'timestamptz', nullable: true }) checkedAt: Date | null;
  @Column({ name: 'fired_at', type: 'timestamptz', nullable: true }) firedAt: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}

/** Each time one fired: what it saw. */
@Entity('figure_alert_hits')
@Index(['alertId', 'firedAt'])
export class FigureAlertHit {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ name: 'alert_id', type: 'uuid' }) alertId: string;
  @Column({ name: 'period', length: 20 }) period: string;
  @Column({ type: 'float8' }) value: number;
  @Column({ type: 'float8', nullable: true }) before: number | null;
  @Column({ length: 300 }) message: string;
  @CreateDateColumn({ name: 'fired_at', type: 'timestamptz' }) firedAt: Date;
}
