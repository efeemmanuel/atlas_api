/**
 * IntegrationsService: which provider each business uses for email, SMS, file storage and AI.
 *
 *   list / providers   what's connected (secrets shown only as "…a4f2") and what can be
 *   save               connect or update; secrets encrypted with INTEGRATIONS_KEY (AES-256-GCM)
 *   remove             back to the platform default
 *   resolve            for the senders: the business's own provider, else the platform default
 *                      from .env (ZeptoMail email, Cloudinary storage), else null
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SaveIntegrationDto } from './dto/integration.dto';
import { Integration, IntegrationKind } from './integration.entity';
import { IntegrationErrors } from './integrations.errors';
import { PROVIDERS } from './providers';

export interface ResolvedIntegration {
  provider: string;
  settings: Record<string, string>;
  secrets: Record<string, string>;
  source: 'business' | 'platform';
}

@Injectable()
export class IntegrationsService {
  constructor(
    @InjectRepository(Integration) private readonly integrations: Repository<Integration>,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
  ) {}

  providers() {
    return Object.entries(PROVIDERS).map(([key, p]) => ({ key, ...p }));
  }

  /** Every kind, with the business's provider or the platform default in use. */
  async list(tenantId: string) {
    const rows = await this.integrations.find({ where: { tenantId } });
    return Object.values(IntegrationKind).map((kind) => {
      const row = rows.find((r) => r.kind === kind);
      if (row) {
        const { secret: _s, ...rest } = row;
        return { ...rest, kind, source: 'business' as const };
      }
      const platform = this.platformDefault(kind);
      return { kind, source: platform ? ('platform' as const) : null, provider: platform?.provider ?? null };
    });
  }

  async save(user: AuthUser, kind: IntegrationKind, dto: SaveIntegrationDto) {
    const def = PROVIDERS[dto.provider];
    if (!def || def.kind !== kind) throw IntegrationErrors.unknownProvider(kind, dto.provider);
    const existing = await this.integrations.findOne({ where: { tenantId: user.tenantId, kind }, select: { id: true, provider: true, secret: true, secretHint: true } });

    const settings = clean(dto.settings ?? {});
    for (const k of Object.keys(settings)) if (![...def.settings, ...(def.optionalSettings ?? [])].includes(k)) throw IntegrationErrors.unknownField(k);
    for (const k of def.settings) if (!settings[k]) throw IntegrationErrors.fieldRequired(k);

    // Secrets: new ones replace; leaving them out keeps the saved ones if the provider didn't change.
    const given = clean(dto.secrets ?? {});
    for (const k of Object.keys(given)) if (!def.secrets.includes(k)) throw IntegrationErrors.unknownField(k);
    const kept = existing && existing.provider === dto.provider ? this.decrypt(existing.secret) : {};
    const secrets = { ...kept, ...given };
    for (const k of def.secrets) if (!secrets[k]) throw IntegrationErrors.fieldRequired(k);

    const row = this.integrations.create({
      ...(existing && { id: existing.id }),
      tenantId: user.tenantId,
      kind,
      provider: dto.provider,
      settings,
      secret: this.encrypt(secrets),
      secretHint: Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, `…${v.slice(-4)}`])),
      updatedBy: user.userId,
      lastTestedAt: null,
      lastTestOk: null,
    });
    await this.integrations.save(row);
    await this.audit.record({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'integration.saved',
      entityType: 'integration',
      entityId: row.id,
      // Never the secret values: only which ones were changed.
      details: { kind, provider: dto.provider, settings, secretsChanged: Object.keys(given) },
    });
    return (await this.list(user.tenantId)).find((r) => r.kind === kind);
  }

  async remove(user: AuthUser, kind: IntegrationKind) {
    const row = await this.integrations.findOne({ where: { tenantId: user.tenantId, kind } });
    if (!row) throw IntegrationErrors.notConnected(kind);
    await this.integrations.delete({ id: row.id });
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'integration.removed', entityType: 'integration', entityId: row.id, details: { kind, provider: row.provider } });
    return (await this.list(user.tenantId)).find((r) => r.kind === kind);
  }

  /** The provider to use for this business: its own, else the platform's, else null. */
  async resolve(tenantId: string, kind: IntegrationKind): Promise<ResolvedIntegration | null> {
    const row = await this.integrations.findOne({ where: { tenantId, kind }, select: { id: true, provider: true, settings: true, secret: true } });
    if (row) return { provider: row.provider, settings: row.settings, secrets: this.decrypt(row.secret), source: 'business' };
    return this.platformDefault(kind);
  }

  async markTested(tenantId: string, kind: IntegrationKind, ok: boolean) {
    await this.integrations.update({ tenantId, kind }, { lastTestedAt: new Date(), lastTestOk: ok });
  }

  // ================================================================ helpers

  /** Platform accounts from .env, used by businesses that haven't connected their own. */
  private platformDefault(kind: IntegrationKind): ResolvedIntegration | null {
    const env = (k: string) => this.config.get<string>(k) || '';
    if (kind === IntegrationKind.EMAIL && env('ZEPTOMAIL_TOKEN') && env('MAIL_FROM_EMAIL')) {
      return { provider: 'zeptomail', settings: { fromEmail: env('MAIL_FROM_EMAIL'), fromName: env('MAIL_FROM_NAME') || 'Atlas' }, secrets: { token: env('ZEPTOMAIL_TOKEN') }, source: 'platform' };
    }
    if (kind === IntegrationKind.STORAGE && env('CLOUDINARY_CLOUD_NAME') && env('CLOUDINARY_API_KEY') && env('CLOUDINARY_API_SECRET')) {
      return {
        provider: 'cloudinary',
        settings: { cloudName: env('CLOUDINARY_CLOUD_NAME'), folder: 'atlas' },
        secrets: { apiKey: env('CLOUDINARY_API_KEY'), apiSecret: env('CLOUDINARY_API_SECRET') },
        source: 'platform',
      };
    }
    return null;
  }

  /** 32-byte key from INTEGRATIONS_KEY (any long random string). */
  private key() {
    const raw = this.config.get<string>('INTEGRATIONS_KEY');
    if (!raw) throw IntegrationErrors.keyMissing();
    return createHash('sha256').update(raw).digest();
  }

  /** iv.tag.ciphertext, base64 each. */
  private encrypt(secrets: Record<string, string>) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(secrets), 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
  }

  private decrypt(stored: string): Record<string, string> {
    const [iv, tag, data] = stored.split('.').map((p) => Buffer.from(p, 'base64'));
    const decipher = createDecipheriv('aes-256-gcm', this.key(), iv);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8'));
  }
}

/** Trimmed strings only; empty values dropped. */
function clean(obj: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(obj)
      .filter(([, v]) => typeof v === 'string' && v.trim() !== '')
      .map(([k, v]) => [k, (v as string).trim()]),
  );
}
