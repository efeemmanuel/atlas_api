/**
 * Global JWT guard: runs on every request.
 *
 * - Routes marked @Public() skip it.
 * - Everything else needs a valid access token in "Authorization: Bearer <token>".
 * - @Platform() routes need a platform admin; every other route needs a business (a platform admin must enter one).
 * - What a platform admin's roles allow is checked here too: @PlatformCan() on platform routes, look or change inside a business.
 * - The token is checked by JwtStrategy (modules/auth/infrastructure/security/jwt.strategy.ts).
 */
import { ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { AuthUser } from '../decorators/current-user.decorator';
import { PlatformErrors } from '../../modules/platform/platform.errors';
import { IS_PLATFORM_KEY, PLATFORM_CAN_KEY } from '../decorators/platform.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;
    await super.canActivate(context); // throws when the token isn't valid

    const req = context.switchToHttp().getRequest();
    const user: AuthUser = req.user;
    const platformRoute = this.reflector.getAllAndOverride<boolean>(IS_PLATFORM_KEY, [context.getHandler(), context.getClass()]);
    if (platformRoute && !user.platform) throw new ForbiddenException({ code: 'PLATFORM_ONLY', message: 'Only a platform admin can do this.' });
    if (!platformRoute && !user.tenantId) throw new ForbiddenException({ code: 'NO_BUSINESS', message: 'Enter a business first.' });
    if (user.platform) this.checkPlatform(context, user.platformCan ?? [], platformRoute, req.method);
    return true;
  }

  /** Platform routes name the permission they need. Inside a business, looking and changing are two permissions. */
  private checkPlatform(context: ExecutionContext, can: string[], platformRoute: boolean, method: string) {
    if (platformRoute) {
      const needs = this.reflector.getAllAndOverride<string[]>(PLATFORM_CAN_KEY, [context.getHandler(), context.getClass()]);
      if (!needs) throw new Error('This platform route has no @PlatformCan(...)');
      if (needs.length && !needs.some((k) => can.includes(k))) throw PlatformErrors.notAllowed(needs[0]);
      return;
    }
    if (!can.includes('businesses.enter')) throw PlatformErrors.notAllowed('businesses.enter');
    if (!can.includes('businesses.work') && !['GET', 'HEAD', 'OPTIONS'].includes(method)) throw PlatformErrors.lookOnly();
  }

  // Replace passport's plain 401 with our specific error code.
  handleRequest<T>(err: unknown, user: T): T {
    if (err || !user) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'You are not signed in, or your session has expired. Sign in again.',
      });
    }
    return user;
  }
}
