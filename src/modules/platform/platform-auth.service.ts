/**
 * Sign-in for the people who run Atlas: password, then a code from an authenticator app, every time.
 *
 * An account is made on the server (npm run platform:admin) with a temporary password. The first sign-in
 * answers with a key for the authenticator app; setUp() takes a code from it and the person's own password.
 * Five wrong tries (password or code) lock the account for 15 minutes.
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import { IsNull, LessThan, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { LOCK_MINUTES, MAX_FAILED_LOGINS } from '../auth/auth.service';
import { PlatformLoginDto, PlatformSetUpDto } from './dto/platform.dto';
import { PlatformAdmin } from './entities/platform-admin.entity';
import { PlatformSession } from './entities/platform-session.entity';
import { PlatformErrors } from './platform.errors';
import { matchTotp, newTotpSecret, seal, unseal } from './totp';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
/** Shorter than a tenant's session: this account can open every business. */
const SESSION_HOURS = 12;

@Injectable()
export class PlatformAuthService {
  private dummyHash?: Promise<string>;

  constructor(
    @InjectRepository(PlatformAdmin) private readonly admins: Repository<PlatformAdmin>,
    @InjectRepository(PlatformSession) private readonly sessions: Repository<PlatformSession>,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
  ) {}

  /** Tokens, or { setUp } the first time. */
  async login(dto: PlatformLoginDto, ip?: string) {
    const admin = await this.checkPassword(dto.email, dto.password, ip);

    if (!admin.totpConfirmedAt) {
      let secret = admin.totpSecret && unseal(admin.totpSecret, this.key());
      if (!secret) {
        secret = newTotpSecret();
        await this.admins.update(admin.id, { totpSecret: seal(secret, this.key()) });
      }
      const link = `otpauth://totp/${encodeURIComponent(`Atlas:${admin.email}`)}?secret=${secret}&issuer=Atlas`;
      return { setUp: { fullName: admin.fullName, key: secret, link } };
    }

    if (!dto.code) throw PlatformErrors.codeRequired();
    await this.checkCode(admin, dto.code, ip);
    return this.signIn(admin, ip);
  }

  /** First sign-in: proves the authenticator app works and replaces the temporary password. */
  async setUp(dto: PlatformSetUpDto, ip?: string) {
    const admin = await this.checkPassword(dto.email, dto.password, ip);
    if (admin.totpConfirmedAt || !admin.totpSecret) throw PlatformErrors.alreadySetUp();
    if (dto.newPassword === dto.password) throw PlatformErrors.samePassword();
    await this.checkCode(admin, dto.code, ip);
    await this.admins.update(admin.id, { passwordHash: await this.hash(dto.newPassword), totpConfirmedAt: new Date() });
    await this.record(admin.id, 'platform.set_up', ip);
    return this.signIn(admin, ip);
  }

  /** Swaps a refresh token for new tokens. One that was already used may be stolen: signed out everywhere. */
  async refresh(token: string, ip?: string) {
    const row = await this.sessions.findOne({ where: { tokenHash: sha256(token) } });
    if (!row) throw PlatformErrors.sessionOver();
    if (row.revokedAt) {
      await this.signOutEverywhere(row.adminId);
      await this.record(row.adminId, 'platform.refresh_token_reused', ip);
      throw PlatformErrors.sessionOver();
    }
    const admin = await this.admins.findOne({ where: { id: row.adminId, active: true } });
    if (!admin || row.expiresAt <= new Date()) throw PlatformErrors.sessionOver();
    // "revoked_at IS NULL" lets only one of two calls at the same moment use it. The end of the session doesn't move.
    const used = await this.sessions.update({ id: row.id, revokedAt: IsNull() }, { revokedAt: new Date() });
    if (!used.affected) throw PlatformErrors.sessionOver();
    return this.issue(admin.id, row.expiresAt);
  }

  async logout(adminId: string, token: string, ip?: string) {
    const done = await this.sessions.update({ tokenHash: sha256(token), adminId, revokedAt: IsNull() }, { revokedAt: new Date() });
    if (done.affected) await this.record(adminId, 'platform.logout', ip);
    return { message: 'Signed out.' };
  }

  async me(id: string) {
    const { email, fullName } = await this.admins.findOneByOrFail({ id });
    return { id, email, fullName };
  }

  /** For the server command: makes the account, or resets one whose password or phone was lost. Returns the temporary password. */
  async createOrReset(emailRaw: string, fullName?: string) {
    const email = emailRaw.trim().toLowerCase();
    const password = `${randomBytes(12).toString('base64url')}a7`;
    const existing = await this.admins.findOne({ where: { email } });
    const fresh = { passwordHash: await this.hash(password), totpSecret: null, totpConfirmedAt: null, totpLastStep: 0, active: true, failedLoginCount: 0, lockedUntil: null };
    if (existing) {
      await this.admins.update(existing.id, { ...fresh, ...(fullName && { fullName }) });
      await this.signOutEverywhere(existing.id);
      await this.record(existing.id, 'platform.admin_reset');
    } else {
      const made = await this.admins.save(this.admins.create({ email, fullName: fullName ?? email, ...fresh }));
      await this.record(made.id, 'platform.admin_created');
    }
    return { email, password, reset: !!existing };
  }

  // ================================================================= helpers

  private async checkPassword(email: string, password: string, ip?: string): Promise<PlatformAdmin> {
    const admin = await this.admins.findOne({
      where: { email },
      select: ['id', 'email', 'fullName', 'passwordHash', 'totpSecret', 'totpConfirmedAt', 'totpLastStep', 'active', 'failedLoginCount', 'lockedUntil'],
    });
    if (!admin || !admin.active) {
      this.dummyHash ??= this.hash('timing-equaliser-not-a-real-password1');
      await bcrypt.compare(password, await this.dummyHash); // as slow as a wrong password
      throw PlatformErrors.invalidCredentials();
    }
    if (admin.lockedUntil && admin.lockedUntil > new Date()) throw PlatformErrors.locked(Math.ceil((admin.lockedUntil.getTime() - Date.now()) / 60_000));
    if (!(await bcrypt.compare(password, admin.passwordHash))) {
      await this.failed(admin, 'password', ip);
      throw PlatformErrors.invalidCredentials();
    }
    return admin;
  }

  private async checkCode(admin: PlatformAdmin, code: string, ip?: string) {
    const step = matchTotp(unseal(admin.totpSecret!, this.key()), code, admin.totpLastStep);
    // The WHERE makes a code single-use even if it is sent twice at once.
    const used = step !== null && (await this.admins.update({ id: admin.id, totpLastStep: LessThan(step) }, { totpLastStep: step })).affected;
    if (used) return;
    await this.failed(admin, 'code', ip);
    throw PlatformErrors.codeWrong();
  }

  /** Counted in the database, so many guesses at once can't slip past the limit. */
  private async failed(admin: PlatformAdmin, what: 'password' | 'code', ip?: string) {
    await this.admins.increment({ id: admin.id }, 'failedLoginCount', 1);
    const { failedLoginCount } = await this.admins.findOneByOrFail({ id: admin.id });
    const lock = failedLoginCount >= MAX_FAILED_LOGINS;
    if (lock) await this.admins.update(admin.id, { failedLoginCount: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) });
    await this.record(admin.id, lock ? 'platform.locked' : 'platform.login_failed', ip, { wrong: what });
  }

  private async signIn(admin: PlatformAdmin, ip?: string) {
    await this.admins.update(admin.id, { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() });
    await this.record(admin.id, 'platform.login', ip);
    const tokens = await this.issue(admin.id, new Date(Date.now() + SESSION_HOURS * 3_600_000));
    return { ...tokens, admin: { id: admin.id, email: admin.email, fullName: admin.fullName } };
  }

  private async issue(adminId: string, expiresAt: Date) {
    const refreshToken = randomBytes(48).toString('base64url');
    await this.sessions.save(this.sessions.create({ adminId, tokenHash: sha256(refreshToken), expiresAt }));
    return { accessToken: await this.jwt.signAsync({ sub: adminId, platform: true }), refreshToken, tokenType: 'Bearer' as const };
  }

  private async signOutEverywhere(adminId: string) {
    await this.sessions.update({ adminId, revokedAt: IsNull() }, { revokedAt: new Date() });
  }

  private hash(plain: string) {
    return bcrypt.hash(plain, Number(this.config.get('BCRYPT_ROUNDS') ?? 12));
  }
  private key() {
    return this.config.getOrThrow<string>('JWT_ACCESS_SECRET');
  }
  private record(adminId: string, action: string, ip?: string, details?: Record<string, unknown>) {
    return this.audit.record({ actorUserId: adminId, action, entityType: 'platform_admin', entityId: adminId, ip, details });
  }
}
