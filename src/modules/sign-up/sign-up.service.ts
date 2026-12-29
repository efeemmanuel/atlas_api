/**
 * SignUpService: a company joins by itself.
 *
 *   start     what they typed is kept, and a 6-digit code goes to their email
 *   again     another code (once a minute, five in all)
 *   confirm   the right code makes the business and signs its owner in; or it waits, when the Atlas team approves first
 *
 * Nothing of a business exists before the right code. An email that already has an account gets a message that says so, and the
 * page answers exactly the same, so nobody can find out who uses Atlas.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt, timingSafeEqual } from 'crypto';
import { DataSource, EntityManager, IsNull, LessThan, Not } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AuthService } from '../auth/auth.service';
import { User } from '../auth/entities/user.entity';
import { addDays, todayIn } from '../billing/days';
import { BillingService } from '../billing/billing.service';
import { agree, ConsentErrors, wordsNow } from '../consent/consent';
import { MessagingService } from '../integrations/senders.service';
import { ATLAS } from '../notices/notice.entity';
import { NoticesService } from '../notices/notices.service';
import { Plan, CatalogStatus } from '../platform/entities/plan.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { platformAccess } from '../platform/platform-access';
import { PlatformErrors } from '../platform/platform.errors';
import { PlatformTenantsService } from '../platform/platform-tenants.service';
import { SettingsService } from '../settings/settings.service';
import { mail } from '../templates/mail';
import { SignUpSettingsDto, StartSignUpDto } from './sign-up.dto';
import { SignUp, SignUpSettings } from './sign-up.entity';
import { SignUpErrors } from './sign-up.errors';

export const CODE_MINUTES = 10;
export const MAX_TRIES = 5;
export const MAX_SENDS = 5;
export const AGAIN_SECONDS = 60;
/** In an hour from one internet address. Generous: a whole mobile network can share one. */
const MAX_PER_ADDRESS = 20;
const HOUR = 3_600_000;
/** Where the first companies are; they change it under Settings. */
const COUNTRY = 'NG';

@Injectable()
export class SignUpService {
  private readonly logger = new Logger(SignUpService.name);

  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
    private readonly auth: AuthService,
    private readonly tenants: PlatformTenantsService,
    private readonly settingsOf: SettingsService,
    private readonly billing: BillingService,
    private readonly messaging: MessagingService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================ the page

  /** What the page needs before anybody types: is it open, how long is the trial, and the terms (null when none are in use). */
  async page() {
    const [s, b, terms] = await Promise.all([this.settings(), this.billing.settings(), wordsNow(this.db, 'terms')]);
    return { open: s.open, trialDays: b.trialDays, terms };
  }

  async start(dto: StartSignUpDto, ip?: string) {
    if (!(await this.settings()).open) throw SignUpErrors.closed();
    const phone = dto.phone ? this.settingsOf.normalisePhone(dto.phone, COUNTRY) : null;
    const terms = await wordsNow(this.db, 'terms');
    if (terms && dto.termsVersion === undefined) throw ConsentErrors.needed(terms.title);
    if (terms && dto.termsVersion !== terms.version) throw ConsentErrors.changed();

    const repo = this.db.getRepository(SignUp);
    const [lately] = await this.db.query(
      `SELECT count(*) FILTER (WHERE ip = $1)::int AS here, coalesce(sum(sends) FILTER (WHERE email = $2), 0)::int AS sent FROM sign_ups WHERE created_at > now() - interval '1 hour' AND (ip = $1 OR email = $2)`,
      [ip ?? null, dto.email],
    );
    if (lately.here >= MAX_PER_ADDRESS || lately.sent >= MAX_SENDS) throw SignUpErrors.tooMany();

    const taken = await this.db.getRepository(User).existsBy({ email: dto.email });
    const row = await repo.save(repo.create({
      businessName: dto.businessName, delivers: dto.delivers ?? 'others', fullName: dto.fullName, email: dto.email, phone, passwordHash: await this.auth.hashPassword(dto.password),
      termsVersion: terms ? terms.version : null, codeHash: null, codeEndsAt: new Date(), sentAt: new Date(), ip: ip?.slice(0, 64) ?? null,
    }));
    await this.send(row, taken);
    return { id: row.id, email: row.email, minutes: CODE_MINUTES, againIn: AGAIN_SECONDS };
  }

  async again(id: string) {
    const row = await this.open(id);
    const wait = Math.ceil((+row.sentAt + AGAIN_SECONDS * 1000 - Date.now()) / 1000);
    if (wait > 0) throw SignUpErrors.wait(wait);
    // Counted before it is sent, and only by one of two clicks at once.
    const { affected } = await this.db.getRepository(SignUp).update({ id, sentAt: row.sentAt, sends: LessThan(MAX_SENDS) }, { sentAt: new Date(), sends: () => 'sends + 1' });
    if (!affected) throw SignUpErrors.tooMany();
    await this.send(row, await this.db.getRepository(User).existsBy({ email: row.email }));
    return { id, email: row.email, minutes: CODE_MINUTES, againIn: AGAIN_SECONDS };
  }

  /** Signs the owner in, or answers { waiting: true } when the Atlas team approves new companies first. */
  async confirm(id: string, code: string, ip?: string, deviceName?: string) {
    const row = await this.open(id);
    // The try is counted before the code is looked at, so many at once can't get more than five.
    const { raw } = await this.db.getRepository(SignUp).createQueryBuilder().update().set({ tries: () => 'tries + 1' })
      .where('id = :id AND tries < :max AND code_ends_at > now() AND confirmed_at IS NULL', { id, max: MAX_TRIES }).returning('tries, code_hash').execute();
    if (!raw.length) throw SignUpErrors.codeOver();
    const { code_hash: codeHash, tries } = raw[0] as { code_hash: string | null; tries: number };
    if (!codeHash || !timingSafeEqual(Buffer.from(codeHash), Buffer.from(this.hash(id, code)))) throw tries >= MAX_TRIES ? SignUpErrors.codeOver() : SignUpErrors.codeWrong(MAX_TRIES - tries);

    if ((await this.settings()).approveFirst) {
      await this.db.transaction(async (m) => {
        const { affected: mine } = await m.update(SignUp, { id, confirmedAt: IsNull() }, { confirmedAt: new Date(), codeHash: null });
        if (!mine) throw SignUpErrors.gone();
        await m.delete(SignUp, { email: row.email, id: Not(id) }); // earlier tries of the same person
      });
      await this.tellTeam(`${row.businessName} wants to join`, `${row.fullName} signed up. Approve or decline it.`, '/platform/tenants/sign-ups', true);
      return { waiting: true as const, email: row.email };
    }
    const { tenant, user } = await this.make(id);
    await this.tellTeam(`${tenant.name} joined`, `${user.fullName} signed up. Its free trial has started.`, `/platform/tenants/${tenant.id}`);
    return this.auth.completeSignIn(user, ip, deviceName);
  }

  // ================================================================ the Atlas team

  async settings(): Promise<SignUpSettings> {
    const repo = this.db.getRepository(SignUpSettings);
    const found = await repo.findOneBy({ id: 1 });
    if (found) return found;
    await repo.createQueryBuilder().insert().values({ id: 1 }).orIgnore().execute();
    return repo.findOneByOrFail({ id: 1 });
  }

  async saveSettings(user: AuthUser, dto: SignUpSettingsDto) {
    const before = await this.settings();
    if (dto.planId) {
      const plan = await this.db.getRepository(Plan).findOneBy({ id: dto.planId });
      if (!plan) throw PlatformErrors.planNotFound();
      if (plan.status === CatalogStatus.RETIRED && plan.id !== before.planId) throw PlatformErrors.retired(plan.name);
    }
    const next = { open: dto.open, approveFirst: dto.approveFirst, planId: dto.planId ?? null, maxQuestions: dto.maxQuestions === undefined ? before.maxQuestions : dto.maxQuestions };
    await this.db.getRepository(SignUpSettings).update({ id: 1 }, next);
    const pick = (s: typeof next) => ({ open: s.open, approveFirst: s.approveFirst, planId: s.planId, maxQuestions: s.maxQuestions });
    await this.audit.record({ actorUserId: user.userId, action: 'platform.sign_up_settings_changed', entityType: 'platform', details: { before: pick(before), after: next } });
    return this.settings();
  }

  /** Companies whose code was right and that wait for a yes. */
  waiting() {
    return this.db.getRepository(SignUp).find({ where: { confirmedAt: Not(IsNull()) }, order: { confirmedAt: 'ASC' }, select: { id: true, businessName: true, delivers: true, fullName: true, email: true, phone: true, confirmedAt: true }, take: 200 });
  }

  async approve(user: AuthUser, id: string) {
    await this.waits(id);
    const { tenant, user: owner } = await this.make(id, true);
    await this.audit.record({ tenantId: tenant.id, actorUserId: user.userId, action: 'platform.sign_up_approved', entityType: 'tenant', entityId: tenant.id, details: { name: tenant.name } });
    const { subject, html } = await mail(this.db, ATLAS, 'atlas.approved', { name: owner.fullName, business: tenant.name, link: `${this.web()}/login` });
    await this.messaging.emailLater(ATLAS, owner.email, subject, html);
    return { id: tenant.id, name: tenant.name };
  }

  async decline(user: AuthUser, id: string) {
    const row = await this.waits(id);
    const { affected } = await this.db.getRepository(SignUp).delete({ id, confirmedAt: Not(IsNull()) });
    if (!affected) throw SignUpErrors.notWaiting();
    await this.audit.record({ actorUserId: user.userId, action: 'platform.sign_up_declined', entityType: 'platform', details: { name: row.businessName } });
    return { message: `${row.businessName} was declined.` };
  }

  // ================================================================ by itself

  /** What was typed but never confirmed goes after a day. */
  async tidy() {
    await this.db.getRepository(SignUp).delete({ confirmedAt: IsNull(), createdAt: LessThan(new Date(Date.now() - 24 * HOUR)) });
  }

  /** A trial that is over: the Atlas team hears it once, to get in touch. Nothing is locked. */
  async trialsOver(): Promise<number> {
    const today = await this.billing.today();
    const over: { id: string }[] = (await this.db.query(
      `UPDATE tenant_setups s SET trial_told_at = now() WHERE s.trial_told_at IS NULL AND s.trial_ends_on <= $1::date
          AND NOT EXISTS (SELECT 1 FROM billing_accounts b WHERE b.tenant_id = s.tenant_id AND b.next_invoice_on IS NOT NULL) RETURNING s.tenant_id AS id`,
      [today],
    ))[0];
    for (const { id } of over) {
      const [t] = await this.db.query(`SELECT name FROM tenants WHERE id = $1 AND status = 'active'`, [id]);
      if (t) await this.tellTeam(`The free trial of ${t.name} is over`, 'Get in touch with them. They can go on working in the meantime.', `/platform/tenants/${id}`, true);
    }
    return over.length;
  }

  // ================================================================ helpers

  /** The business and its owner, in one go, and the try is gone. Two at once can't make two. */
  private async make(id: string, waited = false) {
    const [s, b] = await Promise.all([this.settings(), this.billing.settings()]);
    const plan = s.planId && (await this.db.getRepository(Plan).existsBy({ id: s.planId })) ? s.planId : null;
    const row = await this.db.getRepository(SignUp).findOneBy({ id });
    if (!row) throw SignUpErrors.gone();
    let user!: User;
    const tenant = await this.tenants.make(
      { name: row.businessName, delivers: row.delivers, country: COUNTRY, setup: { planId: plan, limits: plan ? {} : { maxQuestions: s.maxQuestions } }, trialEndsOn: addDays(todayIn(b.timezone), b.trialDays) },
      async (m, tenantId) => {
        const mine = await m.findOne(SignUp, { where: { id, confirmedAt: waited ? Not(IsNull()) : IsNull() }, lock: { mode: 'pessimistic_write' }, select: { id: true, passwordHash: true } });
        if (!mine) throw SignUpErrors.gone();
        if (await m.existsBy(User, { email: row.email })) throw SignUpErrors.hasAccount(row.email);
        user = await m.save(User, m.create(User, { tenantId, email: row.email, passwordHash: mine.passwordHash, fullName: row.fullName, phone: row.phone, isOwner: true }));
        await this.agreed(m, tenantId, user, row.termsVersion);
        await m.delete(SignUp, { email: row.email });
        return user.id;
      },
    );
    await this.audit.record({ tenantId: tenant.id, actorUserId: user.id, action: 'auth.signed_up', entityType: 'tenant', entityId: tenant.id, details: { name: tenant.name } });
    return { tenant, user };
  }

  /** The yes on the page counts for the words they saw. When those changed since, they are asked again after signing in. */
  private async agreed(m: EntityManager, tenantId: string, user: User, version: number | null) {
    if (version !== null && (await wordsNow(m, 'terms'))?.version === version) await agree(m, { tenantId, userId: user.id, name: user.fullName }, 'terms', version);
  }

  private async send(row: SignUp, taken: boolean) {
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    await this.db.getRepository(SignUp).update({ id: row.id }, { codeHash: taken ? null : this.hash(row.id, code), codeEndsAt: new Date(Date.now() + CODE_MINUTES * 60_000), tries: 0 });
    const { subject, html } = taken
      ? await mail(this.db, ATLAS, 'atlas.have_account', { name: row.fullName, link: `${this.web()}/login` })
      : await mail(this.db, ATLAS, 'atlas.code', { name: row.fullName, code, minutes: CODE_MINUTES });
    // Never through a job: a code doesn't belong in a table.
    const r = await this.messaging.email(ATLAS, row.email, subject, html);
    if (r.sent) return;
    if (this.config.get('NODE_ENV') === 'production') throw SignUpErrors.notSent();
    if (!taken) this.logger.warn(`[DEV ONLY] Sign-up code for ${row.email}: ${code}`);
  }

  private async open(id: string): Promise<SignUp> {
    const row = await this.db.getRepository(SignUp).findOneBy({ id, confirmedAt: IsNull() });
    if (!row) throw SignUpErrors.gone();
    return row;
  }

  private async waits(id: string): Promise<SignUp> {
    const row = await this.db.getRepository(SignUp).findOneBy({ id, confirmedAt: Not(IsNull()) });
    if (!row) throw SignUpErrors.notWaiting();
    return row;
  }

  /** Whoever of the Atlas team brings in businesses. */
  private async tellTeam(title: string, detail: string, href: string, email = false) {
    const admins = await this.db.getRepository(PlatformAdmin).find({ where: { active: true }, select: { id: true } });
    const may = (await Promise.all(admins.map((a) => platformAccess(this.db.manager, a.id)))).filter((a) => a?.can.includes('businesses.create'));
    await this.notices.tell(ATLAS, may.map((a) => a!.admin.id), { title, detail, href, email });
  }

  private hash = (id: string, code: string) => createHmac('sha256', this.config.getOrThrow<string>('JWT_ACCESS_SECRET')).update(`sign-up:${id}:${code}`).digest('hex');
  private web = () => this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001';
}
