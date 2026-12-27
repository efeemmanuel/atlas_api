/**
 * tracking_links: the customer's own page for one shipment. It only shows, never changes anything, so every message
 * carries the same address.
 * customer_messages: what a customer was told about a shipment, or why it didn't go. Each moment is told once by each way;
 * where it is on the road can be told every so many minutes, and a person may send again by hand.
 */
import { Column, Entity, Index } from 'typeorm';
import { locked } from '../../common/link-key';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import type { UpdatesBy } from '../partners/entities/partner.entity';
import type { UpdateMoment } from '../settings/entities/organisation-settings.entity';

/** `where_now`: where it is, every so many minutes. */
export type Told = UpdateMoment | 'where_now';

@Entity('tracking_links')
export class TrackingLink extends TenantBaseEntity {
  @Index({ unique: true })
  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Index({ unique: true })
  @Column({ name: 'token_hash', length: 64 })
  tokenHash: string;

  /** The key in the address, locked in the table (common/link-key.ts). */
  @Column({ name: 'token_locked', type: 'varchar', length: 160, transformer: locked })
  token: string;

  /** The same page for whoever paid or waits with the receiver: no delivery code, and nothing to answer. Made when somebody shares it. */
  @Index({ unique: true })
  @Column({ name: 'share_hash', type: 'varchar', length: 64, nullable: true })
  shareHash: string | null;

  @Column({ name: 'share_locked', type: 'varchar', length: 160, nullable: true, transformer: locked })
  shareToken: string | null;

  /** Nobody hears any more every so many minutes where this one is: the customer or the office stopped it. */
  @Column({ name: 'regular_off', default: false })
  regularOff: boolean;

  /** Somebody sent the receiver this address from their own phone. Atlas can't see that, only that they pressed the button. */
  @Column({ name: 'told_at', type: 'timestamptz', nullable: true })
  toldAt: Date | null;

  @Column({ name: 'told_by', type: 'uuid', nullable: true })
  toldBy: string | null;

  /** The first time the page was opened. */
  @Column({ name: 'opened_at', type: 'timestamptz', nullable: true })
  openedAt: Date | null;
}

@Entity('customer_messages')
@Index(['shipmentId'])
@Index(['shipmentId', 'moment', 'channel', 'turn'], { unique: true, where: "moment <> 'by_hand'" })
export class CustomerMessage extends TenantBaseEntity {
  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ length: 20 })
  moment: Told | 'by_hand';

  /** Which one of the messages about where it is; 0 for everything told once. */
  @Column({ type: 'int', default: 0 })
  turn: number;

  @Column({ length: 10 })
  channel: UpdatesBy;

  @Column({ name: 'sent_to', type: 'varchar', length: 254, nullable: true })
  sentTo: string | null;

  @Column({ length: 500 })
  text: string;

  @Column({ length: 10 })
  status: 'sending' | 'sent' | 'failed';

  @Column({ type: 'varchar', length: 400, nullable: true })
  problem: string | null;

  /** The arrival time it named, to see later whether that changed much. */
  @Column({ name: 'told_arrives_at', type: 'timestamptz', nullable: true })
  toldArrivesAt: Date | null;

  /** Where the vehicle was then. */
  @Column({ type: 'double precision', nullable: true })
  latitude: number | null;

  @Column({ type: 'double precision', nullable: true })
  longitude: number | null;

  /** Null = Atlas, by itself. */
  @Column({ name: 'sent_by', type: 'uuid', nullable: true })
  sentBy: string | null;
}
