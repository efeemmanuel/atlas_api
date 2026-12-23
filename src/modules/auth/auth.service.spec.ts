/**
 * Unit tests for AuthService.
 *
 * The database is replaced by tiny in-memory repositories, so tests are fast
 * and need no Postgres. bcrypt and JwtService are the real ones.
 */
import { HttpException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { instanceToPlain } from 'class-transformer';
import { FindOperator, QueryFailedError } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthService, LOCK_MINUTES, MAX_FAILED_LOGINS } from './auth.service';
import { PasswordResetToken } from './entities/password-reset-token.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import { Tenant, TenantStatus } from './entities/tenant.entity';
import { User, UserStatus } from './entities/user.entity';

// ------------------------------------------------------------ in-memory repository

let seq = 0;

/** Matches a row against a TypeORM "where" object. IsNull() matches null. */
const matches = (row: any, where: any) =>
  Object.entries(where).every(([k, v]) => (v instanceof FindOperator ? row[k] == null : row[k] === v));

class FakeRepo<T> {
  rows: any[] = [];
  constructor(private cls: new () => T, private defaults: object = {}) {}

  create(data: object) { return Object.assign(new this.cls() as object, this.defaults, data); }
  async save(row: any) { if (!row.id) { row.id = `id-${++seq}`; this.rows.push(row); } return row; }
  async findOne({ where }: any) { return this.rows.find((r) => matches(r, where)) ?? null; }
  async exists({ where }: any) { return this.rows.some((r) => matches(r, where)); }
  async update(criteria: any, changes: object) {
    const hits = this.rows.filter((r) => matches(r, typeof criteria === 'string' ? { id: criteria } : criteria));
    hits.forEach((r) => Object.assign(r, changes));
    return { affected: hits.length };
  }
}

// ------------------------------------------------------------ setup

const registerDto = {
  businessName: 'Chi Foods Ltd',
  country: 'NG',
  fullName: 'Ada Okafor',
  email: 'ada@chifoods.com',
  password: 'Lagos2026secure',
};

/** Expects the call to fail with this error code. */
async function expectError(promise: Promise<unknown>, code: string) {
  const err = await promise.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getResponse()).toMatchObject({ code });
}

describe('AuthService', () => {
  let users: FakeRepo<User>;
  let tenants: FakeRepo<Tenant>;
  let refresh: FakeRepo<RefreshToken>;
  let resets: FakeRepo<PasswordResetToken>;
  let audit: { record: jest.Mock };
  let service: AuthService;

  beforeEach(() => {
    users = new FakeRepo(User, { status: UserStatus.ACTIVE, isOwner: false, failedLoginCount: 0, lockedUntil: null, lastLoginAt: null, mustChangePassword: false });
    tenants = new FakeRepo(Tenant, { status: TenantStatus.ACTIVE });
    refresh = new FakeRepo(RefreshToken, { revokedAt: null });
    resets = new FakeRepo(PasswordResetToken, { usedAt: null });
    audit = { record: jest.fn() };

    const byEntity = new Map<unknown, unknown>([[User, users], [Tenant, tenants], [RefreshToken, refresh], [PasswordResetToken, resets]]);
    const dataSource = { transaction: (work: any) => work({ getRepository: (cls: unknown) => byEntity.get(cls) }) };
    const config = { get: (k: string) => ({ BCRYPT_ROUNDS: 4, JWT_REFRESH_EXPIRES_DAYS: 7, NODE_ENV: 'test' } as any)[k] };

    service = new AuthService(
      users as any, tenants as any, refresh as any, resets as any,
      dataSource as any,
      new JwtService({ secret: 'test-secret-for-unit-tests', signOptions: { expiresIn: '15m' } }),
      audit as unknown as AuditService,
      config as ConfigService,
      { createDefaults: jest.fn() } as any, // settings are tested in settings.service.spec.ts
      { createDefault: jest.fn() } as any, // branches are tested in branches.service.spec.ts
      { createAdministrator: jest.fn() } as any, // roles are tested in access.service.spec.ts,
      { email: async () => ({ sent: false }), sms: async () => ({ sent: false }) } as any,
    );
  });

  // -------------------------------------------------------------- register
  describe('register', () => {
    it('creates the business and owner, hashes the password and returns tokens', async () => {
      const res = await service.register(registerDto);

      expect(res.tenant.slug).toBe('chi-foods-ltd');
      expect(res.user.isOwner).toBe(true);
      expect(res.accessToken).toBeDefined();
      expect(res.refreshToken).toBeDefined();
      expect(users.rows[0].passwordHash).not.toBe('Lagos2026secure');
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'tenant.registered' }));
    });

    it('never sends the password hash or lock fields in the response', async () => {
      const json = JSON.stringify(instanceToPlain(await service.register(registerDto)));
      expect(json).not.toContain('passwordHash');
      expect(json).not.toContain('failedLoginCount');
    });

    it('refuses an email that is already registered', async () => {
      await service.register(registerDto);
      await expectError(service.register({ ...registerDto, businessName: 'Other' }), 'EMAIL_ALREADY_REGISTERED');
    });

    it('gives a second business with the same name a different slug', async () => {
      await service.register(registerDto);
      const second = await service.register({ ...registerDto, email: 'obi@chifoods.com' });
      expect(second.tenant.slug).toBe('chi-foods-ltd-2');
    });

    /** Runs `other` just before the tenant is saved, then fails like Postgres does when a unique value is taken. */
    const beatenTo = (other: () => Promise<unknown>) =>
      jest.spyOn(tenants, 'save').mockImplementationOnce(async () => {
        await other();
        throw new QueryFailedError('insert', [], Object.assign(new Error('duplicate key'), { code: '23505' }));
      });

    it('two businesses with the same name registering at the same moment both get in', async () => {
      beatenTo(() => service.register(registerDto));
      const second = await service.register({ ...registerDto, email: 'obi@chifoods.com' });
      expect(second.tenant.slug).toBe('chi-foods-ltd-2');
    });

    it('the same email registering at the same moment is refused', async () => {
      beatenTo(() => service.register({ ...registerDto, businessName: 'Other' }));
      await expectError(service.register(registerDto), 'EMAIL_ALREADY_REGISTERED');
    });
  });

  // ----------------------------------------------------------------- login
  describe('login', () => {
    const login = (password = 'Lagos2026secure', email = 'ada@chifoods.com') => service.login({ email, password });
    beforeEach(() => service.register(registerDto));

    it('signs in with the right password and resets the failure count', async () => {
      users.rows[0].failedLoginCount = 3;
      const res = await login();
      expect(res.user.email).toBe('ada@chifoods.com');
      expect(users.rows[0].failedLoginCount).toBe(0);
      expect(users.rows[0].lastLoginAt).toBeInstanceOf(Date);
    });

    it('gives the same vague error for a wrong password and an unknown email', async () => {
      await expectError(login('wrongpass99'), 'INVALID_CREDENTIALS');
      await expectError(login('wrongpass99', 'nobody@x.com'), 'INVALID_CREDENTIALS');
    });

    it(`locks the account after ${MAX_FAILED_LOGINS} wrong passwords`, async () => {
      for (let i = 0; i < MAX_FAILED_LOGINS; i++) await expectError(login('wrongpass99'), 'INVALID_CREDENTIALS');
      // Even the right password is refused while locked.
      await expectError(login(), 'TOO_MANY_ATTEMPTS');
      expect(users.rows[0].lockedUntil.getTime()).toBeGreaterThan(Date.now() + (LOCK_MINUTES - 1) * 60_000);
    });

    it('allows login again once the lock has expired', async () => {
      users.rows[0].lockedUntil = new Date(Date.now() - 1000);
      await expect(login()).resolves.toBeDefined();
    });

    it('refuses a deactivated user', async () => {
      users.rows[0].status = UserStatus.DEACTIVATED;
      await expectError(login(), 'ACCOUNT_DEACTIVATED');
    });

    it('refuses an invited user who has not accepted yet', async () => {
      users.rows[0].status = UserStatus.INVITED;
      await expectError(login(), 'ACCOUNT_NOT_ACTIVATED');
    });

    it('does not reveal account status to someone with the wrong password', async () => {
      users.rows[0].status = UserStatus.DEACTIVATED;
      await expectError(login('wrongpass99'), 'INVALID_CREDENTIALS');
    });

    it('refuses users of a suspended business', async () => {
      tenants.rows[0].status = TenantStatus.SUSPENDED;
      await expectError(login(), 'TENANT_SUSPENDED');
    });
  });

  // ----------------------------------------------- temporary passwords
  describe('change password', () => {
    beforeEach(() => service.register(registerDto));

    it('refuses login until a temporary password is changed', async () => {
      users.rows[0].mustChangePassword = true;
      await expectError(service.login({ email: 'ada@chifoods.com', password: 'Lagos2026secure' }), 'PASSWORD_CHANGE_REQUIRED');

      const res = await service.changePassword({ email: 'ada@chifoods.com', currentPassword: 'Lagos2026secure', newPassword: 'NewLagos2026x' });
      expect(res.accessToken).toBeDefined();
      expect(users.rows[0].mustChangePassword).toBe(false);
      await expect(service.login({ email: 'ada@chifoods.com', password: 'NewLagos2026x' })).resolves.toBeDefined();
    });

    it('needs the right current password and a different new one', async () => {
      await expectError(service.changePassword({ email: 'ada@chifoods.com', currentPassword: 'wrongpass99', newPassword: 'NewLagos2026x' }), 'INVALID_CREDENTIALS');
      await expectError(service.changePassword({ email: 'ada@chifoods.com', currentPassword: 'Lagos2026secure', newPassword: 'Lagos2026secure' }), 'PASSWORD_UNCHANGED');
    });
  });

  // --------------------------------------------------------------- refresh
  describe('refresh', () => {
    it('rotates the refresh token', async () => {
      const { refreshToken } = await service.register(registerDto);
      const next = await service.refresh(refreshToken);
      expect(next.refreshToken).not.toBe(refreshToken);
      expect(next.accessToken).toBeDefined();
    });

    it('signs the user out everywhere if an old token is reused (possible theft)', async () => {
      const { refreshToken } = await service.register(registerDto);
      const next = await service.refresh(refreshToken);

      await expectError(service.refresh(refreshToken), 'REFRESH_TOKEN_INVALID');
      await expectError(service.refresh(next.refreshToken), 'REFRESH_TOKEN_INVALID'); // newer one revoked too
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth.refresh_token_reused' }));
    });

    it('refuses an expired token', async () => {
      const { refreshToken } = await service.register(registerDto);
      refresh.rows[0].expiresAt = new Date(Date.now() - 1000);
      await expectError(service.refresh(refreshToken), 'REFRESH_TOKEN_INVALID');
    });

    it('refuses an unknown token', async () => {
      await expectError(service.refresh('made-up'), 'REFRESH_TOKEN_INVALID');
    });

    it('refuses a token for a deactivated user', async () => {
      const { refreshToken } = await service.register(registerDto);
      users.rows[0].status = UserStatus.DEACTIVATED;
      await expectError(service.refresh(refreshToken), 'REFRESH_TOKEN_INVALID');
    });
  });

  // ---------------------------------------------------------------- logout
  describe('logout', () => {
    it('revokes the token so it cannot refresh again', async () => {
      const res = await service.register(registerDto);
      await service.logout(res.user.id, res.refreshToken);
      await expectError(service.refresh(res.refreshToken), 'REFRESH_TOKEN_INVALID');
    });

    it("cannot revoke another user's token", async () => {
      const a = await service.register(registerDto);
      const b = await service.register({ ...registerDto, email: 'obi@x.com', businessName: 'Obi Ltd' });
      await service.logout(b.user.id, a.refreshToken);
      await expect(service.refresh(a.refreshToken)).resolves.toBeDefined();
    });

    it('is safe to call twice', async () => {
      const res = await service.register(registerDto);
      await service.logout(res.user.id, res.refreshToken);
      await expect(service.logout(res.user.id, res.refreshToken)).resolves.toEqual({ message: 'Signed out.' });
    });
  });

  // -------------------------------------------------------- password reset
  describe('forgot and reset password', () => {
    /** Registers, requests a reset, and reads the token from the dev log line. */
    const getResetToken = async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await service.register(registerDto);
      await service.forgotPassword({ email: 'ada@chifoods.com' });
      const line = String(warn.mock.calls.at(-1)?.[0]);
      warn.mockRestore();
      return line.split(': ').pop()!;
    };

    it('gives the same reply whether or not the email exists', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await service.register(registerDto);
      const known = await service.forgotPassword({ email: 'ada@chifoods.com' });
      const unknown = await service.forgotPassword({ email: 'nobody@x.com' });
      expect(known).toEqual(unknown);
      expect(resets.rows).toHaveLength(1);
      jest.restoreAllMocks();
    });

    it('resets the password, signs out all devices, and the link works only once', async () => {
      const token = await getResetToken();
      await service.resetPassword({ token, newPassword: 'NewLagos2026x' });

      await expect(service.login({ email: 'ada@chifoods.com', password: 'NewLagos2026x' })).resolves.toBeDefined();
      expect(refresh.rows.slice(0, 1).every((r) => r.revokedAt)).toBe(true); // the token from sign-up
      await expectError(service.resetPassword({ token, newPassword: 'Another2026xx' }), 'RESET_TOKEN_INVALID');
    });

    it('refuses an expired link', async () => {
      const token = await getResetToken();
      resets.rows[0].expiresAt = new Date(Date.now() - 1000);
      await expectError(service.resetPassword({ token, newPassword: 'NewLagos2026x' }), 'RESET_TOKEN_INVALID');
    });

    it('refuses the same password as before', async () => {
      const token = await getResetToken();
      await expectError(service.resetPassword({ token, newPassword: 'Lagos2026secure' }), 'PASSWORD_UNCHANGED');
    });

    it('does not create a reset link for a deactivated user', async () => {
      await service.register(registerDto);
      users.rows[0].status = UserStatus.DEACTIVATED;
      await service.forgotPassword({ email: 'ada@chifoods.com' });
      expect(resets.rows).toHaveLength(0);
    });
  });
});
