/**
 * Global guard: for routes marked @RequirePermission(...), checks the signed-in
 * person has every listed permission (for at least one branch).
 * Routes without the decorator pass straight through, and so do @Platform() routes: there is no business there, and
 * JwtAuthGuard has already checked their @PlatformCan. (Staff management has the same routes for both.)
 *
 * A route marked @NeedsSwitch(...) is refused first when the business has that part of Atlas off.
 *
 * Access is worked out fresh on each request, so a role change applies on the
 * person's very next request.
 */
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { IS_PLATFORM_KEY } from '../../common/decorators/platform.decorator';
import { AccessErrors } from './access.errors';
import { AccessService } from './access.service';
import type { Switch } from '../settings/entities/organisation-settings.entity';
import { NEEDS_SWITCH_KEY } from './needs-switch.decorator';
import { REQUIRED_PERMISSIONS_KEY } from './require-permission.decorator';

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly access: AccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<string[] | undefined>(REQUIRED_PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const part = this.reflector.getAllAndOverride<Switch | undefined>(NEEDS_SWITCH_KEY, [context.getHandler(), context.getClass()]);
    if ((!required?.length && !part) || this.reflector.getAllAndOverride<boolean>(IS_PLATFORM_KEY, [context.getHandler(), context.getClass()])) return true;

    const user: AuthUser | undefined = context.switchToHttp().getRequest().user;
    if (part && user) await this.access.assertSwitchedOn(user.tenantId, part);
    if (!required?.length) return true;
    if (!user) throw AccessErrors.permissionDenied(required[0]);

    const access = await this.access.getAccess(user.tenantId, user.userId);
    const missing = required.find((key) => !access.has(key));
    if (missing) throw AccessErrors.permissionDenied(missing);
    return true;
  }
}
