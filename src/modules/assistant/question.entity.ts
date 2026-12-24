/** One question to Ask Atlas with its answer and the tables behind it. Only the person who asked sees it, for 90 days. */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { Found } from './lookups.service';

@Entity('assistant_questions')
@Index(['tenantId', 'userId', 'createdAt'])
export class AssistantQuestion {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  /** Questions that follow each other. */
  @Column({ name: 'chat_id', type: 'uuid' })
  chatId: string;

  @Column({ type: 'varchar', length: 500 })
  question: string;

  /** The AI's words. Null: there were none, or they held a figure that isn't in the records. */
  @Column({ type: 'text', nullable: true })
  answer: string | null;

  /** Why there are no words. */
  @Column({ type: 'varchar', length: 300, nullable: true })
  note: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  found: Found[];

  /** What the person was allowed to see then. Someone who has lost one of these no longer sees the answer. */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  rights: string[];

  /** Who wrote the words, e.g. "Anthropic (Claude)". Null: Atlas alone. */
  @Column({ type: 'varchar', length: 60, nullable: true })
  provider: string | null;

  @Column({ type: 'boolean', nullable: true })
  helpful: boolean | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
