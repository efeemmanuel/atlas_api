/**
 * integrations: the services a business has connected, one row per provider. Of each kind (email, sms, whatsapp,
 * storage, ai) at most one is live, which is the one the app uses.
 * integration_checks: what happened each time a connection was checked, tested or failed in use.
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
  WHATSAPP = 'whatsapp',
  STORAGE = 'storage',
  AI = 'ai',
  /** Speech to text. */
  SPEECH = 'speech',
}

@Entity('integrations')
@Index(['tenantId', 'provider'], { unique: true })
@Index(['tenantId', 'kind'], { unique: true, where: 'live' })
export class Integration extends TenantBaseEntity {
  @Column({ type: 'enum', enum: IntegrationKind })
  kind: IntegrationKind;

  /** zeptomail, sendgrid, brevo, termii, africastalking, whatsapp_cloud, cloudinary, and the AI and speech services in providers.ts */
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

  /** In use. The others are saved but not used. (Rows from before this column were all in use.) */
  @Column({ default: true })
  live: boolean;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy: string | null;

  @Column({ name: 'last_tested_at', type: 'timestamptz', nullable: true })
  lastTestedAt: Date | null;

  @Column({ name: 'last_test_ok', type: 'boolean', nullable: true })
  lastTestOk: boolean | null;
}

@Entity('integration_checks')
@Index(['tenantId', 'integrationId', 'createdAt'])
export class IntegrationCheck {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'integration_id', type: 'uuid' })
  integrationId: string;

  @Column()
  ok: boolean;

  /** check = Atlas looked by itself, test = a person pressed Test, use = something real failed. */
  @Column({ length: 10 })
  source: 'check' | 'test' | 'use';

  @Column({ length: 400 })
  detail: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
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
