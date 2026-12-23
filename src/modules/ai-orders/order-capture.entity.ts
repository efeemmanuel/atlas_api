/**
 * order_captures: one customer message read by AI, kept as the record of where an order came from.
 * The AI's reply and the matching are stored as they were; the person's corrections go into the
 * order itself when they save it as a Draft.
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';

export enum CaptureStatus {
  REVIEW = 'review', // waiting for a person
  SAVED = 'saved', // became a Draft order
  DISCARDED = 'discarded',
  UNREADABLE = 'unreadable', // AI couldn't find an order in it
}

@Entity('order_captures')
@Index(['tenantId', 'createdAt'])
export class OrderCapture extends TenantBaseEntity {
  @Column({ type: 'enum', enum: CaptureStatus, default: CaptureStatus.REVIEW })
  status: CaptureStatus;

  /** The message as pasted. */
  @Column({ name: 'source_text', type: 'text', nullable: true })
  sourceText: string | null;

  /** The screenshot, when one was uploaded and file storage is set up. */
  @Column({ name: 'source_file_id', type: 'uuid', nullable: true })
  sourceFileId: string | null;

  @Column({ name: 'had_image', default: false })
  hadImage: boolean;

  @Column({ name: 'ai_provider', type: 'varchar', length: 30, nullable: true })
  aiProvider: string | null;

  @Column({ name: 'ai_model', type: 'varchar', length: 100, nullable: true })
  aiModel: string | null;

  /** What the AI read (parsed JSON), or null when unreadable. */
  @Column({ name: 'ai_reading', type: 'jsonb', nullable: true })
  aiReading: Record<string, any> | null;

  /** The AI's reply exactly as received (kept for checking). */
  @Column({ name: 'ai_raw', type: 'text', nullable: true })
  aiRaw: string | null;

  /** Matching result: customer, address and each line with matched / uncertain / unmatched. */
  @Column({ type: 'jsonb', nullable: true })
  draft: Record<string, any> | null;

  @Column({ name: 'order_id', type: 'uuid', nullable: true })
  orderId: string | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy: string;

  @Column({ name: 'saved_by', type: 'uuid', nullable: true })
  savedBy: string | null;

  @Column({ name: 'saved_at', type: 'timestamptz', nullable: true })
  savedAt: Date | null;

  @Column({ name: 'discarded_by', type: 'uuid', nullable: true })
  discardedBy: string | null;
}
