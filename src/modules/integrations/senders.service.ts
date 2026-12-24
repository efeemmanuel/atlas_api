/**
 * The three services the rest of the app uses. None of them call a provider SDK: plain fetch.
 *
 *   MessagingService.email / .sms   the business's provider (or the platform's). With none set
 *                                   up, development logs the message; production reports sent:false.
 *   FilesService.upload / get       Cloudinary signed upload; every file recorded in stored_files.
 *   AiService.ask                   one prompt in, text out, with the business's own model and key.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { EntityManager, Repository } from 'typeorm';
import { GiveUp, JobsService } from '../../common/jobs/jobs.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { IntegrationKind, StoredFile } from './integration.entity';
import { IntegrationErrors, ProviderBusy } from './integrations.errors';
import { IntegrationsService, ResolvedIntegration } from './integrations.service';
import { call, WHATSAPP_URL } from './provider-call';

interface SendOptions {
  throwOnFail?: boolean;
  /** Send with this connection instead of the live one (to test it before using it). */
  using?: ResolvedIntegration;
}

export interface SendResult {
  sent: boolean;
  provider?: string;
  source?: 'business' | 'platform';
  /** Why it didn't go, in words a person can read. */
  error?: string;
  /** The service was only busy or away: the same message may go later. */
  again?: boolean;
}

/** An email that may wait a little (MessagingService.emailLater). */
export const EMAIL_JOB = 'email.send';
interface EmailJob { tenantId: string; to: string; subject: string; html: string }

/** Enough of an address to recognise it in a log, and no more. */
const mask = (to: string) => (to.includes('@') ? `${to[0]}***@${to.split('@')[1]}` : `***${to.slice(-3)}`);

@Injectable()
export class MessagingService {
  private readonly logger = new Logger(MessagingService.name);

  constructor(
    private readonly integrations: IntegrationsService,
    private readonly config: ConfigService,
    private readonly jobs: JobsService,
  ) {}

  /**
   * For emails nobody waits for: sent in the background, and tried again for some hours while the service is away. With a manager it is
   * saved with that transaction. Never for a sign-in link or a code: it would lie in the database.
   */
  emailLater(tenantId: string, to: string, subject: string, html: string, manager?: EntityManager) {
    const job: EmailJob = { tenantId, to, subject, html };
    return this.jobs.add(EMAIL_JOB, { ...job }, { tenantId, manager });
  }

  async emailJob({ tenantId, to, subject, html }: EmailJob) {
    const r = await this.email(tenantId, to, subject, html);
    if (r.sent || !r.provider) return; // without a service there is nothing to try again
    if (r.again) throw new Error(r.error);
    throw new GiveUp(r.error);
  }

  async email(tenantId: string, to: string, subject: string, html: string, opts: SendOptions = {}): Promise<SendResult> {
    const p = opts.using ?? (await this.integrations.resolve(tenantId, IntegrationKind.EMAIL));
    if (!p) return this.noProvider('email', to, `${subject}\n${html.replace(/<[^>]+>/g, ' ')}`);
    try {
      await this.sendEmail(p, to, subject, html);
      await this.integrations.noteUse(p, null);
      return { sent: true, provider: p.provider, source: p.source };
    } catch (e) {
      if (opts.throwOnFail) throw e; // a test: the caller notes the result
      await this.integrations.noteUse(p, e as Error);
      this.logger.error(`Email to ${mask(to)} via ${p.provider} failed: ${(e as Error).message}`);
      return { sent: false, provider: p.provider, source: p.source, error: (e as Error).message, again: e instanceof ProviderBusy };
    }
  }

  /** `to` in international form (+234...). */
  async sms(tenantId: string, to: string, text: string, opts: SendOptions = {}): Promise<SendResult> {
    const p = opts.using ?? (await this.integrations.resolve(tenantId, IntegrationKind.SMS));
    if (!p) return this.noProvider('SMS', to, text);
    try {
      await this.sendSms(p, to, text);
      await this.integrations.noteUse(p, null);
      return { sent: true, provider: p.provider, source: p.source };
    } catch (e) {
      if (opts.throwOnFail) throw e; // a test: the caller notes the result
      await this.integrations.noteUse(p, e as Error);
      this.logger.error(`SMS to ${mask(to)} via ${p.provider} failed: ${(e as Error).message}`);
      return { sent: false, provider: p.provider, source: p.source, error: (e as Error).message, again: e instanceof ProviderBusy };
    }
  }

  /**
   * `to` in international form. WhatsApp only lets a business write first with a message Meta has approved, so the
   * words are the business's own template and `values` fill its {{1}}, {{2}}... in order.
   */
  async whatsapp(tenantId: string, to: string, values: string[], opts: SendOptions = {}): Promise<SendResult> {
    const p = opts.using ?? (await this.integrations.resolve(tenantId, IntegrationKind.WHATSAPP));
    if (!p) return this.noProvider('WhatsApp', to, values.join(' '));
    try {
      await call('WhatsApp', `${WHATSAPP_URL}/${encodeURIComponent(p.settings.phoneNumberId)}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${p.secrets.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: to.replace(/^\+/, ''),
          type: 'template',
          template: { name: p.settings.templateName, language: { code: p.settings.templateLanguage }, components: [{ type: 'body', parameters: values.map((text) => ({ type: 'text', text })) }] },
        }),
      });
      await this.integrations.noteUse(p, null);
      return { sent: true, provider: p.provider, source: p.source };
    } catch (e) {
      if (opts.throwOnFail) throw e; // a test: the caller notes the result
      await this.integrations.noteUse(p, e as Error);
      this.logger.error(`WhatsApp to ${mask(to)} failed: ${(e as Error).message}`);
      return { sent: false, provider: p.provider, source: p.source, error: (e as Error).message, again: e instanceof ProviderBusy };
    }
  }

  private noProvider(what: string, to: string, text: string): SendResult {
    // The caller logs what's needed in development (link, code); here only that nothing went out.
    if (this.config.get('NODE_ENV') !== 'production') this.logger.log(`[DEV ONLY] No ${what} provider set up; nothing sent to ${mask(to)} (${text.length} chars).`);
    return { sent: false, error: `No ${what} service is connected.` };
  }

  private async sendEmail({ provider, settings: s, secrets }: ResolvedIntegration, to: string, subject: string, html: string) {
    if (provider === 'zeptomail') {
      const token = secrets.token.startsWith('Zoho-enczapikey') ? secrets.token : `Zoho-enczapikey ${secrets.token}`;
      await call('ZeptoMail', 'https://api.zeptomail.com/v1.1/email', {
        method: 'POST',
        headers: { Authorization: token, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ from: { address: s.fromEmail, name: s.fromName }, to: [{ email_address: { address: to } }], subject, htmlbody: html }),
      });
    } else if (provider === 'brevo') {
      await call('Brevo', 'https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': secrets.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ sender: { email: s.fromEmail, name: s.fromName }, to: [{ email: to }], subject, htmlContent: html }),
      });
    } else if (provider === 'sendgrid') {
      await call('SendGrid', 'https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: { Authorization: `Bearer ${secrets.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ personalizations: [{ to: [{ email: to }] }], from: { email: s.fromEmail, name: s.fromName }, subject, content: [{ type: 'text/html', value: html }] }),
      });
    }
  }

  private async sendSms({ provider, settings: s, secrets }: ResolvedIntegration, to: string, text: string) {
    if (provider === 'termii') {
      await call('Termii', 'https://api.ng.termii.com/api/sms/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: secrets.apiKey, to: to.replace(/^\+/, ''), from: s.senderId, sms: text, type: 'plain', channel: 'generic' }),
      });
    } else if (provider === 'africastalking') {
      const host = s.username === 'sandbox' ? 'api.sandbox.africastalking.com' : 'api.africastalking.com';
      const form = new URLSearchParams({ username: s.username, to, message: text, ...(s.senderId && { from: s.senderId }) });
      const body = await call("Africa's Talking", `https://${host}/version1/messaging`, {
        method: 'POST',
        headers: { apiKey: secrets.apiKey, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      const r = body?.SMSMessageData?.Recipients?.[0];
      if (r && r.statusCode >= 400) throw IntegrationErrors.providerFailed("Africa's Talking", r.status);
    }
  }
}

/** What uploads are allowed: photos, PDFs, CSV and Excel, up to 10 MB. */
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const UPLOAD_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'text/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];

export interface UploadInput {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

@Injectable()
export class FilesService {
  constructor(
    private readonly integrations: IntegrationsService,
    @InjectRepository(StoredFile) private readonly files: Repository<StoredFile>,
  ) {}

  async upload(user: AuthUser, file: UploadInput, using?: ResolvedIntegration) {
    if (!file) throw IntegrationErrors.fileRequired();
    if (!UPLOAD_TYPES.includes(file.mimetype)) throw IntegrationErrors.fileType();
    const p = using ?? (await this.integrations.resolve(user.tenantId, IntegrationKind.STORAGE));
    if (!p) throw IntegrationErrors.notConfigured('file storage');

    // Cloudinary signed upload: SHA-1 of the sorted parameters + the API secret.
    // Each business gets its own subfolder so files never mix.
    const params: Record<string, string> = { folder: `${p.settings.folder || 'atlas'}/${user.tenantId}`, timestamp: String(Math.floor(Date.now() / 1000)) };
    const toSign = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&');
    const form = new FormData();
    Object.entries(params).forEach(([k, v]) => form.append(k, v));
    form.append('api_key', p.secrets.apiKey);
    form.append('signature', createHash('sha1').update(toSign + p.secrets.apiSecret).digest('hex'));
    form.append('file', new Blob([new Uint8Array(file.buffer)], { type: file.mimetype }), file.originalname);
    const res = await call('Cloudinary', `https://api.cloudinary.com/v1_1/${encodeURIComponent(p.settings.cloudName)}/auto/upload`, { method: 'POST', body: form }).catch(async (e) => {
      if (!using) await this.integrations.noteUse(p, e);
      throw e;
    });
    if (!using) await this.integrations.noteUse(p, null);

    return this.files.save(
      this.files.create({
        tenantId: user.tenantId,
        url: res.secure_url,
        providerId: res.public_id,
        provider: p.provider,
        originalName: file.originalname.slice(0, 255),
        mimeType: file.mimetype,
        size: file.size,
        uploadedBy: user.userId,
      }),
    );
  }

  async get(tenantId: string, id: string) {
    const f = await this.files.findOne({ where: { id, tenantId } });
    if (!f) throw IntegrationErrors.fileNotFound();
    return f;
  }
}

export interface AskImage {
  /** image/jpeg, image/png, image/webp (and application/pdf for Anthropic and Gemini) */
  mimeType: string;
  base64: string;
}

export interface AskOptions {
  system?: string;
  maxTokens?: number;
  /** Ask with this connection instead of the live one (to test it before using it). */
  using?: ResolvedIntegration;
  /** Pictures sent with the prompt (screenshots, waybills). */
  images?: AskImage[];
}

@Injectable()
export class AiService {
  constructor(private readonly integrations: IntegrationsService) {}

  async ask(tenantId: string, prompt: string, opts: AskOptions = {}): Promise<{ text: string; provider: string; model: string }> {
    const p = opts.using ?? (await this.integrations.resolve(tenantId, IntegrationKind.AI));
    if (!p) throw IntegrationErrors.notConfigured('AI');
    try {
      const text = await this.send(p, prompt, opts);
      if (!opts.using) await this.integrations.noteUse(p, null);
      return { text, provider: p.provider, model: p.settings.model };
    } catch (e) {
      if (!opts.using) await this.integrations.noteUse(p, e as Error);
      throw e;
    }
  }

  private async send(p: ResolvedIntegration, prompt: string, opts: AskOptions): Promise<string> {
    const { model } = p.settings;
    const maxTokens = opts.maxTokens ?? 1024;
    const images = opts.images ?? [];
    let text = '';

    if (p.provider === 'anthropic') {
      const r = await call('Anthropic', 'https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': p.secrets.apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, max_tokens: maxTokens, ...(opts.system && { system: opts.system }), messages: [
            {
              role: 'user',
              content: [
                ...images.map((i) => ({ type: i.mimeType === 'application/pdf' ? 'document' : 'image', source: { type: 'base64', media_type: i.mimeType, data: i.base64 } })),
                { type: 'text', text: prompt },
              ],
            },
          ],
        }),
      });
      text = (r.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('');
    } else if (p.provider === 'openai') {
      const r = await call('OpenAI', 'https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${p.secrets.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, max_completion_tokens: maxTokens, messages: [...(opts.system ? [{ role: 'system', content: opts.system }] : []), { role: 'user', content: [...images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mimeType};base64,${i.base64}` } })), { type: 'text', text: prompt }] }] }),
      });
      text = r.choices?.[0]?.message?.content ?? '';
    } else if (p.provider === 'gemini') {
      const r = await call('Gemini', `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': p.secrets.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [...images.map((i) => ({ inline_data: { mime_type: i.mimeType, data: i.base64 } })), { text: prompt }] }],
          ...(opts.system && { systemInstruction: { parts: [{ text: opts.system }] } }),
          generationConfig: { maxOutputTokens: maxTokens },
        }),
      });
      text = (r.candidates?.[0]?.content?.parts ?? []).map((x: any) => x.text ?? '').join('');
    }
    return text;
  }
}
