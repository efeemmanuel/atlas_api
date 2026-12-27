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
import { ArrayContains, ILike, IsNull, LessThan, MoreThan, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { LOCK_MINUTES, passwordMark, takeTry } from '../auth/tries';
import { PlatformLoginDto, PlatformSetUpDto } from './dto/platform.dto';
import { PlatformAdmin } from './entities/platform-admin.entity';
import { PlatformRole } from './entities/platform-role.entity';
import { PlatformSession } from './entities/platform-session.entity';
import { platformAccess } from './platform-access';
import { PLATFORM_PERMISSIONS_VERSION, STARTER_ROLES, SUPER_ADMIN, upgradePlatform } from './platform-permissions';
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
    const admin = await this.checkPassword(dto.email, dto.password, !!dto.code, ip);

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
    const admin = await this.checkPassword(dto.email, dto.password, true, ip);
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
    const { admin, roles, isSuper, can } = (await platformAccess(this.admins.manager, id))!;
    return { id, email: admin.email, fullName: admin.fullName, roles: roles.map((r) => r.name), isSuper, can };
  }

  /** The starter roles, the first time; new permissions for roles from before them; and Super admin for everyone who ran Atlas before there were roles. */
  async ensureRoles(): Promise<PlatformRole> {
    return this.admins.manager.transaction(async (m) => {
      await m.query("SELECT pg_advisory_xact_lock(hashtext('platform_roles'))"); // two servers starting at once
      const found = await m.findOneBy(PlatformRole, { isSystem: true });
      if (found) {
        // Super admin's own version says which starter roles this Atlas has had already.
        for (const { since, ...r } of STARTER_ROLES.filter((r) => (r.since ?? 0) > found.permissionsVersion)) {
          if (!(await m.findOne(PlatformRole, { where: { name: ILike(r.name) } }))) await m.save(PlatformRole, m.create(PlatformRole, { ...r, isSystem: false, permissionsVersion: PLATFORM_PERMISSIONS_VERSION }));
        }
        if (found.permissionsVersion < PLATFORM_PERMISSIONS_VERSION) await m.update(PlatformRole, found.id, { permissionsVersion: PLATFORM_PERMISSIONS_VERSION });
        for (const r of await m.findBy(PlatformRole, { isSystem: false, permissionsVersion: LessThan(PLATFORM_PERMISSIONS_VERSION) })) {
          await m.update(PlatformRole, r.id, { permissions: upgradePlatform(r.permissions, r.permissionsVersion), permissionsVersion: PLATFORM_PERMISSIONS_VERSION });
        }
        return found;
      }
      const [top] = await m.save(PlatformRole, [
        { name: SUPER_ADMIN, description: 'Full access to everything on Atlas.', isSystem: true, permissions: [] },
        ...STARTER_ROLES.map(({ since, ...r }) => ({ ...r, isSystem: false })),
      ].map((r) => m.create(PlatformRole, { ...r, permissionsVersion: PLATFORM_PERMISSIONS_VERSION })));
      await m.query("UPDATE platform_admins SET role_ids = ARRAY[$1::uuid] WHERE role_ids = '{}'", [top.id]);
      return top;
    });
  }

  /** A new account with a temporary password. */
  async make(email: string, fullName: string, roleIds: string[]) {
    const password = this.temporary();
    const admin = await this.admins.save(this.admins.create({ email, fullName, roleIds, ...(await this.fresh(password)) }));
    return { admin, password };
  }

  /** A new temporary password, and the authenticator app from the start. Signs them out. */
  async resetSignIn(id: string) {
    const password = this.temporary();
    await this.admins.update(id, await this.fresh(password));
    await this.signOutEverywhere(id);
    return password;
  }

  /**
   * For the server command: makes a Super admin, or resets an account whose password or phone was lost and turns it on.
   * If no working Super admin is left, the reset account becomes one. Returns the temporary password.
   */
  async createOrReset(emailRaw: string, fullName?: string) {
    const email = emailRaw.trim().toLowerCase();
    const top = await this.ensureRoles();
    const existing = await this.admins.findOne({ where: { email } });
    if (!existing) {
      const { admin, password } = await this.make(email, fullName ?? email, [top.id]);
      await this.record(admin.id, 'platform.admin_created');
      return { email, password, reset: false };
    }
    const password = await this.resetSignIn(existing.id);
    const hasSuper = await this.admins.exists({ where: { active: true, roleIds: ArrayContains([top.id]) } });
    await this.admins.update(existing.id, { active: true, ...(fullName && { fullName }), ...(!hasSuper && { roleIds: [top.id] }) });
    await this.record(existing.id, 'platform.admin_reset');
    return { email, password, reset: true };
  }

  // ================================================================= helpers

  private async checkPassword(email: string, password: string, codeGiven: boolean, ip?: string): Promise<PlatformAdmin & { lastTry: boolean }> {
    const admin = await this.admins.findOne({
      where: { email },
      select: ['id', 'email', 'fullName', 'passwordHash', 'totpSecret', 'totpConfirmedAt', 'totpLastStep', 'active', 'failedLoginCount', 'lockedUntil'],
    });
    if (!admin || !admin.active) {
      this.dummyHash ??= this.hash('timing-equaliser-not-a-real-password1');
      await bcrypt.compare(password, await this.dummyHash); // as slow as a wrong password
      throw PlatformErrors.invalidCredentials();
    }
    const tried = await takeTry(this.admins, 'platform_admins', admin.id);
    if (!tried) throw PlatformErrors.locked(Math.max(1, Math.ceil(((admin.lockedUntil?.getTime() ?? Date.now() + LOCK_MINUTES * 60_000) - Date.now()) / 60_000)));
    if (!(await bcrypt.compare(password, admin.passwordHash))) {
      await this.failed(admin, tried.locked, 'password', ip);
      throw PlatformErrors.invalidCredentials();
    }
    // The code still has to come, on the same try. Nothing is given back once it is locked.
    if (!codeGiven) await this.admins.update({ id: admin.id, failedLoginCount: MoreThan(0) }, { failedLoginCount: () => 'failed_login_count - 1' });
    return Object.assign(admin, { lastTry: tried.locked });
  }

  private async checkCode(admin: PlatformAdmin & { lastTry: boolean }, code: string, ip?: string) {
    const step = matchTotp(unseal(admin.totpSecret!, this.key()), code, admin.totpLastStep);
    // The WHERE makes a code single-use even if it is sent twice at once.
    const used = step !== null && (await this.admins.update({ id: admin.id, totpLastStep: LessThan(step) }, { totpLastStep: step })).affected;
    if (used) return;
    await this.failed(admin, admin.lastTry, 'code', ip);
    throw PlatformErrors.codeWrong();
  }

  private async failed(admin: PlatformAdmin, lock: boolean, what: 'password' | 'code', ip?: string) {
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
    const { passwordHash } = await this.admins.findOneOrFail({ where: { id: adminId }, select: { id: true, passwordHash: true } });
    return { accessToken: await this.jwt.signAsync({ sub: adminId, platform: true, pw: passwordMark(passwordHash) }), refreshToken, tokenType: 'Bearer' as const };
  }

  async signOutEverywhere(adminId: string) {
    await this.sessions.update({ adminId, revokedAt: IsNull() }, { revokedAt: new Date() });
  }

  private temporary() {
    return `${randomBytes(12).toString('base64url')}a7`;
  }
  /** What an account starts from, new or reset. */
  private async fresh(password: string) {
    return { passwordHash: await this.hash(password), totpSecret: null, totpConfirmedAt: null, totpLastStep: 0, failedLoginCount: 0, lockedUntil: null };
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
