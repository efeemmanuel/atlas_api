/** One question to Ask Atlas with its answer and the tables behind it (only the person who asked sees it, for 90 days), and how many a business asked its AI each month. */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { Found } from './lookups.service';

@Entity('assistant_questions')
@Index(['tenantId', 'userId', 'createdAt'])
export class AssistantQuestion {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  /** Questions that follow each other. */
  @Column({ name: 'chat_id', type: 'uuid' }) chatId: string;
  @Column({ type: 'varchar', length: 500 }) question: string;
  /** The AI's words. Null: there were none, or they held a figure that isn't in the records. */
  @Column({ type: 'text', nullable: true }) answer: string | null;
  /** Why there are no words. */
  @Column({ type: 'varchar', length: 300, nullable: true }) note: string | null;
  @Column({ type: 'jsonb', default: () => "'[]'" }) found: Found[];
  /** What the person was allowed to see then. Someone who has lost one of these no longer sees the answer. */
  @Column({ type: 'jsonb', default: () => "'[]'" }) rights: string[];
  /** Who wrote the words, e.g. "Google Gemini". Null: Atlas alone. */
  @Column({ type: 'varchar', length: 60, nullable: true }) provider: string | null;
  @Column({ type: 'boolean', nullable: true }) helpful: boolean | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}

/** Counted apart from the questions, so forgetting them gives nobody new ones. */
@Entity('assistant_use')
export class AssistantUse {
  @Column({ name: 'tenant_id', type: 'uuid', primary: true }) tenantId: string;
  /** 2026-12 */
  @Column({ length: 7, primary: true }) month: string;
  @Column({ type: 'int', default: 0 }) used: number;
  /** Recordings turned into words. */
  @Column({ type: 'int', default: 0 }) spoken: number;
}
