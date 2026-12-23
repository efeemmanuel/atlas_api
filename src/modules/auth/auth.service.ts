/**
 * AuthService: all the business rules for registration and sign-in.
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
import { createHash, randomBytes } from 'crypto';
import { DataSource, IsNull, QueryFailedError, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { BranchesService } from '../branches/branches.service';
import { AccessService } from '../access/access.service';
import { AuthErrors } from './auth.errors';
import { ChangePasswordDto, ForgotPasswordDto, LoginDto, RegisterDto, ResetPasswordDto } from './dto/auth.dto';
import { PasswordResetToken } from './entities/password-reset-token.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import { Tenant, TenantStatus } from './entities/tenant.entity';
import { User, UserStatus } from './entities/user.entity';

// Brute-force protection settings.
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;
export const RESET_TOKEN_MINUTES = 30;

// Same reply for every forgot-password request, so nobody can probe which emails exist.
const FORGOT_PASSWORD_REPLY = 'If an account exists for that email, a password reset link has been sent.';

// Postgres error code for "unique constraint violated".
const PG_UNIQUE_VIOLATION = '23505';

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
    private readonly settings: SettingsService,
    private readonly branches: BranchesService,
    private readonly access: AccessService,
    private readonly messaging: MessagingService,
  ) {}

  // ---------------------------------------------------------------- register
  /** Creates a new business (tenant) and its first user, then signs them in. */
  async register(dto: RegisterDto, ip?: string) {
    if (await this.users.exists({ where: { email: dto.email } })) throw AuthErrors.emailAlreadyRegistered();

    const passwordHash = await this.hashPassword(dto.password);
    const { tenant, user } = await this.createBusiness(dto, passwordHash);

    await this.audit.record({ tenantId: tenant.id, actorUserId: user.id, action: 'tenant.registered', entityType: 'tenant', entityId: tenant.id, ip });
    return { ...(await this.issueTokens(user)), user, tenant };
  }

  private async createBusiness(dto: RegisterDto, passwordHash: string, attempt = 1): Promise<{ tenant: Tenant; user: User }> {
    const slug = await this.uniqueSlug(dto.businessName);
    try {
      // One transaction: if saving the user fails, the tenant is rolled back too.
      return await this.dataSource.transaction(async (manager) => {
        const tenant = await manager.getRepository(Tenant).save(
          manager.getRepository(Tenant).create({ name: dto.businessName, slug, country: dto.country }),
        );
        const user = await manager.getRepository(User).save(
          manager.getRepository(User).create({
            tenantId: tenant.id,
            email: dto.email,
            passwordHash,
            fullName: dto.fullName,
            phone: dto.phone ?? null,
            isOwner: true,
          }),
        );
        // Business settings start with defaults from the country (e.g. NG -> NGN, Africa/Lagos).
        await this.settings.createDefaults(manager, tenant.id, dto.country, dto.businessName);
        // Every business starts with a "Head Office" branch.
        await this.branches.createDefault(manager, tenant.id);
        // The owner becomes Administrator (every permission, all branches).
        await this.access.createAdministrator(manager, tenant.id, user.id);
        return { tenant, user };
      });
    } catch (err) {
      if (!(err instanceof QueryFailedError) || (err as any).driverError?.code !== PG_UNIQUE_VIOLATION) throw err;
      // Two people registered at the same moment, with the same email or the same business name.
      if (await this.users.exists({ where: { email: dto.email } })) throw AuthErrors.emailAlreadyRegistered();
      if (attempt >= 5) throw err;
      return this.createBusiness(dto, passwordHash, attempt + 1); // same name only: take the next free slug
    }
  }

  // ------------------------------------------------------------------- login
  async login(dto: LoginDto, ip?: string) {
    const user = await this.checkCredentials(dto.email, dto.password, ip);

    // Added with a temporary password: must set their own before using the app.
    if (user.mustChangePassword) throw AuthErrors.passwordChangeRequired();

    return this.completeSignIn(user, ip);
  }

  // --------------------------------------------------------- change password
  /**
   * Sets a new password using the current one. Used after first sign-in with a
   * temporary password (login answers PASSWORD_CHANGE_REQUIRED), and any other time.
   * Signs out every other device, then signs this one in.
   */
  async changePassword(dto: ChangePasswordDto, ip?: string) {
    const user = await this.checkCredentials(dto.email, dto.currentPassword, ip);
    if (await bcrypt.compare(dto.newPassword, user.passwordHash)) throw AuthErrors.samePassword();

    user.passwordHash = await this.hashPassword(dto.newPassword);
    user.mustChangePassword = false;
    await this.users.update(user.id, { passwordHash: user.passwordHash, mustChangePassword: false });
    await this.revokeAllRefreshTokens(user.id);
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.id, action: 'auth.password_changed', ip });

    return this.completeSignIn(user, ip);
  }

  /**
   * Shared by login and change-password: email + password check with lockout,
   * then status checks. Returns the user, or throws the right error.
   */
  private async checkCredentials(email: string, password: string, ip?: string): Promise<User> {
    const user = await this.users.findOne({ where: { email } });

    if (!user) {
      // Still compare a hash, so a missing email takes as long as a wrong password.
      this.dummyHash ??= this.hashPassword('timing-equaliser-not-a-real-password1');
      await bcrypt.compare(password, await this.dummyHash);
      await this.audit.record({ action: 'auth.login_failed', details: { reason: 'unknown_email' }, ip });
      throw AuthErrors.invalidCredentials();
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000);
      throw AuthErrors.accountLocked(minutes);
    }

    if (!(await bcrypt.compare(password, user.passwordHash))) {
      await this.recordFailedLogin(user, ip);
      throw AuthErrors.invalidCredentials();
    }

    // Status checks come AFTER the password check, so only the real owner learns why they can't get in.
    if (user.status === UserStatus.DEACTIVATED) throw AuthErrors.accountDeactivated();
    if (user.status === UserStatus.INVITED) throw AuthErrors.accountNotActivated();
    return user;
  }

  /** Resets the failure counter, records the sign-in and returns tokens + user + business. */
  async completeSignIn(user: User, ip?: string) {
    const tenant = await this.requireActiveTenant(user.tenantId);
    Object.assign(user, { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() });
    await this.users.update(user.id, { failedLoginCount: 0, lockedUntil: null, lastLoginAt: user.lastLoginAt });
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.id, action: 'auth.login', ip });
    return { ...(await this.issueTokens(user)), user, tenant };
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

    await this.refreshTokens.update(stored.id, { revokedAt: new Date() });
    return this.issueTokens(user);
  }

  // ------------------------------------------------------------------ logout
  /** Signs out this device by revoking its refresh token. Safe to call twice. */
  async logout(userId: string, refreshToken: string, ip?: string) {
    const stored = await this.refreshTokens.findOne({ where: { tokenHash: sha256(refreshToken) } });
    // Only revoke the caller's own token; ignore anyone else's.
    if (stored && stored.userId === userId && !stored.revokedAt) {
      await this.refreshTokens.update(stored.id, { revokedAt: new Date() });
      await this.audit.record({ tenantId: stored.tenantId, actorUserId: userId, action: 'auth.logout', ip });
    }
    return { message: 'Signed out.' };
  }

  // ---------------------------------------------------------------------- me
  async me(userId: string) {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) throw AuthErrors.userNotFound();
    const tenant = await this.tenants.findOne({ where: { id: user.tenantId } });
    if (!tenant) throw AuthErrors.userNotFound();
    return { user, tenant };
  }

  // --------------------------------------------------------- forgot password
  async forgotPassword(dto: ForgotPasswordDto, ip?: string) {
    const user = await this.users.findOne({ where: { email: dto.email } });

    // Only active users get a link, but the reply is identical either way.
    if (user && user.status === UserStatus.ACTIVE) {
      const rawToken = randomBytes(48).toString('base64url');
      await this.resetTokens.save(
        this.resetTokens.create({
          tenantId: user.tenantId,
          userId: user.id,
          tokenHash: sha256(rawToken),
          expiresAt: new Date(Date.now() + RESET_TOKEN_MINUTES * 60_000),
        }),
      );
      await this.audit.record({ tenantId: user.tenantId, actorUserId: user.id, action: 'auth.password_reset_requested', ip });

      const url = `${this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001'}/reset-password?token=${encodeURIComponent(rawToken)}`;
      const r = await this.messaging.email(
        user.tenantId,
        user.email,
        'Reset your Atlas password',
        `<p>Someone asked to reset the password for this account.</p><p><a href="${url}">Choose a new password</a> (the link expires in ${RESET_TOKEN_MINUTES} minutes).</p><p>If it wasn't you, ignore this email.</p>`,
      );
      // DEVELOPMENT ONLY, when nothing could be sent: written to the server log, never returned.
      if (!r.sent && this.config.get('NODE_ENV') !== 'production') {
        this.logger.warn(`[DEV ONLY] Password reset token for ${user.email}: ${rawToken}`);
      }
    }
    return { message: FORGOT_PASSWORD_REPLY };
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
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.id, action: 'auth.password_reset', ip });
    return { message: 'Your password has been reset. Sign in with your new password.' };
  }

  // ----------------------------------------------------------------- helpers

  /** Also used by Employees (invites, temporary passwords). */
  hashPassword(plain: string): Promise<string> {
    return bcrypt.hash(plain, Number(this.config.get('BCRYPT_ROUNDS') ?? 12));
  }

  /** Short-lived JWT + a random refresh token (only its hash is stored). */
  private async issueTokens(user: User): Promise<AuthTokens> {
    const accessToken = await this.jwt.signAsync({ sub: user.id, tid: user.tenantId, email: user.email });
    const refreshToken = randomBytes(48).toString('base64url');
    const days = Number(this.config.get('JWT_REFRESH_EXPIRES_DAYS') ?? 7);

    await this.refreshTokens.save(
      this.refreshTokens.create({
        tenantId: user.tenantId,
        userId: user.id,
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

  private async recordFailedLogin(user: User, ip?: string) {
    const failures = user.failedLoginCount + 1;
    const lock = failures >= MAX_FAILED_LOGINS;
    await this.users.update(user.id, {
      failedLoginCount: lock ? 0 : failures,
      lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60_000) : user.lockedUntil,
    });
    await this.audit.record({
      tenantId: user.tenantId,
      actorUserId: user.id,
      action: lock ? 'auth.account_locked' : 'auth.login_failed',
      details: { failures },
      ip,
    });
  }

  private async requireActiveTenant(tenantId: string): Promise<Tenant> {
    const tenant = await this.tenants.findOne({ where: { id: tenantId } });
    if (!tenant || tenant.status !== TenantStatus.ACTIVE) throw AuthErrors.tenantSuspended();
    return tenant;
  }

  /** "Chi Foods Ltd" -> "chi-foods-ltd", then "-2", "-3"... if already taken. */
  private async uniqueSlug(name: string): Promise<string> {
    const base =
      name
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'business';
    let slug = base;
    for (let i = 2; await this.tenants.exists({ where: { slug } }); i++) slug = `${base}-${i}`;
    return slug;
  }
}

/** Refresh and reset tokens are stored only as SHA-256 hashes. */
function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
