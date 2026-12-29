/** What the Atlas team chose for the forms of one kind of business. No row: what Atlas starts with (form-fields.ts). */
import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { FieldRules } from '../form-fields';
import type { Delivers } from './organisation-settings.entity';

@Entity('form_rules')
export class FormRules {
  @PrimaryColumn({ type: 'varchar', length: 10 }) kind: Delivers;
  @Column({ type: 'jsonb', default: {} }) fields: Partial<FieldRules>;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}
