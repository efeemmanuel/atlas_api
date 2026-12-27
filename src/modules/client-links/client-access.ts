/**
 * ClientAccessService: who may open a client's page.
 *   link / renew / close   the office gives the page of today, ends every address and sign-in, or cuts the client off
 *   owner                  whose page an address is, and what it opens: `open` (the 24 hours of a day), `signed` (with the code)
 *   askCode / enter        their phone number, then a code by email, or by SMS when they have no email. No password.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt, timingSafeEqual } from 'crypto';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { MessagingService } from '../integrations/senders.service';
import { Partner, PartnerStatus } from '../partners/entities/partner.entity';
import type { OperationalSettings } from '../settings/entities/organisation-settings.entity';
import { SettingsService } from '../settings/settings.service';
import { mail, text } from '../templates/mail';
import { linkColumns, linkHash, newLinkKey } from '../../common/link-key';
import { clientDay } from './client-day';
import { ClientDay, ClientLink, ClientSession } from './client-link.entity';
import { ClientLinkErrors } from './client-links.errors';

const TOKEN = /^[\w-]{32}$/;
const CODE_MINUTES = 10, MAX_TRIES = 5, MAX_AN_HOUR = 5, AGAIN_SECONDS = 60, SIGNED_DAYS = 30;
/** One browser can be signed in with several businesses. */
const MOST_SESSIONS = 5;

export interface Owner {
  linkId: string; tenantId: string; partnerId: string; name: string; clientPhone: string | null; clientEmail: string | null; branchId: string | null; today: string; country: string;
  business: string; logoUrl: string | null; brandColor: string | null; phone: string | null; email: string | null; timezone: string; currency: string; settings: Partial<OperationalSettings>;
  signed: boolean; open: boolean; openUntil: Date | null;
}

@Injectable()
export class ClientAccessService {
  private readonly logger = new Logger(ClientAccessService.name);
  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
    private readonly settings: SettingsService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
  ) {}

  // ============================================================= the office gives it

  /** Today's address: opens without signing in for 24 hours. Giving it also lets a client in again who was cut off. */
  async link(user: AuthUser, partnerId: string) {
    const c = await this.client(user.tenantId, partnerId), links = this.db.getRepository(ClientLink);
    const made = await links.createQueryBuilder().insert().values({ tenantId: user.tenantId, partnerId, ...linkColumns() }).orIgnore().returning('id').execute();
    const { affected: opened } = await links.createQueryBuilder().update().set({ closedAt: null }).where('tenant_id = :t AND partner_id = :p AND closed_at IS NOT NULL', { t: user.tenantId, p: partnerId }).execute();
    if (made.raw.length || opened) await this.record(user, 'client_link.made', partnerId, c.name);
    const { url, openUntil } = await clientDay(this.db, this.web(), user.tenantId, partnerId);
    return { url: url!, openUntil };
  }

  /** Every address and every sign-in they had stops working at once. */
  async renew(user: AuthUser, partnerId: string) {
    const c = await this.client(user.tenantId, partnerId);
    await this.end(user.tenantId, partnerId, { ...linkColumns(), closedAt: null });
    await this.record(user, 'client_link.renewed', partnerId, c.name);
    return this.link(user, partnerId);
  }

  /** Cut off: messages about their deliveries still go out, with a page that only shows that one delivery. */
  async close(user: AuthUser, partnerId: string) {
    const c = await this.db.getRepository(Partner).findOneBy({ tenantId: user.tenantId, id: partnerId });
    if (!c) throw ClientLinkErrors.clientNotFound();
    // Also for one who never had a page: the next message must not make it.
    await this.db.getRepository(ClientLink).createQueryBuilder().insert().values({ tenantId: user.tenantId, partnerId, ...linkColumns() }).orIgnore().execute();
    await this.end(user.tenantId, partnerId, { ...linkColumns(), closedAt: new Date() });
    await this.record(user, 'client_link.closed', partnerId, c.name);
    return { closed: true };
  }

  private end(tenantId: string, partnerId: string, now: Pick<ClientLink, 'token' | 'tokenHash' | 'closedAt'>) {
    return this.db.transaction(async (m) => {
      await m.update(ClientLink, { tenantId, partnerId }, { ...now, codeHash: null });
      await m.delete(ClientDay, { tenantId, partnerId });
      await m.delete(ClientSession, { tenantId, partnerId });
    });
  }
  private async client(tenantId: string, id: string) {
    const c = await this.db.getRepository(Partner).findOneBy({ tenantId, id, status: PartnerStatus.ACTIVE });
    if (!c) throw ClientLinkErrors.clientNotFound();
    return c;
  }
  private record(user: AuthUser, action: string, entityId: string, name: string) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'partner', entityId, details: { name } });
  }
  private web = () => (this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001').replace(/\/$/, '');

  // ============================================================= whoever opens it

  async owner(token: string, sessions?: string): Promise<Owner> {
    const hashes = (sessions ?? '').split('.').filter((x) => TOKEN.test(x)).slice(0, MOST_SESSIONS).map(sha256);
    const [x] = TOKEN.test(token)
      ? await this.db.query(
          `SELECT l.id AS "linkId", l.tenant_id AS "tenantId", l.partner_id AS "partnerId", c.name, c.phone AS "clientPhone", c.email AS "clientEmail", coalesce(b.id, m.id) AS "branchId", (now() AT TIME ZONE o.timezone)::date::text AS today, o.country, coalesce(o.trading_name, '') AS business,
                  o.logo_url AS "logoUrl", o.brand_color AS "brandColor", o.contact_phone AS phone, o.contact_email AS email, o.timezone, o.currency, o.settings,
                  d.open_until AS "openUntil", coalesce(d.open_until > now(), false) AS open,
                  EXISTS (SELECT 1 FROM client_sessions z WHERE z.partner_id = l.partner_id AND z.tenant_id = l.tenant_id AND z.token_hash = ANY($2) AND z.ends_at > now()) AS signed
             FROM client_links l LEFT JOIN client_days d ON d.partner_id = l.partner_id AND d.tenant_id = l.tenant_id AND d.token_hash = $1
             JOIN partners c ON c.id = l.partner_id AND c.tenant_id = l.tenant_id AND c.status = 'active'
             JOIN tenants t ON t.id = l.tenant_id AND t.status <> 'suspended' JOIN organisation_settings o ON o.tenant_id = l.tenant_id
             LEFT JOIN branches b ON b.id = c.branch_id AND b.tenant_id = l.tenant_id AND b.status = 'active'
             LEFT JOIN LATERAL (SELECT id FROM branches WHERE tenant_id = l.tenant_id AND status = 'active' ORDER BY is_default DESC, created_at LIMIT 1) m ON true
            WHERE l.closed_at IS NULL AND coalesce((o.settings->>'clientPages')::boolean, true) AND l.partner_id IN (SELECT partner_id FROM client_links WHERE token_hash = $1 UNION ALL SELECT partner_id FROM client_days WHERE token_hash = $1)`, [linkHash(token), hashes])
      : [];
    if (!x) throw ClientLinkErrors.closed();
    return x;
  }
  /** The same, for everything but the page itself: that one asks them to sign in. */
  async let(token: string, sessions?: string) {
    const o = await this.owner(token, sessions);
    if (!o.signed && !o.open) throw ClientLinkErrors.signIn();
    return o;
  }

  /** The answer is the same for a wrong number, so nobody can try out whose page it is. */
  async askCode(token: string, phone: string) {
    const o = await this.owner(token), said = { minutes: CODE_MINUTES, againIn: AGAIN_SECONDS };
    if (this.settings.normalisePhone(phone, o.country) !== o.clientPhone || !o.clientPhone) return said;
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    // One of two clicks at once, not again within a minute, and at most so many an hour.
    const [, n] = await this.db.query(
      `UPDATE client_links SET code_hash = $2, code_ends_at = now() + $3 * interval '1 minute', code_tries = 0, code_sent_at = now(), updated_at = now(),
              codes_sent = CASE WHEN codes_from > now() - interval '1 hour' THEN codes_sent + 1 ELSE 1 END, codes_from = CASE WHEN codes_from > now() - interval '1 hour' THEN codes_from ELSE now() END
        WHERE id = $1 AND (code_sent_at IS NULL OR code_sent_at < now() - $4 * interval '1 second') AND (codes_from IS NULL OR codes_from <= now() - interval '1 hour' OR codes_sent < $5)`,
      [o.linkId, this.hash(o.linkId, code), CODE_MINUTES, AGAIN_SECONDS, MAX_AN_HOUR]);
    if (n && !(await this.sendCode(o, code))) throw ClientLinkErrors.codeNotSent(o.business);
    return said;
  }

  private async sendCode(o: Owner, code: string) {
    const values = { customer: o.name, code, minutes: CODE_MINUTES };
    if (o.clientEmail) {
      const m = await mail(this.db, o.tenantId, 'client.sign_in', values);
      if ((await this.messaging.email(o.tenantId, o.clientEmail, m.subject, m.html).catch(() => ({ sent: false }))).sent) return true;
    }
    if ((await this.messaging.sms(o.tenantId, o.clientPhone!, await text(this.db, o.tenantId, 'sms.client_sign_in', values)).catch(() => ({ sent: false }))).sent) return true;
    if (this.config.get('NODE_ENV') === 'production') return false;
    this.logger.warn(`[DEV ONLY] Sign-in code for the client ${o.name}: ${code}`);
    return true;
  }

  async enter(token: string, code: string) {
    const o = await this.owner(token);
    // The try is counted before the code is looked at, so many at once can't get more than five.
    const { raw } = await this.db.getRepository(ClientLink).createQueryBuilder().update().set({ codeTries: () => 'code_tries + 1' })
      .where('id = :id AND code_hash IS NOT NULL AND code_tries < :max AND code_ends_at > now()', { id: o.linkId, max: MAX_TRIES }).returning('code_hash, code_tries').execute();
    if (!raw.length) throw ClientLinkErrors.codeOver();
    const { code_hash: hash, code_tries: tries } = raw[0] as { code_hash: string; code_tries: number };
    if (!timingSafeEqual(Buffer.from(hash), Buffer.from(this.hash(o.linkId, code)))) throw tries >= MAX_TRIES ? ClientLinkErrors.codeOver() : ClientLinkErrors.codeWrong(MAX_TRIES - tries);
    const session = newLinkKey();
    const page = await this.db.transaction(async (m) => {
      // Used once.
      const { affected } = await m.update(ClientLink, { id: o.linkId, codeHash: hash }, { codeHash: null, codesSent: 0 });
      if (!affected) throw ClientLinkErrors.codeOver();
      await m.save(m.create(ClientSession, { tenantId: o.tenantId, partnerId: o.partnerId, tokenHash: sha256(session), endsAt: new Date(Date.now() + SIGNED_DAYS * 86_400_000) }));
      return (await m.findOneByOrFail(ClientLink, { id: o.linkId })).token ?? token;
    });
    await this.audit.record({ tenantId: o.tenantId, actorUserId: null, action: 'client_link.signed_in', entityType: 'partner', entityId: o.partnerId, details: { name: o.name } });
    /** `page`: the address that stays theirs. */
    return { session, days: SIGNED_DAYS, page };
  }

  async leave(token: string, sessions?: string) {
    const o = await this.owner(token), hashes = (sessions ?? '').split('.').filter((x) => TOKEN.test(x)).map(sha256);
    await this.db.query('DELETE FROM client_sessions WHERE tenant_id = $1 AND partner_id = $2 AND token_hash = ANY($3)', [o.tenantId, o.partnerId, hashes]);
    return { left: true };
  }

  /** Old addresses still ask who somebody is; after three months they are gone. */
  async tidy() {
    await this.db.query(`DELETE FROM client_sessions WHERE ends_at < now()`);
    await this.db.query(`DELETE FROM client_days WHERE open_until < now() - interval '90 days'`);
  }

  private hash(linkId: string, code: string) {
    return createHmac('sha256', this.config.get<string>('JWT_ACCESS_SECRET') || 'dev').update(`client-sign-in:${linkId}:${code}`).digest('hex');
  }
}
const sha256 = linkHash;
