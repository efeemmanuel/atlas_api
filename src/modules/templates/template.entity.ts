/**
 * message_templates          a business's own words for one kind of message (kinds.ts), or for any day (kind 'free'). Tenant ATLAS: the Atlas team's.
 * message_sends              one of their own messages, sent to many people now or on a chosen day. Keeps the words as they were.
 * message_send_people        who it went to, and whether it did
 */
import { Column, Entity, Index } from 'typeorm';
import { BaseEntity, TenantBaseEntity } from '../../common/entities/base.entity';
import type { Design } from './design';

@Entity('message_templates')
@Index(['tenantId', 'kind'], { unique: true, where: `in_use AND kind <> 'free'` })
export class MessageTemplate extends TenantBaseEntity {
  @Column({ length: 40 }) kind: string;
  @Column({ length: 100 }) name: string;
  @Column({ length: 200, default: '' }) subject: string;
  /** The HTML (or the SMS), with its {{fields}}. */
  @Column({ type: 'text' }) body: string;
  /** The blocks it was made of. Null when the HTML was written by hand. */
  @Column({ type: 'jsonb', nullable: true }) design: Design | null;
  @Column({ name: 'in_use', default: false }) inUse: boolean;
  @Column({ name: 'created_by', type: 'uuid' }) createdBy: string;
  @Column({ name: 'updated_by', type: 'uuid' }) updatedBy: string;
}

export const AUDIENCES = ['customers', 'people', 'businesses'] as const;
export type Audience = (typeof AUDIENCES)[number];
export type SendStatus = 'waiting' | 'sending' | 'done' | 'cancelled';

@Entity('message_sends')
@Index(['tenantId', 'sendAt'])
export class MessageSend extends TenantBaseEntity {
  @Column({ name: 'template_id', type: 'uuid' }) templateId: string;
  @Column({ length: 100 }) name: string;
  @Column({ length: 200 }) subject: string;
  @Column({ type: 'text' }) body: string;
  @Column({ length: 20 }) audience: Audience;
  /** Null = all of them on the day it goes. */
  @Column({ type: 'jsonb', nullable: true }) picked: string[] | null;
  /** The branches of whoever sent it, when they don't have all. */
  @Column({ type: 'jsonb', nullable: true }) branches: string[] | null;
  @Column({ length: 12, default: 'waiting' }) status: SendStatus;
  @Column({ name: 'send_at', type: 'timestamptz' }) sendAt: Date;
  @Column({ name: 'created_by', type: 'uuid' }) createdBy: string;
}

@Entity('message_send_people')
@Index(['sendId', 'personId'], { unique: true })
export class MessageSendPerson extends BaseEntity {
  @Column({ name: 'send_id', type: 'uuid' }) sendId: string;
  /** A customer, a colleague, or a business. */
  @Column({ name: 'person_id', type: 'uuid' }) personId: string;
  @Column({ length: 200 }) name: string;
  @Column({ length: 200, default: '' }) business: string;
  @Column({ length: 254 }) email: string;
  @Column({ length: 10, default: 'waiting' }) status: 'waiting' | 'sent' | 'failed';
  @Column({ type: 'varchar', length: 300, nullable: true }) problem: string | null;
}

export const TEMPLATE_ENTITIES = [MessageTemplate, MessageSend, MessageSendPerson];
