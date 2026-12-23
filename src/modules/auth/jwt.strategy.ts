/**
 * Passport JWT strategy: checks the access token on every protected request.
 *
 * 1. Reads "Authorization: Bearer <token>" and verifies it with JWT_ACCESS_SECRET.
 * 2. Re-checks that the user is still active and the business not suspended,
 *    so a deactivated user is locked out at once, not when the token expires.
 * 3. Puts { userId, tenantId, email } on request.user (read it with @CurrentUser()).
 */
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { InjectRepository } from '@nestjs/typeorm';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { Repository } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { Tenant, TenantStatus } from './entities/tenant.entity';
import { User, UserStatus } from './entities/user.entity';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Tenant) private readonly tenants: Repository<Tenant>,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
    });
  }

  async validate(payload: { sub: string; tid: string; email: string }): Promise<AuthUser> {
    const user = await this.users.findOne({ where: { id: payload.sub } });
    // The tenant in the token must match the user's real tenant.
    if (!user || user.status !== UserStatus.ACTIVE || user.tenantId !== payload.tid) throw new UnauthorizedException();

    const tenant = await this.tenants.findOne({ where: { id: user.tenantId } });
    if (!tenant || tenant.status !== TenantStatus.ACTIVE) throw new UnauthorizedException();

    return { userId: user.id, tenantId: user.tenantId, email: user.email };
  }
}
