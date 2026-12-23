/**
 * integrations: one row per business per kind (email, sms, storage, ai).
 * stored_files: every upload, so other records can point at a file by id.
 *
 * Secrets (API keys, tokens) are AES-256-GCM encrypted with INTEGRATIONS_KEY from .env and never
 * returned; the API shows only the last 4 characters.
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';

export enum IntegrationKind {
  EMAIL = 'email',
  SMS = 'sms',
  STORAGE = 'storage',
  AI = 'ai',
}

@Entity('integrations')
@Index(['tenantId', 'kind'], { unique: true })
export class Integration extends TenantBaseEntity {
  @Column({ type: 'enum', enum: IntegrationKind })
  kind: IntegrationKind;

  /** zeptomail, sendgrid, termii, africastalking, cloudinary, anthropic, openai, gemini */
  @Column({ length: 30 })
  provider: string;

  /** Non-secret settings: sender, cloud name, model... */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  settings: Record<string, string>;

  /** Encrypted JSON of the secret fields. */
  @Column({ type: 'text', select: false })
  secret: string;

  /** "…a4f2" per secret field, so people can tell which key is saved. */
  @Column({ name: 'secret_hint', type: 'jsonb', default: () => "'{}'" })
  secretHint: Record<string, string>;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy: string | null;

  @Column({ name: 'last_tested_at', type: 'timestamptz', nullable: true })
  lastTestedAt: Date | null;

  @Column({ name: 'last_test_ok', type: 'boolean', nullable: true })
  lastTestOk: boolean | null;
}

@Entity('stored_files')
@Index(['tenantId', 'createdAt'])
export class StoredFile {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ length: 1000 })
  url: string;

  /** The provider's own id (Cloudinary public_id), for deleting later. */
  @Column({ name: 'provider_id', length: 300 })
  providerId: string;

  @Column({ length: 30 })
  provider: string;

  @Column({ name: 'original_name', length: 255 })
  originalName: string;

  @Column({ name: 'mime_type', length: 100 })
  mimeType: string;

  @Column({ type: 'int' })
  size: number;

  @Column({ name: 'uploaded_by', type: 'uuid' })
  uploadedBy: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
