/**
 * support_requests, support_messages and support_reads: a business asking Atlas for help.
 *
 * A request waits for one side at a time: 'open' waits for Atlas, 'answered' waits for the business.
 * Either side can mark it solved; a new message opens it again. Messages are never edited.
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';

export enum SupportStatus {
  OPEN = 'open',
  ANSWERED = 'answered',
  SOLVED = 'solved',
}

export enum SupportKind {
  PROBLEM = 'problem',
  QUESTION = 'question',
  FEATURE = 'feature',
  BILLING = 'billing',
}

export enum SupportSide {
  BUSINESS = 'business',
  ATLAS = 'atlas',
}

@Entity('support_requests')
@Index(['tenantId', 'number'], { unique: true })
@Index(['status', 'lastMessageAt'])
export class SupportRequest {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  /** e.g. SUP-00001 */
  @Column({ length: 20 })
  number: string;

  @Column({ length: 150 })
  subject: string;

  @Column({ type: 'enum', enum: SupportKind })
  kind: SupportKind;

  /** Work has stopped because of it. */
  @Column({ default: false })
  urgent: boolean;

  @Column({ type: 'enum', enum: SupportStatus, default: SupportStatus.OPEN })
  status: SupportStatus;

  /** A person of the business, or a platform admin who started it. */
  @Column({ name: 'created_by', type: 'uuid' })
  createdBy: string;

  @Column({ name: 'started_by', type: 'enum', enum: SupportSide })
  startedBy: SupportSide;

  @Column({ name: 'last_side', type: 'enum', enum: SupportSide })
  lastSide: SupportSide;

  @Column({ name: 'last_message_at', type: 'timestamptz' })
  lastMessageAt: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

@Entity('support_messages')
@Index(['requestId', 'createdAt'])
export class SupportMessage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'request_id', type: 'uuid' })
  requestId: string;

  @Column({ type: 'enum', enum: SupportSide })
  side: SupportSide;

  @Column({ name: 'author_id', type: 'uuid' })
  authorId: string;

  @Column({ type: 'text' })
  body: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

/** When a person of the business last opened a request, so new replies count on their bell. */
@Entity('support_reads')
export class SupportRead {
  @PrimaryColumn({ name: 'request_id', type: 'uuid' })
  requestId: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ name: 'read_at', type: 'timestamptz' })
  readAt: Date;
}
