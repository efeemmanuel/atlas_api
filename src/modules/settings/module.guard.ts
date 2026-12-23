/**
 * Global guard: for routes marked @RequireModule('x'), checks module x is on
 * for the signed-in user's business. Routes without the decorator pass straight through.
 */
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { findModule } from './catalog';
import { REQUIRED_MODULE_KEY } from './require-module.decorator';
import { SettingsErrors } from './settings.errors';
import { SettingsService } from './settings.service';

@Injectable()
export class ModuleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly settings: SettingsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const moduleKey = this.reflector.getAllAndOverride<string | undefined>(REQUIRED_MODULE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!moduleKey) return true;

    const user: AuthUser | undefined = context.switchToHttp().getRequest().user;
    if (!user || !(await this.settings.isModuleEnabled(user.tenantId, moduleKey))) {
      throw SettingsErrors.moduleDisabled(findModule(moduleKey)?.name ?? moduleKey);
    }
    return true;
  }
}
