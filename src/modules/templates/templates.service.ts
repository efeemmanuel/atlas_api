/**
 * TemplatesService: a business (or the Atlas team, tenant ATLAS) writes its own messages.
 *   list / kind       every message Atlas sends, whose words are in use, and the templates there are
 *   preview           what an email looks like with sample values, and what is wrong with it
 *   save, use, standard, remove
 *   test              sends it, with sample values, to whoever asks and to nobody else
 * HTML is cleaned (clean.ts) before it is saved. When words that reach customers change, the owners hear it.
 */
import { toldTo } from '../delivery-updates/told-to';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { ownersOf } from '../access/holders';
import { MessagingService } from '../integrations/senders.service';
import { ATLAS } from '../notices/notice.entity';
import { IntegrationKind } from '../integrations/integration.entity';
import { IntegrationsService } from '../integrations/integrations.service';
import { OperationalSettings } from '../settings/entities/organisation-settings.entity';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import { cleanHtml } from './clean';
import { Design, toHtml } from './design';
import { fieldsOf, FREE, Kind, kindOf, KINDS, standardDesign, TO_WRITE } from './kinds';
import { compose, FIELD, lacking, lookOf, standardOf } from './mail';
import { MessageSend, MessageTemplate } from './template.entity';
import { SaveTemplateDto, WordsDto } from './templates.dto';
import { TemplateErrors } from './templates.errors';

/** Whose templates: a business's own, or the Atlas team's. */
export interface Whose { user: AuthUser; ws: string; atlas: boolean }
const SMS_MAX = 480;

const SELECT = `SELECT t.id, t.kind, t.name, t.subject, t.in_use AS "inUse", t.design IS NOT NULL AS blocks, t.updated_at AS "updatedAt", coalesce(u.full_name, a.full_name) AS "updatedBy"
  FROM message_templates t LEFT JOIN users u ON u.id = t.updated_by LEFT JOIN platform_admins a ON a.id = t.updated_by`;
export interface Row { id: string; kind: string; name: string; subject: string; inUse: boolean; blocks: boolean; updatedAt: Date; updatedBy: string | null }

@Injectable()
export class TemplatesService {
  constructor(
    private readonly db: DataSource,
    private readonly settings: SettingsService,
    private readonly messaging: MessagingService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
    private readonly integrations: IntegrationsService,
  ) {}

  async list(w: Whose) {
    const rows: Row[] = await this.db.query(`${SELECT} WHERE t.tenant_id = $1 ORDER BY t.updated_at DESC`, [w.ws]);
    const standard = new Map<string, string>(w.atlas ? [] : (await this.db.query(`SELECT kind, name FROM message_templates WHERE tenant_id = $1 AND in_use`, [ATLAS])).map((r: Row) => [r.kind, r.name]));
    const kinds: object[] = [];
    const rules = w.atlas ? null : await this.settings.getOperational(w.ws);
    const shop = rules?.delivers === 'own', say = shop ? shopWords : (t: string) => t;
    for (const k of KINDS) {
      if (!(await this.shown(w, k)) || (shop && k.area === 'Clients')) continue;
      const mine = rows.filter((r) => r.kind === k.key);
      const own = mine.find((r) => r.inUse) ?? (k.general ? rows.find((r) => r.kind === k.general && r.inUse) : undefined);
      kinds.push({ key: k.key, by: k.by, channel: k.channel, area: say(k.area), name: say(k.name), when: say(k.when), to: say(k.to), templates: mine.length, inUse: own ? { id: own.id, name: own.name, general: own.kind !== k.key } : null, standard: standard.has(k.key) || (!!k.general && standard.has(k.general)), off: offBecause(k.key, rules) });
    }
    return { kinds, own: rows.filter((r) => r.kind === FREE), ready: await this.ready(w) };
  }

  /** One message: what can go in it, the standard words to start from, and the templates there are. */
  async kind(w: Whose, key: string) {
    const k = await this.known(w, key);
    const templates: Row[] = await this.db.query(`${SELECT} WHERE t.tenant_id = $1 AND t.kind = $2 ORDER BY t.in_use DESC, t.updated_at DESC`, [w.ws, key]);
    const start = await this.start(w, k), rules = w.atlas ? null : await this.settings.getOperational(w.ws), say = rules?.delivers === 'own' ? shopWords : (t: string) => t;
    return {
      key: k.key, by: k.by, channel: k.channel, area: say(k.area), name: say(k.name), when: say(k.when), to: say(k.to), templates,
      fields: fieldsOf(k).map((f) => ({ key: f.key, label: say(f.label), type: f.type ?? 'text', must: !!f.must })),
      start: { subject: start.subject, design: start.design, body: start.body },
      preview: await this.show(w, k, start),
      off: w.atlas ? null : offBecause(k.key, rules),
      ready: await this.ready(w),
    };
  }

  /** Whether emails and texts can go out at all: a connection of the business's own, or the platform's. */
  private async ready(w: Whose) {
    const [email, sms] = await Promise.all([IntegrationKind.EMAIL, IntegrationKind.SMS].map((kind) => this.integrations.resolve(w.ws, kind).then((x) => !!x, () => false)));
    return { email, sms };
  }

  /** What is sent without a template of one's own: the Atlas team's, for a business, or what Atlas came with. */
  private async start(w: Whose, k: Kind): Promise<{ subject: string; body: string; design: Design | null }> {
    if (!w.atlas && k.key !== FREE) {
      const all = await this.db.getRepository(MessageTemplate).find({ where: [{ tenantId: ATLAS, kind: k.key, inUse: true }, ...(k.general ? [{ tenantId: ATLAS, kind: k.general, inUse: true }] : [])] });
      const t = all.find((x) => x.kind === k.key) ?? all[0];
      if (t && !lacking(k, t).length) return t;
    }
    return { ...standardOf(k), design: k.channel === 'email' ? standardDesign(k) : null };
  }

  async get(w: Whose, id: string) {
    const t = await this.mine(w, id);
    const k = kindOf(t.kind, w.atlas)!;
    const [row]: Row[] = await this.db.query(`${SELECT} WHERE t.id = $1`, [id]);
    return { ...row, body: t.body, design: t.design, preview: await this.show(w, k, t) };
  }

  /** Never refuses: it says what is wrong, so the screen can show it while somebody types. */
  async preview(w: Whose, dto: WordsDto) {
    const k = await this.known(w, dto.kind);
    const r = this.read(k, dto);
    return { ...(await this.show(w, k, r)), body: r.body, removed: r.removed, problems: r.problems };
  }

  async save(w: Whose, id: string | null, dto: SaveTemplateDto) {
    const k = await this.known(w, dto.kind);
    const before = id ? await this.mine(w, id) : null;
    if (before && before.kind !== dto.kind) throw TemplateErrors.notFound();
    const r = this.read(k, dto);
    if (r.problems.length) throw TemplateErrors.wrong(r.problems);
    const repo = this.db.getRepository(MessageTemplate);
    const words = { name: dto.name, subject: r.subject, body: r.body, design: r.design, updatedBy: w.user.userId };
    // Only the words: whether it is in use may change at the same moment.
    const t = before ? await repo.save({ id: before.id, ...words }).then(() => this.mine(w, before.id)) : await repo.save(repo.create({ ...words, tenantId: w.ws, kind: k.key, createdBy: w.user.userId }));
    await this.record(w, id ? 'template.changed' : 'template.made', t);
    if (before && t.inUse && (before.body !== t.body || before.subject !== t.subject)) await this.tellOwners(w, k, t.name, 'changed');
    return this.get(w, t.id);
  }

  /** From now on this message goes out in these words. */
  async use(w: Whose, id: string) {
    const t = await this.mine(w, id);
    if (t.kind === FREE) throw TemplateErrors.notFound();
    const k = await this.known(w, t.kind);
    const must = lacking(k, t);
    if (must.length) throw TemplateErrors.wrong(must.map(missing));
    if (t.inUse) return this.get(w, id);
    await this.db.transaction(async (m) => {
      // One at a time for this message, so two people choosing at once can't leave two in use.
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`template:${w.ws}:${t.kind}`]);
      await m.update(MessageTemplate, { tenantId: w.ws, kind: t.kind, inUse: true }, { inUse: false });
      await m.update(MessageTemplate, { id, tenantId: w.ws }, { inUse: true });
    });
    await this.record(w, 'template.used', t);
    await this.tellOwners(w, k, t.name, 'now goes out in other words');
    return this.get(w, id);
  }

  async standard(w: Whose, key: string) {
    const k = await this.known(w, key);
    const t = await this.db.getRepository(MessageTemplate).findOneBy({ tenantId: w.ws, kind: key, inUse: true });
    if (t) {
      await this.db.getRepository(MessageTemplate).update({ id: t.id, tenantId: w.ws }, { inUse: false });
      await this.record(w, 'template.standard', t);
      await this.tellOwners(w, k, null, 'goes out in the standard words again');
    }
    return this.kind(w, key);
  }

  async remove(w: Whose, id: string) {
    const t = await this.mine(w, id);
    if (t.inUse) throw TemplateErrors.inUse();
    if (await this.db.getRepository(MessageSend).existsBy({ templateId: id, status: 'waiting' })) throw TemplateErrors.waiting();
    await this.db.getRepository(MessageTemplate).delete({ id, tenantId: w.ws, inUse: false });
    await this.record(w, 'template.deleted', t);
    return { message: 'Deleted.' };
  }

  /** To the address of whoever asks, so it can't be used to write to somebody. */
  async test(w: Whose, dto: WordsDto) {
    const k = await this.known(w, dto.kind);
    if (k.channel !== 'email') throw TemplateErrors.noSms();
    const r = this.read(k, dto);
    if (r.problems.length) throw TemplateErrors.wrong(r.problems);
    const { subject, html } = await this.show(w, k, r);
    const [me] = await this.db.query(`SELECT email FROM ${w.user.platform ? 'platform_admins' : 'users'} WHERE id = $1`, [w.user.userId]);
    const sent = await this.messaging.email(w.ws, me.email, `[Test] ${subject}`, html);
    if (!sent.sent) throw TemplateErrors.testNotSent(sent.error ?? 'Try again later.');
    return { message: `Sent to ${me.email}.` };
  }

  // ================================================================ inside

  async mine(w: Whose, id: string): Promise<MessageTemplate> {
    const t = await this.db.getRepository(MessageTemplate).findOneBy({ id, tenantId: w.ws });
    if (!t || !kindOf(t.kind, w.atlas)) throw TemplateErrors.notFound();
    return t;
  }

  private async shown(w: Whose, k: Kind) {
    return (w.atlas || k.by === 'business');
  }
  private async known(w: Whose, key: string): Promise<Kind> {
    const k = kindOf(key, w.atlas);
    if (!k || !(await this.shown(w, k))) throw TemplateErrors.kindNotFound();
    return k;
  }

  private async show(w: Whose, k: Kind, t: { subject: string; body: string }) {
    const samples = Object.fromEntries(k.fields.map((f) => [f.key, f.sample]));
    return compose(k, t, samples, await lookOf(this.db, w.ws));
  }

  /** What somebody wrote, cleaned, with everything that is wrong with it. */
  private read(k: Kind, dto: WordsDto): { subject: string; body: string; design: Design | null; removed: string[]; problems: string[] } {
    const fields = fieldsOf(k);
    const problems: string[] = [];
    let [body, removed, design] = [dto.body ?? '', [] as string[], null as Design | null];
    const subject = k.channel === 'email' ? (dto.subject ?? '') : '';
    if (k.channel === 'sms') {
      if (body.length > SMS_MAX) problems.push(`Keep an SMS under ${SMS_MAX} characters.`);
    } else {
      if (!subject) problems.push('Write a subject.');
      if (dto.design) {
        design = JSON.parse(JSON.stringify(dto.design)) as Design;
        if (design.blocks.some((b) => b.type === 'button' && !b.link)) problems.push('A button needs a link.');
        if (design.blocks.some((b) => b.type === 'picture' && !b.url)) problems.push('A picture needs an address.');
        body = toHtml(design);
      }
      const links = fields.filter((f) => f.type === 'link').map((f) => f.key);
      const clean = cleanHtml(body, { links, inside: [...links, ...fields.filter((f) => !f.type).map((f) => f.key)] });
      [body, removed] = [clean.html, clean.removed];
      if (design && removed.length) problems.push(removed.some((r) => r.startsWith('an address')) ? 'A link or picture has an address that can\'t be used. It starts with https://.' : `This can't be used: ${removed.join(', ')}.`);
      if (body.length > 90_000) problems.push('This is too long for an email.');
    }
    if (!body.trim() || TO_WRITE.some((x) => body.includes(x))) problems.push('Write the message.');
    const known = new Set([...fields.map((f) => f.key), 'brandColour', 'onBrand']);
    const strange = [...new Set([...`${subject} ${body}`.matchAll(FIELD)].map((m) => m[2]))].filter((x) => !known.has(x));
    if (strange.length) problems.push(`Atlas doesn't know ${strange.map((x) => `{{${x}}}`).join(', ')}.`);
    // A field in a subject that is HTML would come out empty.
    const html = fields.filter((f) => f.type === 'html' && new RegExp(`\\{\\{\\s*${f.key}\\s*\\}\\}`).test(subject));
    if (html.length) problems.push(`${html[0].label} can't be in the subject.`);
    problems.push(...lacking(k, { subject, body }).map(missing));
    return { subject, body, design, removed, problems };
  }

  private async record(w: Whose, action: string, t: MessageTemplate) {
    await this.audit.record({ tenantId: w.atlas ? null : w.ws, actorUserId: w.user.userId, action, entityType: 'message_template', entityId: t.id, details: { name: t.name, message: kindOf(t.kind, w.atlas)?.name } });
  }

  /** What customers read is worth a second pair of eyes: somebody could write another bank account into it. */
  private async tellOwners(w: Whose, k: Kind, name: string | null, what: string) {
    if (w.atlas || !['Clients', 'Receivers'].includes(k.area)) return;
    const [who] = await this.db.query(`SELECT full_name AS name FROM users WHERE id = $1`, [w.user.userId]);
    await this.notices.tell(w.ws, (await ownersOf(this.db, w.ws)).filter((x) => x !== w.user.userId), {
      title: `"${k.name}" to ${k.area.toLowerCase()} ${what === 'changed' ? 'was changed' : what}`, detail: `${name ? `Template: ${name}. ` : ''}By ${who?.name ?? 'somebody from Atlas'}.`, href: `/templates/${k.key}`, email: true,
    });
  }
}

const missing = (f: { key: string; label: string }) => `It must have {{${f.key}}} in it (${f.label.toLowerCase()}).`;

const MOMENT_NAMES: Record<string, string> = { ready: 'Are you ready?', on_the_way: 'On the way', delayed: 'Later than expected', nearby: 'Almost there', delivered: 'Delivered', failed: 'Could not deliver' };
const BY: Record<string, string> = { email: 'email', sms: 'SMS', whatsapp: 'WhatsApp' };

/** How the names of messages read in a shop that delivers its own goods. */
export const shopWords = (t: string) => t.replace('The client; the receiver when you tell receivers directly', 'Your customer').replace('When you tell receivers directly: the', 'The').replace(' For a client the message also has the delivery code.', '')
  .replace(/client or receiver/g, 'customer').replace(/\b(R|r)eceiver/g, (_, r) => (r === 'R' ? 'Customer' : 'customer'));

const CODES = ['sms.code', 'sms.no_code', 'client.code', 'client.no_code', 'sms.client_code', 'sms.client_no_code'];
/** Why a message never goes out with the business's settings as they are; null = it goes out when its moment comes. */
export function offBecause(key: string, rules: Pick<OperationalSettings, 'tellReceivers' | 'customerUpdates' | 'customerUpdatesBy' | 'customerUpdatesWhen' | 'customerUpdatesEvery' | 'proofOfDeliveryRequired' | 'proofMethod' | 'deliveryCode'> | null): string | null {
  if (!rules) return null;
  const update = /^(update|sms)\.(ready|on_the_way|where_now|delayed|nearby|delivered|failed)$/.exec(key);
  const code = rules.deliveryCode || (rules.proofOfDeliveryRequired && (rules.proofMethod === 'code' || rules.proofMethod === 'both')), client = toldTo(rules) === 'client';
  if (update) {
    const by = update[1] === 'update' ? 'email' : 'sms';
    // It has the client's code on it, so it goes out whatever is turned off.
    const always = update[2] === 'on_the_way' && client && code;
    if (!rules.customerUpdates && !always) return 'Messages about deliveries are off. Turn them on in Settings.';
    if (!rules.customerUpdatesBy.includes(by)) return client && by === 'sms' ? 'Goes only to clients without an email address. Change it in Settings.' : `Messages about deliveries go by ${rules.customerUpdatesBy.map((w) => BY[w]).join(' and ')}, not ${BY[by]}. Change it in Settings.`;
    if (update[2] === 'where_now') return rules.customerUpdatesEvery ? null : 'Nobody is told every so many minutes where it is. Turn it on in Settings.';
    if (!always && !(rules.customerUpdatesWhen ?? []).includes(update[2] as never)) return `"${MOMENT_NAMES[update[2]]}" is not one of the moments you tell people about. Add it in Settings.`;
    return null;
  }
  if (CODES.includes(key) && !code) return 'Deliveries do not ask for a code. Change it in Settings.';
  if (['sms.code', 'sms.no_code', 'sms.tracking'].includes(key) && client) return 'You tell clients, not receivers. Turn on "Tell receivers directly" in Settings.';
  if (['client.code', 'client.no_code', 'sms.client_code', 'sms.client_no_code', 'sms.client_page'].includes(key) && !client) return 'You tell receivers directly. Change it in Settings.';
  return null;
}
