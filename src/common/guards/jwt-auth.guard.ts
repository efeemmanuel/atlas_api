/**
 * Global JWT guard: runs on every request.
 *
 * - Routes marked @Public() skip it.
 * - Everything else needs a valid access token in "Authorization: Bearer <token>".
 * - @Platform() routes need a platform admin; every other route needs a business (a platform admin must enter one).
 * - The token is checked by JwtStrategy (modules/auth/infrastructure/security/jwt.strategy.ts).
 */
import { ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { AuthUser } from '../decorators/current-user.decorator';
import { IS_PLATFORM_KEY } from '../decorators/platform.decorator';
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

    const user: AuthUser = context.switchToHttp().getRequest().user;
    const platformRoute = this.reflector.getAllAndOverride<boolean>(IS_PLATFORM_KEY, [context.getHandler(), context.getClass()]);
    if (platformRoute && !user.platform) throw new ForbiddenException({ code: 'PLATFORM_ONLY', message: 'Only a platform admin can do this.' });
    if (!platformRoute && !user.tenantId) throw new ForbiddenException({ code: 'NO_BUSINESS', message: 'Enter a business first.' });
    return true;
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
