/**
 * The second step at sign-in: after the right password, a 6-digit code. A stolen password alone opens nothing.
 *
 *   who       owners and whoever handles money or gives people access; everybody when the business asks for it (Settings); whoever has the app on
 *   the code  by email, or from an authenticator app for those who set one up (then never by email)
 *   where     not again for 30 days on a phone or computer they said to remember
 *   pass()       before a sign-in: fine, or an error that says which code is needed
 *   signedIn()   after it: notes the phone or computer, and tells the person when it is a new one
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, randomBytes, randomInt } from 'crypto';
import { DataSource, IsNull, Not } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { ownersOf } from '../access/holders';
import { MessagingService } from '../integrations/senders.service';
import { ATLAS } from '../notices/notice.entity';
import { NoticesService } from '../notices/notices.service';
import { matchTotp, newTotpSecret, seal, unseal } from '../platform/totp';
import { mail } from '../templates/mail';
import { AuthErrors } from './auth.errors';
import { KnownDevice } from './entities/known-device.entity';
import { SignInCode } from './entities/sign-in-code.entity';
import { User } from './entities/user.entity';

const REMEMBER_DAYS = 30, CODE_MINUTES = 10, AGAIN_SECONDS = 60, MAX_AN_HOUR = 6;
/** Who holds one of these can move money, change who may do what, or point Atlas somewhere else. */
export const SECOND_STEP_FOR = ['invoices.manage', 'cash.receive', 'cash.confirm', 'cash.payout', 'money.correct', 'employees.manage', 'roles.manage', 'settings.manage', 'integrations.manage', 'billing.manage'];

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
/** ama***@example.com: enough to know which mailbox to open. */
const masked = (email: string) => email.replace(/^(.{1,3})[^@]*/, '$1***');

/** What a sign-in brings along. `device` is the key this phone or computer got last time. */
export interface Step { code?: string; remember?: boolean; device?: string; deviceName?: string }
interface Passed { known: KnownDevice | null; trust: boolean; asked: boolean }

@Injectable()
export class SecondStepService {
  private readonly logger = new Logger(SecondStepService.name);

  constructor(
    private readonly db: DataSource,
    private readonly messaging: MessagingService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  /**
   * May this phone or computer sign in while the account is locked? Only one they used before that would be asked no code anyway
   * (remembered, or the person needs none), so a lock never opens the way to guessing codes.
   */
  async passesLock(user: { id: string; tenantId: string }, device?: string): Promise<boolean> {
    if (!device) return false;
    const known = await this.db.getRepository(KnownDevice).findOneBy({ keyHash: sha256(device), userId: user.id });
    if (!known) return false;
    if (known.trustedUntil && known.trustedUntil > new Date()) return true;
    return !(await this.app(user.id)).on && !(await this.needed(user));
  }

  async needed(user: { id: string; tenantId: string }): Promise<boolean> {
    const [x] = await this.db.query(
      `SELECT coalesce((SELECT (settings->>'codeForAll')::boolean FROM organisation_settings WHERE tenant_id = $1), false) OR EXISTS (
         SELECT 1 FROM role_assignments a JOIN roles r ON r.id = a.role_id WHERE a.tenant_id = $1 AND a.user_id = $2 AND (r.is_system OR r.permissions ?| $3::text[])) AS yes`,
      [user.tenantId, user.id, SECOND_STEP_FOR]);
    return x.yes;
  }

  /** The password was right. `uncount` gives back the try it took, when the code still has to come. */
  async pass(user: User, s: Step, uncount: () => Promise<unknown>): Promise<Passed> {
    const known = s.device ? await this.db.getRepository(KnownDevice).findOneBy({ keyHash: sha256(s.device), userId: user.id }) : null;
    if (known?.trustedUntil && known.trustedUntil > new Date()) return { known, trust: false, asked: true };
    const app = await this.app(user.id);
    if (!app.on && !(await this.needed(user))) return { known, trust: false, asked: false };
    if (!s.code) {
      await uncount();
      if (app.on) throw AuthErrors.codeFromApp();
      await this.send(user);
      throw AuthErrors.codeByEmail(masked(user.email));
    }
    if (!(app.on ? await this.appCode(user.id, app, s.code) : await this.emailCode(user.id, s.code))) {
      await this.audit.record({ tenantId: user.tenantId, actorUserId: user.id, action: 'auth.code_wrong' });
      throw AuthErrors.codeWrong();
    }
    return { known, trust: !!s.remember, asked: true };
  }

  /** `proven`: they just opened a link or typed a code from their email, so that was the second step. Gives a new device its key. */
  async signedIn(user: User, p: Passed, name = '', ip?: string): Promise<{ deviceId: string; device?: string }> {
    const repo = this.db.getRepository(KnownDevice), now = new Date();
    const change = { name: name.slice(0, 60) || p.known?.name || 'A phone or computer', lastSeenAt: now, ...(p.trust && { trustedUntil: new Date(now.getTime() + REMEMBER_DAYS * 86_400_000) }) };
    if (p.known) {
      await repo.update(p.known.id, change);
      return { deviceId: p.known.id };
    }
    const first = !(await repo.existsBy({ userId: user.id }));
    const device = randomBytes(32).toString('base64url');
    const { id } = await repo.save(repo.create({ tenantId: user.tenantId, userId: user.id, keyHash: sha256(device), trustedUntil: null, ...change }));
    if (p.asked && !first) {
      await this.audit.record({ tenantId: user.tenantId, actorUserId: user.id, action: 'auth.new_device', details: { name: change.name }, ip });
      await this.notices.tell(user.tenantId, [user.id], { title: 'New sign-in to your account', detail: `${change.name}. If that wasn't you, choose a new password now: it signs everybody else out.`, href: '/account', email: true });
      await this.notices.tell(user.tenantId, (await ownersOf(this.db, user.tenantId)).filter((x) => x !== user.id), { title: `${user.fullName} signed in on a new phone or computer`, detail: change.name, href: `/employees/${user.id}` });
    }
    return { deviceId: id, device };
  }

  // ----------------------------------------------------------------- the code
  private hash(userId: string, code: string) {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_ACCESS_SECRET')).update(`sign-in:${userId}:${code}`).digest('hex');
  }

  private async send(user: User) {
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    // One of two clicks at once, not again within a minute (the last one still works), and at most so many an hour.
    const [made] = await this.db.query(
      `INSERT INTO sign_in_codes AS c (user_id, tenant_id, code_hash, ends_at, sent_at, sent, sent_from) VALUES ($1, $2, $3, now() + $4 * interval '1 minute', now(), 1, now())
       ON CONFLICT (user_id) DO UPDATE SET code_hash = excluded.code_hash, ends_at = excluded.ends_at, sent_at = now(),
         sent = CASE WHEN c.sent_from > now() - interval '1 hour' THEN c.sent + 1 ELSE 1 END, sent_from = CASE WHEN c.sent_from > now() - interval '1 hour' THEN c.sent_from ELSE now() END
       WHERE (c.code_hash IS NULL OR c.sent_at < now() - $5 * interval '1 second') AND (c.sent < $6 OR c.sent_from <= now() - interval '1 hour') RETURNING 1`,
      [user.id, user.tenantId, this.hash(user.id, code), CODE_MINUTES, AGAIN_SECONDS, MAX_AN_HOUR]);
    if (!made) {
      if (await this.db.getRepository(SignInCode).createQueryBuilder().where('user_id = :id AND code_hash IS NOT NULL AND ends_at > now()', { id: user.id }).getExists()) return;
      throw AuthErrors.codeTooOften();
    }
    // Never through a job: a code doesn't belong in a table. A business whose own email service broke must still get in to repair it, so then Atlas's.
    for (const from of [user.tenantId, ATLAS]) {
      const { subject, html } = await mail(this.db, user.tenantId, 'sign_in_code', { name: user.fullName, code, minutes: CODE_MINUTES });
      if ((await this.messaging.email(from, user.email, subject, html).catch(() => ({ sent: false }))).sent) return;
    }
    if (this.config.get('NODE_ENV') !== 'production') return void this.logger.warn(`[DEV ONLY] Sign-in code for ${user.email}: ${code}`);
    await this.db.getRepository(SignInCode).delete({ userId: user.id });
    throw AuthErrors.codeNotSent();
  }

  /** Right once: used, it is gone. */
  private async emailCode(userId: string, code: string): Promise<boolean> {
    const [, n] = await this.db.query('UPDATE sign_in_codes SET code_hash = NULL WHERE user_id = $1 AND code_hash = $2 AND ends_at > now()', [userId, this.hash(userId, code)]);
    return n === 1;
  }

  // ------------------------------------------------------ the authenticator app
  private key() {
    return this.config.getOrThrow<string>('JWT_ACCESS_SECRET');
  }
  private async app(userId: string): Promise<{ secret: string | null; on: Date | null; last: number }> {
    const [x] = await this.db.query('SELECT app_secret AS secret, app_on_at AS "on", app_last_step AS last FROM users WHERE id = $1', [userId]);
    return x ?? { secret: null, on: null, last: 0 };
  }
  private async appCode(userId: string, app: { secret: string | null; last: number }, code: string): Promise<boolean> {
    const step = app.secret ? matchTotp(unseal(app.secret, this.key()), code, app.last) : null;
    if (step === null) return false;
    // The WHERE makes a code single-use even if it is sent twice at once.
    const [, n] = await this.db.query('UPDATE users SET app_last_step = $2 WHERE id = $1 AND app_last_step < $2', [userId, step]);
    return n === 1;
  }

  /** A new key for the app. It counts only once a code from it was typed (appOn). */
  async appStart(user: User) {
    if ((await this.app(user.id)).on) throw AuthErrors.appIsOn();
    const key = newTotpSecret();
    await this.db.getRepository(User).update({ id: user.id, appOnAt: IsNull() }, { appSecret: seal(key, this.key()), appLastStep: 0 });
    return { key, link: `otpauth://totp/${encodeURIComponent(`Atlas:${user.email}`)}?secret=${key}&issuer=Atlas` };
  }
  async appOn(user: User, code: string) {
    const app = await this.app(user.id);
    if (app.on) throw AuthErrors.appIsOn();
    if (!(await this.appCode(user.id, app, code))) throw AuthErrors.codeWrong();
    await this.db.getRepository(User).update(user.id, { appOnAt: new Date() });
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.id, action: 'auth.app_on', entityType: 'user', entityId: user.id, details: { name: user.fullName } });
  }
  /** By the person, or for somebody who lost their phone. The code then comes by email again, so this alone opens nothing. */
  async appOff(user: User, by: string) {
    const { affected } = await this.db.getRepository(User).update({ id: user.id, tenantId: user.tenantId, appOnAt: Not(IsNull()) }, { appSecret: null, appOnAt: null, appLastStep: 0 });
    if (!affected) return;
    await this.audit.record({ tenantId: user.tenantId, actorUserId: by, action: 'auth.app_off', entityType: 'user', entityId: user.id, details: { name: user.fullName } });
    if (by !== user.id) await this.notices.tell(user.tenantId, [user.id], { title: 'Your authenticator app was taken off', detail: 'Your sign-in code comes by email again. Not asked for? Tell the owner of your business.', href: '/account', email: true });
  }

  // ------------------------------------------------------------ phones and computers
  /** Everything about signing in on somebody's own page. */
  async mine(user: User, deviceId?: string) {
    const rows = await this.db.getRepository(KnownDevice).find({ where: { userId: user.id }, order: { lastSeenAt: 'DESC' }, take: 50 });
    return {
      app: !!(await this.app(user.id)).on, needed: await this.needed(user),
      devices: rows.map((d) => ({ id: d.id, name: d.name, lastSeenAt: d.lastSeenAt, trustedUntil: d.trustedUntil && d.trustedUntil > new Date() ? d.trustedUntil : null, here: d.id === deviceId })),
    };
  }
  /** One, or (without an id) every other than this one. */
  async forget(user: User, here: string | undefined, id?: string) {
    const gone = await this.db.query(`DELETE FROM known_devices WHERE user_id = $1 AND ${id ? 'id = $2' : 'id IS DISTINCT FROM $2'} RETURNING id`, [user.id, id ?? here ?? null]);
    const ids = gone[0].map((x: { id: string }) => x.id);
    await this.endTokens(user.id, id ? 'device_id = $2' : 'device_id IS DISTINCT FROM $2', id ?? here ?? null);
    if (ids.length) await this.audit.record({ tenantId: user.tenantId, actorUserId: user.id, action: 'auth.device_removed', details: { count: ids.length } });
  }
  /**
   * Ended, and unknown from now on: a renewal with a known but ended one counts as stolen and signs the person out everywhere (AuthService.refresh).
   * The rows stay, because they say when a business was last at work.
   */
  private endTokens(userId: string, which: string, value: string | null) {
    return this.db.query(`UPDATE refresh_tokens SET revoked_at = coalesce(revoked_at, now()), token_hash = encode(sha256((id::text || random()::text)::bytea), 'hex') WHERE user_id = $1 AND ${which}`, [userId, value]);
  }
  /** After a new password: nothing is remembered, and no old phone can renew. */
  async forgetAll(userId: string) {
    await this.endTokens(userId, '$2::uuid IS NULL', null);
    await this.db.getRepository(KnownDevice).delete({ userId });
  }
  async seen(deviceId: string) {
    await this.db.getRepository(KnownDevice).update(deviceId, { lastSeenAt: new Date() });
  }
  async tidy() {
    await this.db.query(`DELETE FROM known_devices WHERE last_seen_at < now() - interval '40 days'`);
    await this.db.query(`DELETE FROM sign_in_codes WHERE ends_at < now() - interval '1 day'`);
  }
}
