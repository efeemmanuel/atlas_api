import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';

/** A customer's number was replaced by another one. Until `trustedFrom` (or an owner confirms it) delivery codes still go to the old one. */
@Entity('phone_changes')
@Index(['tenantId', 'partnerId'])
export class PhoneChange extends TenantBaseEntity {
  @Column({ name: 'partner_id', type: 'uuid' }) partnerId: string;
  @Column({ name: 'old_phone', length: 20 }) oldPhone: string;
  @Column({ name: 'new_phone', length: 20 }) newPhone: string;
  @Column({ name: 'changed_by', type: 'uuid' }) changedBy: string;
  @Column({ name: 'trusted_from', type: 'timestamptz' }) trustedFrom: Date;
  @Column({ name: 'confirmed_by', type: 'uuid', nullable: true }) confirmedBy: string | null;
  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true }) confirmedAt: Date | null;
}
