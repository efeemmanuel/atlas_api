/**
 * @CurrentUser() gives a controller the logged-in user taken from the JWT.
 *
 * The tenantId here is the ONLY tenant id the app trusts.
 * Never read a tenant id from the URL, query or body. (Platform admins pick a business with a header,
 * which JwtStrategy reads only for them; their own @Platform() routes name businesses in the URL.)
 */
import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface AuthUser {
  userId: string;
  tenantId: string;
  email: string;
  /** The phone or computer they are signed in on (known_devices). */
  deviceId?: string;
  /** One of the people who run Atlas. userId is then their platform admin id. */
  platform?: true;
  /** What their platform roles allow (keys from platform-permissions.ts). */
  platformCan?: string[];
  /** Private details they may not see (everywhere): searches must not match on them either. */
  hidden?: string[];
}

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});
