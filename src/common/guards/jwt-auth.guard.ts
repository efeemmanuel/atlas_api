/**
 * Global JWT guard: runs on every request.
 *
 * - Routes marked @Public() skip it.
 * - Everything else needs a valid access token in "Authorization: Bearer <token>".
 * - The token is checked by JwtStrategy (modules/auth/infrastructure/security/jwt.strategy.ts).
 */
import { ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;
    return super.canActivate(context);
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
