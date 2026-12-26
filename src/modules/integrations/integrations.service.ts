/**
 * IntegrationsService: which services each business uses for email, SMS, file storage and AI.
 *
 *   list / get     every service, its connection (keys only as "…a4f2"), health history and changes
 *   save           connect or change; keys encrypted with INTEGRATIONS_KEY (AES-256-GCM)
 *   use / off      which one of its kind is live; it must have passed a test
 *   resolve        for the senders: the business's live one, else the platform default from .env
 *                  (ZeptoMail email, Cloudinary storage, any AI), else null
 *   check…         every half hour each live one is checked with a request that sends nothing
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SaveIntegrationDto } from './dto/integration.dto';
import { Integration, IntegrationCheck, IntegrationKind } from './integration.entity';
import { agree, ConsentErrors, nameOf, toAgree } from '../consent/consent';
import { IntegrationErrors } from './integrations.errors';
import { canCheck, checkConnection } from './provider-call';
import { CONSENT_FOR, PROVIDERS } from './providers';

/** Checks kept per connection. */
const KEEP = 50;
const WITH_SECRET = { id: true, tenantId: true, kind: true, provider: true, settings: true, secret: true, live: true } as const;

export interface ResolvedIntegration {
  /** The saved connection; none for the platform's own account. */
  id?: string;
  provider: string;
  settings: Record<string, string>;
  secrets: Record<string, string>;
  source: 'business' | 'platform';
}

@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);

  constructor(
    @InjectRepository(Integration) private readonly integrations: Repository<Integration>,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    @InjectRepository(IntegrationCheck) private readonly checks: Repository<IntegrationCheck>,
  ) {}

  // ================================================================= reading

  /** Every service Atlas can connect, with this business's connection to it (keys only as "…a4f2"). */
  async list(tenantId: string) {
    const rows = await this.integrations.find({ where: { tenantId } });
    return Object.entries(PROVIDERS).map(([key, def]) => this.present(key, def, rows));
  }

  /** One service, with its health history and who changed what. */
  async get(tenantId: string, provider: string) {
    const def = this.definition(provider);
    const rows = await this.integrations.find({ where: { tenantId } });
    const service = this.present(provider, def, rows);
    const id = service.connection?.id;
    const [checks, changes] = await Promise.all([
      id ? this.checks.find({ where: { tenantId, integrationId: id }, order: { createdAt: 'DESC' }, take: KEEP }) : [],
      this.integrations.manager.query(
        `SELECT l.id, l.action, l.created_at AS "at", COALESCE(u.full_name, p.full_name) AS "by", l.details->'secretsChanged' AS "keys"
           FROM audit_logs l
           LEFT JOIN users u ON u.id = l.actor_user_id AND u.tenant_id = l.tenant_id
           LEFT JOIN platform_admins p ON p.id = l.actor_user_id
          WHERE l.tenant_id = $1 AND l.entity_type = 'integration' AND l.details->>'provider' = $2
          ORDER BY l.created_at DESC LIMIT 50`,
        [tenantId, provider],
      ),
    ]);
    const asks = CONSENT_FOR[def.kind], consent = asks ? await toAgree(this.integrations.manager, { tenantId, business: true }, asks) : null;
    return { ...service, checks, changes, /** What somebody has to agree to before a key is saved. */ consent };
  }

  private present(key: string, def: (typeof PROVIDERS)[string], rows: Integration[]) {
    const row = rows.find((r) => r.provider === key);
    const ownLive = rows.some((r) => r.kind === def.kind && r.live);
    return {
      key,
      ...def,
      canCheck: canCheck(key),
      connection: row
        ? { id: row.id, live: row.live, settings: row.settings, secretHint: row.secretHint, lastTestedAt: row.lastTestedAt, lastTestOk: row.lastTestOk, updatedAt: row.updatedAt }
        : null,
      /** Atlas's own account is doing this job, because the business has none in use. */
      atlasDefault: !ownLive && this.platformDefault(def.kind)?.provider === key,
    };
  }

  // ================================================================ changing

  /**
   * Connect, or change the details. A new connection isn't used until it has been tested and
   * switched on, unless nothing does that job yet and its key was proven right away.
   * One that is in use only takes new details that work, so a typing mistake can't stop the emails.
   */
  async save(user: AuthUser, provider: string, dto: SaveIntegrationDto) {
    const def = this.definition(provider);
    const existing = await this.withSecret(user.tenantId, provider);

    const settings = clean(dto.settings ?? {});
    for (const k of Object.keys(settings)) if (![...def.settings, ...(def.optionalSettings ?? [])].includes(k)) throw IntegrationErrors.unknownField(k);
    for (const k of def.settings) if (!settings[k]) throw IntegrationErrors.fieldRequired(k);

    // Secrets: new ones replace; leaving them out keeps the saved ones.
    const given = clean(dto.secrets ?? {});
    for (const k of Object.keys(given)) if (!def.secrets.includes(k)) throw IntegrationErrors.unknownField(k);
    const secrets = { ...(existing ? this.decrypt(existing.secret) : {}), ...given };
    for (const k of def.secrets) if (!secrets[k]) throw IntegrationErrors.fieldRequired(k);

    // An AI or a speech service gets what people write or say, so somebody says yes to that first.
    const asks = CONSENT_FOR[def.kind], consent = asks ? await toAgree(this.integrations.manager, { tenantId: user.tenantId, business: true }, asks) : null;
    if (consent && dto.agreed === undefined) throw ConsentErrors.needed(consent.title);
    if (consent && dto.agreed !== consent.version) throw ConsentErrors.changed();

    const result = canCheck(provider) ? await this.tryCheck({ provider, settings, secrets }) : null;
    if (existing?.live && result && !result.ok) throw IntegrationErrors.changeRefused(result.detail);

    // The first one for a job nobody does yet starts straight away once its key is proven.
    const first = !existing && !!result?.ok && !(await this.resolve(user.tenantId, def.kind));
    const row = await this.integrations.save(
      this.integrations.create({
        ...(existing && { id: existing.id }),
        tenantId: user.tenantId,
        kind: def.kind,
        provider,
        live: existing?.live ?? first,
        settings,
        secret: this.encrypt(secrets),
        secretHint: Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, `…${v.slice(-4)}`])),
        updatedBy: user.userId,
        lastTestedAt: null,
        lastTestOk: null,
      }),
    );
    if (consent) await agree(this.integrations.manager, { tenantId: user.tenantId, userId: user.userId, name: await nameOf(this.integrations.manager, user) }, asks!, consent.version);
    if (result) await this.note(row, 'check', result.ok, result.detail);
    // Never the secret values: only which ones were changed.
    await this.log(user, row, existing ? 'integration.changed' : 'integration.connected', { settings, secretsChanged: Object.keys(given) });
    return this.get(user.tenantId, provider);
  }

  /** Use this one from now on, in place of any other of its kind. */
  async use(user: AuthUser, provider: string) {
    const row = await this.connected(user.tenantId, provider);
    if (!row.lastTestOk) throw IntegrationErrors.testFirst(PROVIDERS[provider].label);
    await this.integrations.manager.transaction(async (m) => {
      await m.update(Integration, { tenantId: user.tenantId, kind: row.kind, live: true }, { live: false });
      await m.update(Integration, { id: row.id, tenantId: user.tenantId }, { live: true });
    });
    await this.log(user, row, 'integration.switched_on');
    return this.get(user.tenantId, provider);
  }

  /** Stop using it but keep its details. */
  async off(user: AuthUser, provider: string) {
    const row = await this.connected(user.tenantId, provider);
    await this.integrations.update({ id: row.id, tenantId: user.tenantId }, { live: false });
    await this.log(user, row, 'integration.switched_off');
    return this.get(user.tenantId, provider);
  }

  async remove(user: AuthUser, provider: string) {
    const row = await this.connected(user.tenantId, provider);
    await this.checks.delete({ tenantId: user.tenantId, integrationId: row.id });
    await this.integrations.delete({ id: row.id, tenantId: user.tenantId });
    await this.log(user, row, 'integration.removed');
    return this.get(user.tenantId, provider);
  }

  // ================================================================= using it

  /** The provider to use for this business: its own live one, else the platform's, else null. */
  async resolve(tenantId: string, kind: IntegrationKind): Promise<ResolvedIntegration | null> {
    const row = await this.integrations.findOne({ where: { tenantId, kind, live: true }, select: WITH_SECRET });
    return row ? this.open(row) : this.platformDefault(kind);
  }

  /** One saved connection, live or not (for testing it). */
  async resolveOne(tenantId: string, provider: string): Promise<ResolvedIntegration> {
    const row = await this.withSecret(tenantId, provider);
    if (!row) throw IntegrationErrors.notConnected(this.definition(provider).label);
    return this.open(row);
  }

  // =================================================================== health

  /** Is the key still good? Nothing is sent. */
  async check(tenantId: string, provider: string) {
    if (!canCheck(provider)) throw IntegrationErrors.noQuickCheck(this.definition(provider).label);
    const row = await this.connected(tenantId, provider);
    const result = await this.tryCheck(() => this.resolveOne(tenantId, provider));
    await this.note(row, 'check', result.ok, result.detail);
    return result;
  }

  async noteTest(tenantId: string, provider: string, ok: boolean, detail: string) {
    await this.note(await this.connected(tenantId, provider), 'test', ok, detail);
  }

  /** After real use. A failure is kept in the history; one bad address doesn't make the service "not working" if its key is still good. */
  async noteUse(p: ResolvedIntegration, error: Error | null) {
    if (!p.id) return; // Atlas's own account
    try {
      const row = await this.integrations.findOne({ where: { id: p.id } });
      if (!row || (!error && row.lastTestOk)) return;
      await this.note(row, 'use', !error, error ? error.message : 'Worked when it was used.');
      if (error && canCheck(p.provider)) await this.check(row.tenantId, p.provider);
    } catch (e) {
      this.logger.warn(`Could not note the health of ${p.provider}: ${(e as Error).message}`);
    }
  }

  /** Every service in use, in every business, a few at a time. AI and speech cost money each time, so their health comes from real use. */
  async checkAll() {
    try {
      const rows = (await this.integrations.find({ where: { live: true } })).filter((r) => canCheck(r.provider) && !CONSENT_FOR[r.kind]);
      for (let i = 0; i < rows.length; i += 5) {
        await Promise.all(rows.slice(i, i + 5).map((r) => this.check(r.tenantId, r.provider).catch((e) => this.logger.warn(`Check of ${r.provider} failed: ${e.message}`))));
      }
    } catch (e) {
      this.logger.error(`Integration checks failed: ${(e as Error).message}`);
    }
  }

  private async tryCheck(from: Omit<ResolvedIntegration, 'source'> | (() => Promise<ResolvedIntegration>)): Promise<{ ok: boolean; detail: string }> {
    try {
      return { ok: true, detail: await checkConnection(typeof from === 'function' ? await from() : from) };
    } catch (e) {
      return { ok: false, detail: (e as Error).message };
    }
  }

  private async note(row: Integration, source: IntegrationCheck['source'], ok: boolean, detail: string) {
    await this.integrations.update({ id: row.id, tenantId: row.tenantId }, { lastTestedAt: new Date(), lastTestOk: ok });
    await this.checks.save(this.checks.create({ tenantId: row.tenantId, integrationId: row.id, ok, source, detail: detail.slice(0, 400) }));
    await this.checks.query(
      `DELETE FROM integration_checks WHERE integration_id = $1 AND id NOT IN (SELECT id FROM integration_checks WHERE integration_id = $1 ORDER BY created_at DESC LIMIT ${KEEP})`,
      [row.id],
    );
  }

  // ================================================================ helpers

  definition(provider: string) {
    if (!Object.hasOwn(PROVIDERS, provider)) throw IntegrationErrors.unknownProvider(provider);
    return PROVIDERS[provider];
  }

  private async connected(tenantId: string, provider: string) {
    const row = await this.integrations.findOne({ where: { tenantId, provider } });
    if (!row) throw IntegrationErrors.notConnected(this.definition(provider).label);
    return row;
  }

  private withSecret(tenantId: string, provider: string) {
    return this.integrations.findOne({ where: { tenantId, provider }, select: WITH_SECRET });
  }

  private open(row: Integration): ResolvedIntegration {
    return { id: row.id, provider: row.provider, settings: row.settings, secrets: this.decrypt(row.secret), source: 'business' };
  }

  private log(user: AuthUser, row: Integration, action: string, details: Record<string, unknown> = {}) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'integration', entityId: row.id, details: { kind: row.kind, provider: row.provider, ...details } });
  }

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
    if (kind === IntegrationKind.AI && PROVIDERS[env('AI_PROVIDER')]?.kind === IntegrationKind.AI && env('AI_MODEL') && env('AI_API_KEY')) {
      return { provider: env('AI_PROVIDER'), settings: { model: env('AI_MODEL') }, secrets: { apiKey: env('AI_API_KEY') }, source: 'platform' };
    }
    const speech = PROVIDERS[env('SPEECH_PROVIDER')];
    if (kind === IntegrationKind.SPEECH && speech?.hears && (env('SPEECH_MODEL') || !speech.hears.model) && env('SPEECH_API_KEY')) {
      return { provider: env('SPEECH_PROVIDER'), settings: { model: env('SPEECH_MODEL'), language: env('SPEECH_LANGUAGE') }, secrets: { apiKey: env('SPEECH_API_KEY') }, source: 'platform' };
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
