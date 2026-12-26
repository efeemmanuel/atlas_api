/**
 * @NeedsSwitch('cashAtDoor') on a route or controller refuses it (TURNED_OFF) while the business has that part of Atlas off in Settings.
 * Checked by PermissionGuard, before the permission. The screens leave the same things out.
 */
import { SetMetadata } from '@nestjs/common';
import type { Switch } from '../settings/entities/organisation-settings.entity';

export const NEEDS_SWITCH_KEY = 'needsSwitch';
export const NeedsSwitch = (key: Switch) => SetMetadata(NEEDS_SWITCH_KEY, key);
