/**
 * Passport JWT strategy: checks the access token on every protected request.
 *
 * 1. Reads "Authorization: Bearer <token>" and verifies it with JWT_ACCESS_SECRET.
 * 2. Re-checks that the user is still active and the business not suspended,
 *    so a deactivated user is locked out at once, not when the token expires. The same after a new password (`pw`).
 * 3. Puts { userId, tenantId, email } on request.user (read it with @CurrentUser()).
 *
 * A platform admin's token names no business. The one they entered comes in the x-atlas-tenant header,
 * which is read only for them; JwtAuthGuard refuses them business routes without it.
 */
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { Request } from 'express';
import { Repository } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { platformAccess } from '../platform/platform-access';
import { KnownDevice } from './entities/known-device.entity';
import { Tenant, TenantStatus } from './entities/tenant.entity';
import { User, UserStatus } from './entities/user.entity';
import { passwordMark } from './tries';

/** The business a platform admin is working in. */
export const TENANT_HEADER = 'x-atlas-tenant';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Tenant) private readonly tenants: Repository<Tenant>,
    @InjectRepository(PlatformAdmin) private readonly admins: Repository<PlatformAdmin>,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      passReqToCallback: true,
      secretOrKey: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
    });
  }

  async validate(req: Request, payload: { sub: string; tid?: string; platform?: boolean; pw?: string; did?: string; sid?: string }): Promise<AuthUser> {
    if (payload.platform) return this.platformAdmin(payload, req.headers[TENANT_HEADER]);

    const user = await this.users.findOne({ where: { id: payload.sub } });
    // The tenant in the token must match the user's real tenant.
    if (!user || user.status !== UserStatus.ACTIVE || user.tenantId !== payload.tid || payload.pw !== passwordMark(user.passwordHash)) throw new UnauthorizedException();

    // Taken off their list of phones and computers: signed out there at once.
    if (payload.did && !(await this.users.manager.existsBy(KnownDevice, { id: payload.did, userId: user.id }))) throw new UnauthorizedException();

    // Signed out (or caught reusing an old refresh token): the sign-in has no live refresh token left, so this access token ends too.
    if (payload.sid && !(await this.users.query('SELECT 1 FROM refresh_tokens WHERE sign_in = $1 AND revoked_at IS NULL AND expires_at > now() LIMIT 1', [payload.sid])).length) throw new UnauthorizedException();

    const tenant = await this.tenants.findOne({ where: { id: user.tenantId } });
    if (!tenant || tenant.status !== TenantStatus.ACTIVE) throw new UnauthorizedException();

    return { userId: user.id, tenantId: user.tenantId, email: user.email, deviceId: payload.did };
  }

  private async platformAdmin({ sub: id, pw }: { sub: string; pw?: string }, picked: unknown): Promise<AuthUser> {
    const found = await platformAccess(this.admins.manager, id);
    const own = await this.admins.findOne({ where: { id }, select: { id: true, passwordHash: true } });
    if (!found || !own || pw !== passwordMark(own.passwordHash)) throw new UnauthorizedException();
    let tenantId = '';
    if (picked) {
      // A suspended business can still be entered: that is when it often needs looking at.
      if (!isUUID(picked) || !(await this.tenants.exists({ where: { id: picked as string } }))) throw new UnauthorizedException();
      tenantId = picked as string;
    }
    return { userId: id, tenantId, email: found.admin.email, platform: true, platformCan: found.can };
  }
}
