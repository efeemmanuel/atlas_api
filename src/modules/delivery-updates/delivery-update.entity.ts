/**
 * tracking_links: the customer's own page for one shipment. It only shows, never changes anything, so the token is kept
 * as it is: every message carries the same address.
 * customer_messages: what a customer was told about a shipment, or why it didn't go. Each moment is told once; a person
 * may send again by hand.
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import type { UpdatesBy } from '../partners/entities/partner.entity';
import type { UpdateMoment } from '../settings/entities/organisation-settings.entity';

@Entity('tracking_links')
export class TrackingLink extends TenantBaseEntity {
  @Index({ unique: true })
  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Index({ unique: true })
  @Column({ length: 43 })
  token: string;
}

@Entity('customer_messages')
@Index(['shipmentId', 'moment'], { unique: true, where: "moment <> 'by_hand'" })
export class CustomerMessage extends TenantBaseEntity {
  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ length: 20 })
  moment: UpdateMoment | 'by_hand';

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

  /** Null = Atlas, by itself. */
  @Column({ name: 'sent_by', type: 'uuid', nullable: true })
  sentBy: string | null;
}
