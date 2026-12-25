/** An early warning: something in the records that somebody should look at. Found by fixed rules, closed by a person, or by itself once it is over. */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type Area = 'logistics' | 'supply_chain' | 'business';

@Entity('early_warnings')
@Index(['tenantId', 'status', 'lastSeenAt'])
@Index(['tenantId', 'key'], { unique: true, where: `status = 'open'` })
export class EarlyWarning {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  /** Null: about the whole business, so only for people who see all branches. */
  @Column({ name: 'branch_id', type: 'uuid', nullable: true }) branchId: string | null;
  /** The rule and what it is about, e.g. "again:<warehouse>". One open warning each. */
  @Column({ length: 120 }) key: string;
  /** The pack it belongs to: Logistics, Supply chain, or the business as a whole (Analytics, money). */
  @Column({ length: 15, default: 'business' }) area: Area;
  /** The feature it comes from: switched off, the warning doesn't show. '' = from before this was kept. */
  @Column({ length: 40, default: '' }) feature: string;
  @Column({ length: 10 }) tone: 'bad' | 'warn';
  @Column({ length: 300 }) title: string;
  @Column({ length: 700 }) why: string;
  /** What to do about it. */
  @Column({ length: 300, default: '' }) next: string;
  @Column({ length: 200 }) href: string;
  /** Every permission somebody needs to see it: the figures in it are for them only. */
  @Column({ type: 'jsonb', default: () => "'[]'" }) needs: string[];
  /** Never shown to this person, unless they run the business. */
  @Column({ name: 'about_user_id', type: 'uuid', nullable: true }) aboutUserId: string | null;
  /** gone: the rule no longer finds it. */
  @Column({ length: 10, default: 'open' }) status: 'open' | 'handled' | 'gone';
  @CreateDateColumn({ name: 'first_seen_at', type: 'timestamptz' }) firstSeenAt: Date;
  @Column({ name: 'last_seen_at', type: 'timestamptz' }) lastSeenAt: Date;
  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true }) closedAt: Date | null;
  @Column({ name: 'handled_by', type: 'uuid', nullable: true }) handledBy: string | null;
  /** What they found out. */
  @Column({ type: 'varchar', length: 500, nullable: true }) note: string | null;
}

/** When a business was last looked at. */
@Entity('early_warning_looks')
export class WarningLook {
  @Column({ name: 'tenant_id', type: 'uuid', primary: true }) tenantId: string;
  @Column({ type: 'date' }) day: string;
  @Column({ name: 'looked_at', type: 'timestamptz' }) lookedAt: Date;
}
