/**
 * @RequireModule('inventory') on a controller or route refuses requests
 * when that module is switched off for the caller's business (MODULE_DISABLED).
 * Checked by ModuleGuard, which runs after the JWT guard.
 */
import { SetMetadata } from '@nestjs/common';

export const REQUIRED_MODULE_KEY = 'requiredModule';
export const RequireModule = (...moduleKeys: string[]) => SetMetadata(REQUIRED_MODULE_KEY, moduleKeys);
