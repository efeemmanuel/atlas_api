/**
 * Global guard: for routes marked @RequirePermission(...), checks the signed-in
 * person has every listed permission (for at least one branch).
 * Routes without the decorator pass straight through.
 *
 * Access is worked out fresh on each request, so a role change applies on the
 * person's very next request.
 */
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessErrors } from './access.errors';
import { AccessService } from './access.service';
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
    if (!required?.length) return true;

    const user: AuthUser | undefined = context.switchToHttp().getRequest().user;
    if (!user) throw AccessErrors.permissionDenied(required[0]);

    const access = await this.access.getAccess(user.tenantId, user.userId);
    const missing = required.find((key) => !access.has(key));
    if (missing) throw AccessErrors.permissionDenied(missing);
    return true;
  }
}
