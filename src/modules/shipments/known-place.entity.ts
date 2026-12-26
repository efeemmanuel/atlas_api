/** A place this business found once: the words people use for it, and where it really is. One row per wording. */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../../common/numbers';

@Entity('known_places')
@Index(['tenantId', 'key'], { unique: true })
export class KnownPlace extends TenantBaseEntity {
  /** Its words, sorted, in small letters. */
  @Column({ type: 'varchar', length: 400 }) key: string;
  @Column({ type: 'text', array: true }) words: string[];
  /** As it was written last. */
  @Column({ type: 'varchar', length: 200 }) line1: string;
  @Column({ type: 'varchar', length: 100, nullable: true }) city: string | null;
  @Column({ type: 'varchar', length: 100, nullable: true }) state: string | null;
  @Column({ type: 'numeric', precision: 9, scale: 6, transformer: quantity }) latitude: number;
  @Column({ type: 'numeric', precision: 9, scale: 6, transformer: quantity }) longitude: number;
  /** office: somebody put the pin there. rider: where the phone was when the receiver gave the code. */
  @Column({ type: 'varchar', length: 10 }) source: 'office' | 'rider';
  /** Deliveries that ended there, one after the other. */
  @Column({ type: 'int', default: 0 }) times: number;
  @Column({ name: 'last_at', type: 'timestamptz' }) lastAt: Date;
}
