/**
 * ready_messages   short messages to choose from when writing to a customer or a colleague. Atlas comes with some (ready.ts); a row with
 *                  the same `key` is a business's own words for one of those (tenant ATLAS: the team's, for every business).
 * sent_messages    one row for each person a message went to, with what they were shown
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import type { UpdatesBy } from '../partners/entities/partner.entity';

export const AUDIENCE = ['customer', 'team'] as const;
export type MessageTo = (typeof AUDIENCE)[number];

@Entity('ready_messages')
@Index(['tenantId', 'key'], { unique: true, where: 'key IS NOT NULL' })
export class ReadyMessage extends TenantBaseEntity {
  @Column({ type: 'varchar', length: 30, nullable: true }) key: string | null;
  @Column({ length: 10 }) audience: MessageTo;
  @Column({ length: 60 }) name: string;
  @Column({ length: 400 }) text: string;
  /** Not offered. */
  @Column({ default: false }) hidden: boolean;
  @Column({ name: 'updated_by', type: 'uuid', nullable: true }) updatedBy: string | null;
}

/** The trip as it was when the message went out. No amounts: somebody may still have to count these goods blind. */
export interface TripCard { number: string; status: string; vehicle: string | null; driver: string | null; customer: string | null; destination: string | null; goods: string[]; arrivesAt: string | null; dueBy: string | null; position: { latitude: number; longitude: number; seenAt: string } | null }

@Entity('sent_messages')
@Index(['tenantId', 'shipmentId'])
export class SentMessage extends TenantBaseEntity {
  @Column({ name: 'shipment_id', type: 'uuid', nullable: true }) shipmentId: string | null;
  @Column({ length: 10 }) audience: MessageTo;
  /** The customer, or the colleague. */
  @Index() @Column({ name: 'person_id', type: 'uuid' }) personId: string;
  @Column({ length: 200 }) name: string;
  @Column({ length: 10 }) channel: UpdatesBy | 'app';
  @Column({ name: 'sent_to', type: 'varchar', length: 254, nullable: true }) sentTo: string | null;
  @Column({ length: 500 }) text: string;
  @Column({ type: 'jsonb', nullable: true }) trip: TripCard | null;
  @Column({ length: 10 }) status: 'sending' | 'sent' | 'failed';
  @Column({ type: 'varchar', length: 400, nullable: true }) problem: string | null;
  /** When the colleague opened it. */
  @Column({ name: 'seen_at', type: 'timestamptz', nullable: true }) seenAt: Date | null;
  @Column({ name: 'sent_by', type: 'uuid' }) sentBy: string;
}
export const MESSAGE_ENTITIES = [ReadyMessage, SentMessage];
