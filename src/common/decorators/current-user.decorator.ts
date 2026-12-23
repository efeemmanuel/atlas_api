/**
 * @CurrentUser() gives a controller the logged-in user taken from the JWT.
 *
 * The tenantId here is the ONLY tenant id the app trusts.
 * Never read a tenant id from the URL, query or body.
 */
import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface AuthUser {
  userId: string;
  tenantId: string;
  email: string;
}

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});
