import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PLATFORM_CAN_KEY } from '../../common/decorators/platform.decorator';
import { PlatformStaffController, StaffController } from '../staff/staff.controller';
import { AccessService } from './access.service';
import { PermissionGuard } from './permission.guard';
import { REQUIRED_PERMISSIONS_KEY } from './require-permission.decorator';

/** Staff management has one set of routes for businesses and for the Atlas team: each side has its own check. */
describe('PermissionGuard on routes shared with Atlas', () => {
  const getAccess = jest.fn(async () => new Map());
  const guard = new PermissionGuard(new Reflector(), { getAccess } as unknown as AccessService);
  const at = (controller: typeof StaffController | typeof PlatformStaffController, user: object) =>
    ({ getHandler: () => controller.prototype.people, getClass: () => controller, switchToHttp: () => ({ getRequest: () => ({ user }) }) }) as unknown as ExecutionContext;

  it('refuses somebody of a business without the permission', async () => {
    await expect(guard.canActivate(at(StaffController, { tenantId: 't', userId: 'u' }))).rejects.toMatchObject({ response: { code: 'PERMISSION_DENIED' } });
  });
  it('leaves Atlas routes to the platform check, without looking for a business', async () => {
    getAccess.mockClear();
    await expect(guard.canActivate(at(PlatformStaffController, { tenantId: '', userId: 'u', platform: true }))).resolves.toBe(true);
    expect(getAccess).not.toHaveBeenCalled();
  });
  it('gives every shared route that needs a permission the same one on both sides', () => {
    const routes = Object.getOwnPropertyNames(Object.getPrototypeOf(StaffController.prototype)).filter((n) => n !== 'constructor').map((n) => Object.getPrototypeOf(StaffController.prototype)[n]).filter((f) => typeof f === 'function' && Reflect.hasMetadata('path', f));
    expect(routes.length).toBeGreaterThan(25);
    for (const r of routes) expect(Reflect.getMetadata(PLATFORM_CAN_KEY, r)).toEqual(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, r) ?? []);
  });
});
