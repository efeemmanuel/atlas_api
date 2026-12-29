/** A company signing up by itself, against a real Postgres: the code, what it gets, who may not find out what, approval and the trial. */
import { HttpException, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { AuditLog } from '../../common/audit/audit-log.entity';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { FormRules } from '../settings/entities/form-rules.entity';
import { openTestDb } from '../../common/testing/test-db';
import { AccessService } from '../access/access.service';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { KnownDevice } from '../auth/entities/known-device.entity';
import { SignInCode } from '../auth/entities/sign-in-code.entity';
import { SecondStepService } from '../auth/second-step.service';
import { AuthService } from '../auth/auth.service';
import { PasswordResetToken } from '../auth/entities/password-reset-token.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { addDays, todayIn } from '../billing/days';
import { BranchesService } from '../branches/branches.service';
import { Branch } from '../branches/entities/branch.entity';
import { Consent, ConsentText } from '../consent/consent.entity';
import { Invitation } from '../employees/entities/invitation.entity';
import { Plan } from '../platform/entities/plan.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { PlatformRole } from '../platform/entities/platform-role.entity';
import { TenantSetup } from '../platform/entities/tenant-setup.entity';
import { PlatformTenantsService } from '../platform/platform-tenants.service';
import { BillingAccount } from '../billing/billing.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { SettingsService } from '../settings/settings.service';
import { MessageTemplate } from '../templates/template.entity';
import { SignUp, SignUpSettings } from './sign-up.entity';
import { SignUpService } from './sign-up.service';

const code = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (x) => x);
  if (!(e instanceof HttpException)) throw e ?? new Error('should have been refused');
  return (e.getResponse() as { code: string }).code;
};

describe('Self sign-up', () => {
  let db: DataSource, signUps: SignUpService, access: AccessService, settings: SettingsService, auth: AuthService;
  let mails: { to: string; subject: string; html: string }[] = [], told: { ids: string[]; title: string }[] = [], mailWorks = true;
  const env: Record<string, unknown> = { BCRYPT_ROUNDS: 4, NODE_ENV: 'test', WEB_APP_URL: 'http://web' };
  let efe: AuthUser;
  const amaka = { businessName: 'Adebayo Dispatch', fullName: 'Amaka Eze', email: 'amaka@adebayo.example.com', phone: '0803 123 4567', password: 'Lagos2026secure' };
  const theCode = () => /^\d{6}/.exec(mails.at(-1)!.subject)![0];
  const wrong = () => (theCode() === '000000' ? '111111' : '000000');
  const later = () => db.query(`UPDATE sign_ups SET sent_at = sent_at - interval '2 minutes'`);
  const count = async (e: Function) => db.getRepository(e as any).count();

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    db = await openTestDb('atlas_test_sign_up', [FormRules, SignUp, SignUpSettings, PlatformAdmin, PlatformRole, Plan, TenantSetup, Tenant, User, RefreshToken, KnownDevice, SignInCode, PasswordResetToken, Role, RoleAssignment, Branch, Invitation, OrganisationSettings, AuditLog, Consent, ConsentText, BillingAccount, MessageTemplate]);
    const r = db.getRepository.bind(db);
    const config = { get: (k: string) => env[k], getOrThrow: () => 'secret-for-tests' } as any;
    const mail = { email: async (_t: string, to: string, subject: string, html: string) => (mailWorks && mails.push({ to, subject, html }), { sent: mailWorks }), emailLater: async (_t: string, to: string, subject: string, html: string) => mails.push({ to, subject, html }) } as any;
    const audit = new AuditService(r(AuditLog));
    settings = new SettingsService(r(OrganisationSettings), r(Tenant), db, audit);
    access = new AccessService(r(Role), r(RoleAssignment), r(User), r(Branch), r(Tenant), audit, r(PlatformAdmin));
    auth = new AuthService(r(User), r(Tenant), r(RefreshToken), r(PasswordResetToken), db, new JwtService({ secret: 'secret-for-tests' }), audit, config, mail, r(PlatformAdmin), new SecondStepService(db, mail, { tell: async () => undefined } as any, audit, config));
    const tenants = new PlatformTenantsService(db, settings, new BranchesService(r(Branch), settings, audit), access, auth, {} as any, audit);
    const billing = { settings: async () => ({ trialDays: 14, timezone: 'Africa/Lagos' }), today: async () => todayIn('Africa/Lagos') } as any;
    signUps = new SignUpService(db, config, auth, tenants, settings, billing, mail, { tell: async (_t: string, ids: string[], w: { title: string }) => void told.push({ ids, title: w.title }) } as any, audit);

    const [boss, viewer] = await r(PlatformRole).save<Partial<PlatformRole>>([{ name: 'Super admin', isSystem: true }, { name: 'Viewer', permissions: ['businesses.view'] }]);
    const [a] = await r(PlatformAdmin).save<Partial<PlatformAdmin>>([{ email: 'efe@atlas.example.com', fullName: 'Efe Emmanuel', passwordHash: 'x', roleIds: [boss.id!] }, { email: 'bola@atlas.example.com', fullName: 'Bola Ade', passwordHash: 'x', roleIds: [viewer.id!] }]);
    efe = { userId: a.id!, tenantId: '', email: a.email!, platform: true };
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    [mails, told, mailWorks] = [[], [], true];
    env.NODE_ENV = 'test';
    await db.query('TRUNCATE sign_ups, sign_up_settings, users, tenants, consents, consent_texts, tenant_setups');
  });

  it('makes nothing before the right code, then everything a new business starts with, and signs the owner in', async () => {
    const s = await signUps.start(amaka, '1.1.1.1');
    expect([await count(Tenant), await count(User)]).toEqual([0, 0]);
    expect(JSON.stringify(s)).not.toContain(theCode());
    expect(await code(signUps.confirm(s.id, wrong()))).toBe('CODE_WRONG');
    const mine: any = await signUps.confirm(s.id, theCode());
    expect(mine.accessToken).toBeTruthy();
    expect(mine.user).toMatchObject({ fullName: 'Amaka Eze', isOwner: true, phone: '+2348031234567', status: 'active' });
    const t = mine.tenant.id;
    expect(await settings.getOrganisation(t)).toMatchObject({ tradingName: 'Adebayo Dispatch', currency: 'NGN', timezone: 'Africa/Lagos' });
    expect(await db.getRepository(Branch).countBy({ tenantId: t })).toBe(1);
    expect(await db.getRepository(Role).countBy({ tenantId: t })).toBeGreaterThan(1);
    expect(await db.getRepository(RoleAssignment).findBy({ tenantId: t })).toEqual([expect.objectContaining({ userId: mine.user.id })]);
    expect(await db.getRepository(TenantSetup).findOneByOrFail({ tenantId: t })).toMatchObject({ planId: null, limits: { maxQuestions: 50 }, trialEndsOn: addDays(todayIn('Africa/Lagos'), 14) });
    expect(await count(SignUp)).toBe(0);
    expect((await auth.login({ email: amaka.email, password: amaka.password, device: mine.device })).user.id).toBe(mine.user.id);
    expect(told).toEqual([{ ids: [efe.userId], title: 'Adebayo Dispatch joined' }]); // not Bola, who only looks
  });

  it('a shop that delivers its own goods starts without clients, and tells its customers itself', async () => {
    const s = await signUps.start({ ...amaka, delivers: 'own' });
    const mine: any = await signUps.confirm(s.id, theCode());
    const b = await settings.branding(mine.tenant.id);
    expect(b).toMatchObject({ tellReceivers: true, feeFrom: 'receiver', switches: { clients: false, clientPages: false, clientRequests: false, customerLinks: false, cashAtDoor: true } });
    // Its forms are short, until the Atlas team decides otherwise; dispatch companies keep theirs.
    expect(b.fields).toMatchObject({ 'rider.licence': 'optional', 'rider.emergency': 'off', 'vehicle.odometer': 'off' });
    await settings.saveFormRules(efe, 'own', { 'rider.licence': 'required', 'vehicle.odometer': 'optional' });
    expect((await settings.branding(mine.tenant.id)).fields).toMatchObject({ 'rider.licence': 'required', 'rider.emergency': 'off', 'vehicle.odometer': 'optional' });
    expect((await settings.formRules()).rules.others).toMatchObject({ 'rider.licence': 'required', 'rider.emergency': 'optional' });
    for (const wrong of [{ 'rider.phone': 'off' }, { 'rider.email': 'maybe' }, { 'vehicle.odometer': 'required' }]) await expect(settings.saveFormRules(efe, 'own', wrong)).rejects.toMatchObject({ response: { code: 'FIELD_RULE_WRONG' } });
    await expect(settings.assertFields(mine.tenant.id, 'rider', { fullName: 'Musa Bello' })).rejects.toMatchObject({ response: { code: 'FIELD_REQUIRED' } });
  });

  it('five wrong tries end a code, also when they come all at once', async () => {
    const s = await signUps.start(amaka);
    const all = await Promise.all(Array.from({ length: 9 }, () => code(signUps.confirm(s.id, wrong()))));
    expect(all.filter((c) => c === 'CODE_WRONG')).toHaveLength(4);
    expect(await code(signUps.confirm(s.id, theCode()))).toBe('CODE_OVER');
    expect(await code(signUps.again(s.id))).toBe('WAIT_FOR_CODE');
    await later();
    const old = theCode();
    await signUps.again(s.id);
    if (old !== theCode()) expect(await code(signUps.confirm(s.id, old))).toBe('CODE_WRONG');
    expect(await signUps.confirm(s.id, theCode())).toHaveProperty('accessToken');
  });

  it('a code ends after ten minutes, and the right one sent twice at once makes one business', async () => {
    const s = await signUps.start(amaka);
    await db.query(`UPDATE sign_ups SET code_ends_at = now() - interval '1 second'`);
    expect(await code(signUps.confirm(s.id, theCode()))).toBe('CODE_OVER');
    await db.query(`UPDATE sign_ups SET code_ends_at = now() + interval '1 minute'`);
    const both = await Promise.allSettled([signUps.confirm(s.id, theCode()), signUps.confirm(s.id, theCode())]);
    expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect([await count(Tenant), await count(User)]).toEqual([1, 1]);
  });

  it('never says that an email has an account: the page answers the same and the owner of it is told', async () => {
    const first = await signUps.start(amaka);
    await signUps.confirm(first.id, theCode());
    const s = await signUps.start({ ...amaka, businessName: 'Somebody Else', password: 'Another2026pass' });
    expect(Object.keys(s)).toEqual(Object.keys(first));
    expect(mails.at(-1)).toMatchObject({ to: amaka.email, subject: 'You already have an Atlas account' });
    expect(await code(signUps.confirm(s.id, '123456'))).toBe('CODE_WRONG');
    expect(await count(Tenant)).toBe(1);
  });

  it('two companies with one name both get in; one address and one email can only try so often', async () => {
    for (const email of ['a@one.example.com', 'b@two.example.com']) { const s = await signUps.start({ ...amaka, email }); await signUps.confirm(s.id, theCode()); }
    expect((await db.getRepository(Tenant).find({ order: { slug: 'ASC' } })).map((t) => t.slug)).toEqual(['adebayo-dispatch', 'adebayo-dispatch-2']);
    for (let i = 0; i < 5; i++) await signUps.start(amaka, '9.9.9.9');
    expect(await code(signUps.start(amaka, '8.8.8.8'))).toBe('TOO_MANY_REQUESTS');
    for (let i = 0; i < 15; i++) await signUps.start({ ...amaka, email: `p${i}@x.example.com` }, '9.9.9.9');
    expect(await code(signUps.start({ ...amaka, email: 'new@x.example.com' }, '9.9.9.9'))).toBe('TOO_MANY_REQUESTS');
  });

  it('says so when it is closed, the phone is wrong, or live no email can go out', async () => {
    expect(await code(signUps.start({ ...amaka, phone: '12' }))).toBe('INVALID_PHONE');
    expect((await signUps.confirm((await signUps.start({ ...amaka, phone: undefined })).id, theCode()) as any).user.phone).toBeNull();
    [mailWorks, env.NODE_ENV] = [false, 'production'];
    expect(await code(signUps.start({ ...amaka, email: 'x@x.example.com' }))).toBe('EMAIL_NOT_SENT');
    await signUps.saveSettings(efe, { open: false, approveFirst: false });
    expect(await code(signUps.start({ ...amaka, email: 'y@x.example.com' }))).toBe('SIGN_UP_CLOSED');
  });

  it('the terms, when there are some, have to be ticked in their newest version and are not asked again', async () => {
    await db.getRepository(ConsentText).save({ kind: 'terms', version: 1, title: 'Terms', body: 'Words', note: '', createdBy: efe.userId } as any);
    expect(await code(signUps.start(amaka))).toBe('CONSENT_NEEDED');
    expect(await code(signUps.start({ ...amaka, termsVersion: 0 }))).toBe('CONSENT_CHANGED');
    const s = await signUps.start({ ...amaka, termsVersion: 1 });
    const { user }: any = await signUps.confirm(s.id, theCode());
    expect(await db.getRepository(Consent).find()).toEqual([expect.objectContaining({ userId: user.id, kind: 'terms', version: 1 })]);
  });

  it('with approval on it waits; a yes makes it and tells them, a no makes nothing', async () => {
    const plan = await db.getRepository(Plan).save({ name: 'Starter' });
    await signUps.saveSettings(efe, { open: true, approveFirst: true, planId: plan.id });
    const s = await signUps.start(amaka);
    expect(await signUps.confirm(s.id, theCode())).toEqual({ waiting: true, email: amaka.email });
    expect(await count(Tenant)).toBe(0);
    expect(told[0].title).toBe('Adebayo Dispatch wants to join');
    const waiting = await signUps.waiting();
    expect(waiting).toHaveLength(1);
    expect(JSON.stringify(waiting)).not.toMatch(/hash/i);
    await signUps.tidy();
    const t = await signUps.approve(efe, s.id);
    expect(mails.at(-1)).toMatchObject({ to: amaka.email, subject: 'Adebayo Dispatch is ready on Atlas' });
    expect(await db.getRepository(TenantSetup).findOneByOrFail({ tenantId: t.id })).toMatchObject({ planId: plan.id, limits: {} });
    expect(await code(auth.login({ email: amaka.email, password: amaka.password }))).toBe('CODE_BY_EMAIL');
    expect(await code(signUps.approve(efe, s.id))).toBe('SIGN_UP_NOT_WAITING');

    const two = await signUps.start({ ...amaka, email: 'tunde@x.example.com' });
    await signUps.confirm(two.id, theCode());
    await signUps.decline(efe, two.id);
    expect([await count(Tenant), await count(SignUp)]).toEqual([1, 0]);
  });

  it('the team hears once that a trial is over, nothing locks, and a business that is billed already is left alone', async () => {
    const ids: string[] = [];
    for (const email of ['a@one.example.com', 'b@two.example.com', 'c@three.example.com']) { const s = await signUps.start({ ...amaka, email }); ids.push((await signUps.confirm(s.id, theCode()) as any).tenant.id); }
    told = [];
    expect(await signUps.trialsOver()).toBe(0);
    await db.query(`UPDATE tenant_setups SET trial_ends_on = current_date - 1 WHERE tenant_id = ANY($1)`, [ids.slice(0, 2)]);
    await db.getRepository(BillingAccount).save({ tenantId: ids[1], nextInvoiceOn: '2027-01-31' });
    expect(await signUps.trialsOver()).toBe(1);
    expect(await signUps.trialsOver()).toBe(0);
    expect(told.map((t) => t.title)).toEqual(['The free trial of Adebayo Dispatch is over']);
    expect((await db.getRepository(Tenant).findOneByOrFail({ id: ids[0] })).status).toBe('active');
  });

  it('what was never confirmed goes after a day', async () => {
    await signUps.start(amaka);
    await signUps.tidy();
    expect(await count(SignUp)).toBe(1);
    await db.query(`UPDATE sign_ups SET created_at = now() - interval '25 hours'`);
    await signUps.tidy();
    expect(await count(SignUp)).toBe(0);
  });
});
