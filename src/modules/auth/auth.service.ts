/**
 * AuthService: all the business rules for signing in. (Businesses are created by the platform admin: modules/platform.)
 *
 * Uses the standard Nest tools directly:
 *  - TypeORM repositories (@InjectRepository) for the database
 *  - JwtService (@nestjs/jwt) for access tokens
 *  - bcrypt for password hashing
 */
import { MessagingService } from '../integrations/senders.service';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { DataSource, EntityManager, IsNull, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { AuthErrors } from './auth.errors';
import { ChangePasswordDto, ForgotPasswordDto, LoginDto, ResetPasswordDto } from './dto/auth.dto';
import { KnownDevice } from './entities/known-device.entity';
import { PasswordResetToken } from './entities/password-reset-token.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import { Tenant, TenantStatus } from './entities/tenant.entity';
import { User, UserStatus } from './entities/user.entity';
import { mail } from '../templates/mail';
import { SecondStepService, Step } from './second-step.service';
import { LOCK_MINUTES, MAX_FAILED_LOGINS, passwordMark, takeTry } from './tries';

export { LOCK_MINUTES, MAX_FAILED_LOGINS } from './tries';
export const RESET_TOKEN_MINUTES = 30;

// Same reply for every forgot-password request, so nobody can probe which emails exist.
const FORGOT_PASSWORD_REPLY = 'If this email has an account, we just sent it a link. Look in your spam folder too.';

/** What the token-issuing endpoints return. */
export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  // Used to keep "unknown email" as slow as "wrong password" (created on first use).
  private dummyHash?: Promise<string>;

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Tenant) private readonly tenants: Repository<Tenant>,
    @InjectRepository(RefreshToken) private readonly refreshTokens: Repository<RefreshToken>,
    @InjectRepository(PasswordResetToken) private readonly resetTokens: Repository<PasswordResetToken>,
    private readonly dataSource: DataSource,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly messaging: MessagingService,
    @InjectRepository(PlatformAdmin) private readonly admins: Repository<PlatformAdmin>,
    private readonly step: SecondStepService,
  ) {}

  // ------------------------------------------------------------------- login
  async login(dto: LoginDto, ip?: string) {
    const { user, giveBack } = await this.checkCredentials(dto.email, dto.password, ip, dto.device);

    // Added with a temporary password: must set their own before using the app.
    if (user.mustChangePassword) {
      await giveBack(); // the password was right, so it is no wrong try
      throw AuthErrors.passwordChangeRequired();
    }
    await this.requireActiveTenant(user.tenantId); // no code for a door that stays shut

    return this.completeSignIn(user, ip, dto.deviceName, await this.step.pass(user, dto, giveBack));
  }

  // --------------------------------------------------------- change password
  /**
   * Sets a new password using the current one. Used after first sign-in with a
   * temporary password (login answers PASSWORD_CHANGE_REQUIRED), and any other time.
   * Signs out every other device, then signs this one in.
   */
  async changePassword(dto: ChangePasswordDto, ip?: string) {
    const { user, giveBack } = await this.checkCredentials(dto.email, dto.currentPassword, ip);
    if (await bcrypt.compare(dto.newPassword, user.passwordHash)) {
      await giveBack();
      throw AuthErrors.samePassword();
    }
    const passed = await this.step.pass(user, dto, giveBack);

    user.passwordHash = await this.hashPassword(dto.newPassword);
    user.mustChangePassword = false;
    await this.users.update(user.id, { passwordHash: user.passwordHash, mustChangePassword: false });
    await this.revokeAllRefreshTokens(user.id);
    await this.step.forgetAll(user.id);
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.id, action: 'auth.password_changed', ip });

    // This one stays remembered when it was; it is not news to them.
    return this.completeSignIn(user, ip, dto.deviceName, { known: null, trust: passed.trust || !!passed.known?.trustedUntil, asked: false });
  }

  /**
   * Shared by login and change-password: email + password check with lockout,
   * then status checks. Returns the user, or throws the right error.
   */
  private async checkCredentials(email: string, password: string, ip?: string, device?: string): Promise<{ user: User; giveBack: () => Promise<unknown> }> {
    const user = await this.users.findOne({ where: { email } });

    if (!user) {
      // Still compare a hash, so a missing email takes as long as a wrong password.
      this.dummyHash ??= this.hashPassword('timing-equaliser-not-a-real-password1');
      await bcrypt.compare(password, await this.dummyHash);
      await this.audit.record({ action: 'auth.login_failed', details: { reason: 'unknown_email' }, ip });
      throw AuthErrors.invalidCredentials();
    }

    const tried = await takeTry(this.users, 'users', user.id);
    // Locked by somebody guessing? Their own phone or computer still gets in (second-step.service.ts passesLock): a stranger who
    // only knows the email can't keep them out. Wrong passwords from there still fail; its key is 32 random bytes kept on that device.
    if (!tried && (await this.step.passesLock(user, device))) {
      if (!(await bcrypt.compare(password, user.passwordHash))) {
        await this.audit.record({ tenantId: user.tenantId, actorUserId: user.id, action: 'auth.login_failed', details: { from: 'known_device' }, ip });
        throw AuthErrors.invalidCredentials();
      }
      if (user.status === UserStatus.DEACTIVATED) throw AuthErrors.accountDeactivated();
      if (user.status === UserStatus.INVITED) throw AuthErrors.accountNotActivated();
      return { user, giveBack: async () => undefined };
    }
    if (!tried) throw AuthErrors.accountLocked(Math.max(1, Math.ceil(((user.lockedUntil?.getTime() ?? Date.now() + LOCK_MINUTES * 60_000) - Date.now()) / 60_000)));

    if (!(await bcrypt.compare(password, user.passwordHash))) {
      await this.audit.record({ tenantId: user.tenantId, actorUserId: user.id, action: tried.locked ? 'auth.account_locked' : 'auth.login_failed', details: { failures: tried.failures }, ip });
      throw AuthErrors.invalidCredentials();
    }

    // Status checks come AFTER the password check, so only the real owner learns why they can't get in.
    if (user.status === UserStatus.DEACTIVATED) throw AuthErrors.accountDeactivated();
    if (user.status === UserStatus.INVITED) throw AuthErrors.accountNotActivated();
    // The password was right and a code still has to come: that is no wrong try, so it doesn't lock anybody out either.
    const giveBack = () => this.users.update({ id: user.id }, tried.locked ? { failedLoginCount: MAX_FAILED_LOGINS - 1, lockedUntil: null } : { failedLoginCount: () => 'greatest(failed_login_count - 1, 0)' });
    return { user, giveBack };
  }

  /**
   * Resets the failure counter, records the sign-in and returns tokens + user + business, and for a new phone or computer its key (`device`).
   * Without `passed` they just proved their email (an invitation, a sign-up), which is the second step.
   */
  async completeSignIn(user: User, ip?: string, deviceName?: string, passed = { known: null as KnownDevice | null, trust: true, asked: false }) {
    const tenant = await this.requireActiveTenant(user.tenantId);
    Object.assign(user, { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() });
    await this.users.update(user.id, { failedLoginCount: 0, lockedUntil: null, lastLoginAt: user.lastLoginAt });
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.id, action: 'auth.login', ip });
    const { deviceId, device } = await this.step.signedIn(user, passed, deviceName, ip);
    return { ...(await this.issueTokens(user, deviceId)), user, tenant, device };
  }

  // ----------------------------------------------------------------- refresh
  /**
   * Swaps a refresh token for new tokens (rotation). If an already-used token
   * comes back, it may have been stolen, so the user is signed out everywhere.
   */
  async refresh(refreshToken: string, ip?: string): Promise<AuthTokens> {
    const stored = await this.refreshTokens.findOne({ where: { tokenHash: sha256(refreshToken) } });
    if (!stored) throw AuthErrors.refreshTokenInvalid();

    if (stored.revokedAt) {
      await this.revokeAllRefreshTokens(stored.userId);
      await this.audit.record({ tenantId: stored.tenantId, actorUserId: stored.userId, action: 'auth.refresh_token_reused', ip });
      throw AuthErrors.refreshTokenInvalid();
    }
    if (stored.expiresAt <= new Date()) throw AuthErrors.refreshTokenInvalid();

    const user = await this.users.findOne({ where: { id: stored.userId } });
    if (!user || user.status !== UserStatus.ACTIVE) throw AuthErrors.refreshTokenInvalid();
    await this.requireActiveTenant(user.tenantId);

    // "revokedAt IS NULL" lets only one of several calls at the same moment use it.
    // In one transaction: nobody sees the old one gone before the new one is there (the access tokens check that the sign-in still has one).
    const tokens = await this.dataSource.transaction(async (m) => {
      const used = await m.getRepository(RefreshToken).update({ id: stored.id, revokedAt: IsNull() }, { revokedAt: new Date() });
      if (!used.affected) throw AuthErrors.refreshTokenInvalid();
      return this.issueTokens(user, stored.deviceId, stored.signIn ?? undefined, m);
    });
    if (stored.deviceId) await this.step.seen(stored.deviceId);
    return tokens;
  }

  // ------------------------------------------------------------------ logout
  /** Signs out this device by revoking its refresh token. Safe to call twice. */
  async logout(userId: string, refreshToken: string, ip?: string) {
    const stored = await this.refreshTokens.findOne({ where: { tokenHash: sha256(refreshToken) } });
    // Only revoke the caller's own token; ignore anyone else's.
    if (stored && stored.userId === userId && !stored.revokedAt) {
      // The whole sign-in ends, so the access token in hand stops working too (jwt.strategy.ts).
      await this.refreshTokens.update(stored.signIn ? { signIn: stored.signIn, revokedAt: IsNull() } : { id: stored.id }, { revokedAt: new Date() });
      await this.audit.record({ tenantId: stored.tenantId, actorUserId: userId, action: 'auth.logout', ip });
    }
    return { message: 'Signed out.' };
  }

  // ---------------------------------------------------------------------- me
  async me({ userId, tenantId, platform }: AuthUser) {
    const tenant = await this.tenants.findOne({ where: { id: tenantId } });
    if (!tenant) throw AuthErrors.userNotFound();
    if (platform) {
      const admin = await this.admins.findOneOrFail({ where: { id: userId } });
      const user = { id: admin.id, tenantId, email: admin.email, fullName: admin.fullName, phone: null, status: UserStatus.ACTIVE, isOwner: false };
      return { user, tenant, platform: true };
    }
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) throw AuthErrors.userNotFound();
    return { user, tenant, platform: false };
  }

  // ------------------------------------------------------- their own sign-in
  /** The person themself; somebody of the Atlas team inside a business has no account here. */
  private async self(user: AuthUser): Promise<User> {
    const u = user.platform ? null : await this.users.findOne({ where: { id: user.userId } });
    if (!u) throw AuthErrors.userNotFound();
    return u;
  }
  /** Counted like a sign-in, so an open screen is no place to guess. */
  private async withPassword(user: AuthUser, password: string, ip?: string) {
    const { user: u, giveBack } = await this.checkCredentials((await this.self(user)).email, password, ip);
    await giveBack();
    return u;
  }
  async security(user: AuthUser) {
    return this.step.mine(await this.self(user), user.deviceId);
  }
  async forgetDevice(user: AuthUser, id?: string) {
    await this.step.forget(await this.self(user), user.deviceId, id);
    return this.security(user);
  }
  async appStart(user: AuthUser, password: string, ip?: string) {
    return this.step.appStart(await this.withPassword(user, password, ip));
  }
  async appOn(user: AuthUser, code: string) {
    await this.step.appOn(await this.self(user), code);
    return this.security(user);
  }
  async appOff(user: AuthUser, password: string, ip?: string) {
    await this.step.appOff(await this.withPassword(user, password, ip), user.userId);
    return this.security(user);
  }
  /** For somebody who lost the phone with the app. */
  appOffFor(person: User, by: string) {
    return this.step.appOff(person, by);
  }

  // --------------------------------------------------------- forgot password
  async forgotPassword(dto: ForgotPasswordDto, ip?: string) {
    const user = await this.users.findOne({ where: { email: dto.email } });

    // Only active users get a link, but the reply is identical either way.
    if (user && user.status === UserStatus.ACTIVE) await this.sendResetLink(user, user.id, ip);
    return { message: FORGOT_PASSWORD_REPLY };
  }

  /** Emails a link to choose a new password; says whether the email went out. Also used by the platform admin's sign-in help. */
  async sendResetLink(user: User, askedBy: string, ip?: string): Promise<boolean> {
    const rawToken = randomBytes(48).toString('base64url');
    await this.resetTokens.save(
      this.resetTokens.create({
        tenantId: user.tenantId,
        userId: user.id,
        tokenHash: sha256(rawToken),
        expiresAt: new Date(Date.now() + RESET_TOKEN_MINUTES * 60_000),
      }),
    );
    await this.audit.record({ tenantId: user.tenantId, actorUserId: askedBy, action: 'auth.password_reset_requested', entityType: 'user', entityId: user.id, ip });

    // With the business in it, the page wears its logo and colour.
    const slug = (await this.tenants.findOne({ where: { id: user.tenantId } }))?.slug;
    const url = `${this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001'}/reset-password?token=${encodeURIComponent(rawToken)}${slug ? `&b=${encodeURIComponent(slug)}` : ''}`;
    const { subject, html } = await mail(this.users.manager, user.tenantId, 'password', { name: user.fullName, minutes: RESET_TOKEN_MINUTES, link: url });
    const r = await this.messaging.email(user.tenantId, user.email, subject, html);
    // DEVELOPMENT ONLY, when nothing could be sent: written to the server log, never returned.
    if (!r.sent && this.config.get('NODE_ENV') !== 'production') {
      this.logger.warn(`[DEV ONLY] Password reset token for ${user.email}: ${rawToken}`);
    }
    return r.sent;
  }

  // ---------------------------------------------------------- reset password
  async resetPassword(dto: ResetPasswordDto, ip?: string) {
    const stored = await this.resetTokens.findOne({ where: { tokenHash: sha256(dto.token) } });
    if (!stored || stored.usedAt || stored.expiresAt <= new Date()) throw AuthErrors.resetTokenInvalid();

    const user = await this.users.findOne({ where: { id: stored.userId } });
    if (!user || user.status !== UserStatus.ACTIVE) throw AuthErrors.resetTokenInvalid();
    if (await bcrypt.compare(dto.newPassword, user.passwordHash)) throw AuthErrors.samePassword();

    const newHash = await this.hashPassword(dto.newPassword);
    await this.dataSource.transaction(async (manager) => {
      // "usedAt IS NULL" makes the link single-use even if two requests arrive at once.
      const result = await manager.getRepository(PasswordResetToken).update({ id: stored.id, usedAt: IsNull() }, { usedAt: new Date() });
      if (!result.affected) throw AuthErrors.resetTokenInvalid();
      await manager.getRepository(User).update(user.id, { passwordHash: newHash, failedLoginCount: 0, lockedUntil: null });
    });

    // A password change signs the user out on every device.
    await this.revokeAllRefreshTokens(user.id);
    await this.step.forgetAll(user.id);
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.id, action: 'auth.password_reset', ip });
    return { message: 'Your password has been reset. Sign in with your new password.' };
  }

  // ----------------------------------------------------------------- helpers

  /** Also used by Employees (invites, temporary passwords). */
  hashPassword(plain: string): Promise<string> {
    return bcrypt.hash(plain, Number(this.config.get('BCRYPT_ROUNDS') ?? 12));
  }

  /** Short-lived JWT + a random refresh token (only its hash is stored). */
  /** `signIn` stays the same through every refresh of one sign-in; the access token carries it as `sid`. */
  private async issueTokens(user: User, deviceId: string | null, signIn: string = randomUUID(), m?: EntityManager): Promise<AuthTokens> {
    const accessToken = await this.jwt.signAsync({ sub: user.id, tid: user.tenantId, email: user.email, pw: passwordMark(user.passwordHash), sid: signIn, ...(deviceId && { did: deviceId }) });
    const refreshToken = randomBytes(48).toString('base64url');
    const days = Number(this.config.get('JWT_REFRESH_EXPIRES_DAYS') ?? 7);
    const repo = m ? m.getRepository(RefreshToken) : this.refreshTokens;

    await repo.save(
      repo.create({
        signIn,
        tenantId: user.tenantId,
        userId: user.id,
        deviceId,
        tokenHash: sha256(refreshToken),
        expiresAt: new Date(Date.now() + days * 24 * 60 * 60_000),
      }),
    );
    return { accessToken, refreshToken, tokenType: 'Bearer' };
  }

  /** Signs the user out on every device. Also used when an employee is deactivated. */
  async revokeAllRefreshTokens(userId: string) {
    await this.refreshTokens.update({ userId, revokedAt: IsNull() }, { revokedAt: new Date() });
  }

  private async requireActiveTenant(tenantId: string): Promise<Tenant> {
    const tenant = await this.tenants.findOne({ where: { id: tenantId } });
    if (!tenant || tenant.status !== TenantStatus.ACTIVE) throw AuthErrors.tenantSuspended();
    return tenant;
  }
}

/** Refresh and reset tokens are stored only as SHA-256 hashes. */
function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
