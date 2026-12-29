import { HttpException, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { DataSource } from 'typeorm';
import { AuditLog } from '../../common/audit/audit-log.entity';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { openTestDb } from '../../common/testing/test-db';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { stepNow, totpAt } from '../platform/totp';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { MessageTemplate } from '../templates/template.entity';
import { AuthService } from './auth.service';
import { KnownDevice } from './entities/known-device.entity';
import { PasswordResetToken } from './entities/password-reset-token.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import { SignInCode } from './entities/sign-in-code.entity';
import { Tenant } from './entities/tenant.entity';
import { User } from './entities/user.entity';
import { JwtStrategy } from './jwt.strategy';
import { SecondStepService } from './second-step.service';

const code = (p: Promise<unknown>) => p.then(() => 'ok', (e) => (e instanceof HttpException ? (e.getResponse() as { code: string }).code : String(e)));
const PW = 'Lagos2026secure';

describe('The second step at sign-in', () => {
  jest.setTimeout(60_000);
  let db: DataSource, auth: AuthService, strategy: JwtStrategy, step: SecondStepService, tenantId: string;
  let mails: { to: string; subject: string }[] = [], told: { ids: string[]; title: string; email?: boolean }[] = [];
  const works = { own: true, atlas: true }, env: Record<string, unknown> = { BCRYPT_ROUNDS: 4, NODE_ENV: 'test' };
  const jwt = new JwtService({ secret: 'secret-for-tests', signOptions: { expiresIn: '15m' } });
  const owner = { email: 'amaka@riders.example.com', password: PW }, looker = { email: 'kemi@riders.example.com', password: PW }, accounts = { email: 'chinedu@riders.example.com', password: PW };
  const theCode = () => /^\d{6}/.exec(mails.at(-1)!.subject)![0];
  const wrong = () => (theCode() === '000000' ? '111111' : '000000');
  const asUser = (token: string): Promise<AuthUser> => strategy.validate({ headers: {} } as any, jwt.verify(token));
  const later = (what: string) => db.query(`UPDATE sign_in_codes SET sent_at = sent_at - interval '${what}', ends_at = ends_at - interval '${what}'`);
  /** Signs in with the emailed code. */
  const enter = async (who: typeof owner, more: object = {}) => {
    expect(await code(auth.login({ ...who, ...more }))).toBe('CODE_BY_EMAIL');
    return auth.login({ ...who, ...more, code: theCode() });
  };

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    db = await openTestDb('atlas_test_second_step', [Tenant, User, RefreshToken, KnownDevice, SignInCode, PasswordResetToken, Role, RoleAssignment, OrganisationSettings, AuditLog, PlatformAdmin, MessageTemplate]);
    const r = db.getRepository.bind(db), audit = new AuditService(r(AuditLog));
    const config = { get: (k: string) => env[k], getOrThrow: () => 'secret-for-tests' } as any;
    const mail = { email: async (t: string, to: string, subject: string) => { const sent = t === tenantId ? works.own : works.atlas; if (sent) mails.push({ to, subject }); return { sent }; } } as any;
    step = new SecondStepService(db, mail, { tell: async (_t: string, ids: string[], w: { title: string; email?: boolean }) => void (ids.length && told.push({ ids, title: w.title, email: w.email })) } as any, audit, config);
    auth = new AuthService(r(User), r(Tenant), r(RefreshToken), r(PasswordResetToken), db, jwt, audit, config, mail, r(PlatformAdmin), step);
    strategy = new JwtStrategy(config, r(User), r(Tenant), r(PlatformAdmin));
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    [mails, told] = [[], []];
    Object.assign(works, { own: true, atlas: true });
    env.NODE_ENV = 'test';
    await db.query('TRUNCATE users, tenants, roles, role_assignments, known_devices, sign_in_codes, refresh_tokens, organisation_settings');
    const passwordHash = await bcrypt.hash(PW, 4);
    tenantId = (await db.getRepository(Tenant).save({ name: 'Eko Riders', slug: 'eko', country: 'NG' })).id;
    await db.query(`INSERT INTO organisation_settings (tenant_id, trading_name, country, currency, timezone, date_format) VALUES ($1, 'Eko Riders', 'NG', 'NGN', 'Africa/Lagos', 'DD/MM/YYYY')`, [tenantId]);
    const [a, k, c] = await db.getRepository(User).save([owner, looker, accounts].map((x, i) => ({ tenantId, email: x.email, fullName: ['Amaka Eze', 'Kemi Ojo', 'Chinedu Obi'][i], passwordHash, isOwner: !i })));
    const roles = await db.getRepository(Role).save([{ tenantId, name: 'Administrator', isSystem: true, permissions: [] }, { tenantId, name: 'Looker', permissions: ['shipments.view'] }, { tenantId, name: 'Accounts', permissions: ['cash.receive'] }]);
    await db.getRepository(RoleAssignment).save([a, k, c].map((u, i) => ({ tenantId, userId: u.id, roleId: roles[i].id, scopeType: 'tenant' as any, branchIds: [] })));
  });

  it('asks owners and who handles money; others only when the business wants it', async () => {
    expect(await code(auth.login(owner))).toBe('CODE_BY_EMAIL');
    expect(await code(auth.login(accounts))).toBe('CODE_BY_EMAIL');
    expect(await code(auth.login(looker))).toBe('ok');
    await db.query(`UPDATE organisation_settings SET settings = settings || '{"codeForAll": true}'`);
    expect(await code(auth.login(looker))).toBe('CODE_BY_EMAIL');
  });

  it('a wrong password sends no code and says nothing about one', async () => {
    expect(await code(auth.login({ ...owner, password: 'Wrong2026pass' }))).toBe('INVALID_CREDENTIALS');
    expect(await code(auth.login({ ...owner, password: 'Wrong2026pass', code: '123456' }))).toBe('INVALID_CREDENTIALS');
    expect(mails).toHaveLength(0);
  });

  it('the code works once, also when it is sent twice at once, and not after ten minutes', async () => {
    await code(auth.login(owner));
    const both = await Promise.all([1, 2].map(() => code(auth.login({ ...owner, code: theCode() }))));
    expect(both.sort()).toEqual(['CODE_WRONG', 'ok']);
    await code(auth.login(owner));
    await later('11 minutes');
    expect(await code(auth.login({ ...owner, code: theCode() }))).toBe('CODE_WRONG');
  });

  it('somebody else\'s code opens nothing', async () => {
    await code(auth.login(accounts));
    const theirs = theCode();
    await code(auth.login(owner));
    if (theirs !== theCode()) expect(await code(auth.login({ ...owner, code: theirs }))).toBe('CODE_WRONG');
  });

  it('five wrong codes lock the account, also many at once; asking for a code uses up no try', async () => {
    for (let i = 0; i < 6; i++) expect(await code(auth.login(owner))).toBe('CODE_BY_EMAIL');
    const all = await Promise.all(Array.from({ length: 20 }, () => code(auth.login({ ...owner, code: wrong() }))));
    expect(all.filter((c) => c === 'CODE_WRONG')).toHaveLength(5);
    expect(await code(auth.login({ ...owner, code: theCode() }))).toBe('TOO_MANY_ATTEMPTS');
  });

  it('the right password after four wrong ones still gets its code, and one more wrong one locks', async () => {
    for (let i = 0; i < 4; i++) await code(auth.login({ ...owner, password: 'Wrong2026pass' }));
    expect(await code(auth.login(owner))).toBe('CODE_BY_EMAIL');
    expect(await code(auth.login({ ...owner, code: wrong() }))).toBe('CODE_WRONG');
    expect(await code(auth.login({ ...owner, code: theCode() }))).toBe('TOO_MANY_ATTEMPTS');
  });

  it('a right temporary password is no wrong try, however often it is typed', async () => {
    await db.query('UPDATE users SET must_change_password = true WHERE email = $1', [owner.email]);
    for (let i = 0; i < 7; i++) expect(await code(auth.login(owner))).toBe('PASSWORD_CHANGE_REQUIRED');
    for (let i = 0; i < 7; i++) expect(await code(auth.changePassword({ email: owner.email, currentPassword: PW, newPassword: PW }))).toBe('PASSWORD_UNCHANGED');
  });

  it('one email a minute, and six an hour', async () => {
    await Promise.all([1, 2, 3].map(() => code(auth.login(owner))));
    expect(mails).toHaveLength(1);
    for (let i = 0; i < 5; i++) { await later('61 seconds'); await code(auth.login(owner)); }
    expect(mails).toHaveLength(6);
    await later('11 minutes');
    expect(await code(auth.login(owner))).toBe('CODE_TOO_OFTEN');
  });

  it('a broken email service of their own: Atlas sends it; none at all is said, and nobody is let in', async () => {
    works.own = false;
    expect(await code(auth.login(owner))).toBe('CODE_BY_EMAIL');
    expect(mails).toHaveLength(1);
    works.atlas = false;
    env.NODE_ENV = 'production';
    await later('2 minutes');
    expect(await code(auth.login(owner))).toBe('CODE_NOT_SENT');
  });

  it('remembers a phone for 30 days, only for that person, and only when they said so', async () => {
    const { device } = await enter(owner, { remember: true });
    expect(await code(auth.login({ ...owner, device }))).toBe('ok');
    expect(await code(auth.login({ ...accounts, device }))).toBe('CODE_BY_EMAIL');
    await db.query(`UPDATE known_devices SET trusted_until = now() - interval '1 minute'`);
    await later('2 minutes');
    expect(await code(auth.login({ ...owner, device }))).toBe('CODE_BY_EMAIL');
    const other = await auth.login({ ...accounts, code: theCode() }).catch(() => null);
    expect(other).toBeNull(); // that last code was the owner's
    await later('2 minutes');
    const once = await enter(accounts);
    expect(await code(auth.login({ ...accounts, device: once.device }))).not.toBe('ok');
  });

  it('tells the person, and the owners, about a new phone; not about the first or a known one', async () => {
    const first = await enter(accounts, { remember: true, deviceName: 'Chrome on Android' });
    await auth.login({ ...accounts, device: first.device });
    expect(told).toHaveLength(0);
    await later('2 minutes');
    await enter(accounts, { deviceName: 'Firefox on Windows' });
    expect(told).toEqual([expect.objectContaining({ title: 'New sign-in to your account', email: true }), expect.objectContaining({ title: 'Chinedu Obi signed in on a new phone or computer' })]);
  });

  it('a phone taken off the list is out at once, and cannot renew', async () => {
    const lost = await enter(owner, { remember: true });
    await later('2 minutes');
    const here = await enter(owner, { deviceName: 'Chrome on Windows' }), me = await asUser(here.accessToken);
    const { devices } = await auth.security(me);
    expect(devices).toHaveLength(2);
    expect(devices.filter((d) => d.here).map((d) => d.name)).toEqual(['Chrome on Windows']);
    await auth.forgetDevice(me, devices.find((d) => !d.here)!.id);
    await expect(asUser(lost.accessToken)).rejects.toThrow();
    expect(await code(auth.refresh(lost.refreshToken))).toBe('REFRESH_TOKEN_INVALID');
    expect(await code(auth.login({ ...owner, device: lost.device }))).not.toBe('ok');
    await expect(asUser(here.accessToken)).resolves.toBeDefined();
  });

  it('nobody can take off a phone of somebody else; "everywhere but here" leaves this one', async () => {
    const k = await auth.login(looker), a = await enter(owner);
    const theirs = (await auth.security(await asUser(k.accessToken))).devices[0].id;
    await auth.forgetDevice(await asUser(a.accessToken), theirs);
    await expect(asUser(k.accessToken)).resolves.toBeDefined();
    const again = await auth.login(looker);
    await auth.forgetDevice(await asUser(again.accessToken));
    await expect(asUser(k.accessToken)).rejects.toThrow();
    expect(await code(auth.refresh(k.refreshToken))).toBe('REFRESH_TOKEN_INVALID');
    expect(await code(auth.refresh(again.refreshToken))).toBe('ok');
  });

  it('a new password needs the code as well, and forgets every phone but this one', async () => {
    const a = await enter(owner, { remember: true });
    await later('2 minutes');
    const change = { email: owner.email, currentPassword: PW, newPassword: 'Kano2026strong' };
    expect(await code(auth.changePassword(change))).toBe('CODE_BY_EMAIL');
    expect(await code(auth.login({ ...owner, device: a.device }))).toBe('ok'); // nothing changed yet
    const now = await auth.changePassword({ ...change, code: theCode(), remember: true });
    await expect(asUser(a.accessToken)).rejects.toThrow();
    expect(await code(auth.refresh(a.refreshToken))).toBe('REFRESH_TOKEN_INVALID'); // and that doesn't sign the new one out:
    expect(await code(auth.refresh(now.refreshToken))).toBe('ok');
    expect(await code(auth.login({ email: owner.email, password: 'Kano2026strong', device: a.device }))).not.toBe('ok');
    expect(await code(auth.login({ email: owner.email, password: 'Kano2026strong', device: now.device }))).toBe('ok');
  });

  it('with an authenticator app no email goes out, a code works once, and taking it off needs the password', async () => {
    const me = await asUser((await auth.login(looker)).accessToken);
    expect(await code(auth.appStart(me, 'Wrong2026pass'))).toBe('INVALID_CREDENTIALS');
    const { key } = await auth.appStart(me, PW);
    expect(await code(auth.login(looker))).toBe('ok'); // not on yet
    expect(await code(auth.appOn(me, '000000'))).toBe('CODE_WRONG');
    expect((await auth.appOn(me, totpAt(key, stepNow() - 1))).app).toBe(true);
    expect(await code(auth.login(looker))).toBe('CODE_FROM_APP');
    expect(await code(auth.login({ ...looker, code: totpAt(key, stepNow()) }))).toBe('ok');
    expect(await code(auth.login({ ...looker, code: totpAt(key, stepNow()) }))).toBe('CODE_WRONG');
    expect(mails).toHaveLength(0);
    expect(JSON.stringify(await db.query('SELECT app_secret FROM users'))).not.toContain(key);
    expect(await code(auth.appOff(me, 'Wrong2026pass'))).toBe('INVALID_CREDENTIALS');
    expect((await auth.appOff(me, PW)).app).toBe(false);
  });

  it('somebody in the office takes the app off after a lost phone: the person hears it, and the code comes by email', async () => {
    const u = await db.getRepository(User).findOneByOrFail({ email: accounts.email });
    const { key } = await step.appStart(u);
    await step.appOn(u, totpAt(key, stepNow()));
    await auth.appOffFor(u, tenantId);
    expect(told).toEqual([{ ids: [u.id], title: 'Your authenticator app was taken off', email: true }]);
    expect(await code(auth.login(accounts))).toBe('CODE_BY_EMAIL');
  });

  describe('a lock somebody else caused', () => {
    const lockOut = async (who: typeof owner) => { for (let i = 0; i < 5; i++) await code(auth.login({ ...who, password: 'Wrong2026pass' })); };

    it('keeps strangers out, but a remembered phone or computer still gets in with the right password', async () => {
      const { device } = (await enter(owner, { remember: true })) as { device: string };
      await lockOut(owner);
      expect(await code(auth.login(owner))).toBe('TOO_MANY_ATTEMPTS');
      expect(await code(auth.login({ ...owner, device, password: 'Wrong2026pass' }))).toBe('INVALID_CREDENTIALS');
      expect(await code(auth.login({ ...owner, device }))).toBe('ok');
    });

    it('a known device that would still be asked a code stays locked, so a lock never opens the way to guessing codes', async () => {
      const { device } = (await enter(owner)) as { device: string };
      await lockOut(owner);
      expect(await code(auth.login({ ...owner, device }))).toBe('TOO_MANY_ATTEMPTS');
    });

    it('somebody who needs no code gets in from a device they used before', async () => {
      const { device } = (await auth.login(looker)) as { device: string };
      await lockOut(looker);
      expect(await code(auth.login(looker))).toBe('TOO_MANY_ATTEMPTS');
      expect(await code(auth.login({ ...looker, device }))).toBe('ok');
    });
  });

  it('signing out ends the access token at once, also an older one of the same sign-in; a refresh keeps it working', async () => {
    const first = (await auth.login(looker)) as { accessToken: string; refreshToken: string };
    const me = await asUser(first.accessToken);
    const next = await auth.refresh(first.refreshToken);
    expect((await asUser(first.accessToken)).userId).toBe(me.userId);
    expect((await asUser(next.accessToken)).userId).toBe(me.userId);
    const other = (await auth.login(looker)) as { accessToken: string };
    await auth.logout(me.userId, next.refreshToken);
    expect(await code(asUser(next.accessToken))).not.toBe('ok');
    expect(await code(asUser(first.accessToken))).not.toBe('ok');
    expect(await code(asUser(other.accessToken))).toBe('ok'); // another sign-in of theirs goes on
  });
});
