/**
 * @RequirePermission('employees.manage') on a route refuses people who don't have
 * that permission (PERMISSION_DENIED). Several keys = all of them are needed.
 * Checked by PermissionGuard, which runs after the JWT and module checks.
 */
import { SetMetadata } from '@nestjs/common';

export const REQUIRED_PERMISSIONS_KEY = 'requiredPermissions';
export const RequirePermission = (...keys: string[]) => SetMetadata(REQUIRED_PERMISSIONS_KEY, keys);
