/** A figure a business made itself, as a formula over the standard ones (formula.ts). */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export type FigureKind = 'number' | 'money' | 'percent';

@Entity('custom_figures')
@Index(['tenantId', 'name'], { unique: true })
export class CustomFigure {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ length: 60 }) name: string;
  @Column({ type: 'varchar', length: 300, default: '' }) about: string;
  /** e.g. `{deliveryCosts} / {delivered}` */
  @Column({ length: 300 }) formula: string;
  /** How to show it; percent shows the number as worked out, with a % after it. */
  @Column({ length: 10, default: 'number' }) kind: FigureKind;
  /** Whether a rise is good news. */
  @Column({ length: 4, default: 'up' }) good: 'up' | 'down';
  @Column({ name: 'created_by', type: 'uuid' }) createdBy: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}
