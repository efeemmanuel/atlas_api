import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PLATFORM_KEY } from '../../common/decorators/platform.decorator';
import { AccessService } from './access.service';
import { NEEDS_SWITCH_KEY } from './needs-switch.decorator';
import { PermissionGuard } from './permission.guard';
import { REQUIRED_PERMISSIONS_KEY } from './require-permission.decorator';

describe('PermissionGuard', () => {
  const getAccess = jest.fn(async () => new Map([['shipments.view', 'all']]));
  const assertSwitchedOn = jest.fn(async (_t: string, part: string) => { if (part === 'askAtlas') throw new Error('TURNED_OFF'); });
  const guard = new PermissionGuard(new Reflector(), { getAccess, assertSwitchedOn } as unknown as AccessService);
  const at = (needs: string[], platform = false, part?: string) => {
    const route = () => undefined;
    Reflect.defineMetadata(REQUIRED_PERMISSIONS_KEY, needs, route);
    if (part) Reflect.defineMetadata(NEEDS_SWITCH_KEY, part, route);
    if (platform) Reflect.defineMetadata(IS_PLATFORM_KEY, true, route);
    return { getHandler: () => route, getClass: () => class {}, switchToHttp: () => ({ getRequest: () => ({ user: { tenantId: 't', userId: 'u' } }) }) } as unknown as ExecutionContext;
  };

  it('lets in who holds every permission of the route, and nobody else', async () => {
    await expect(guard.canActivate(at(['shipments.view']))).resolves.toBe(true);
    await expect(guard.canActivate(at(['shipments.view', 'cash.view']))).rejects.toMatchObject({ response: { code: 'PERMISSION_DENIED' } });
  });
  it('refuses a part the business switched off, whoever asks', async () => {
    await expect(guard.canActivate(at(['shipments.view'], false, 'askAtlas'))).rejects.toThrow('TURNED_OFF');
    await expect(guard.canActivate(at([], false, 'askAtlas'))).rejects.toThrow('TURNED_OFF');
    await expect(guard.canActivate(at(['shipments.view'], false, 'closeDay'))).resolves.toBe(true);
    await expect(guard.canActivate(at(['cash.view'], false, 'closeDay'))).rejects.toMatchObject({ response: { code: 'PERMISSION_DENIED' } });
  });
  it('leaves Atlas routes to the platform check, without looking for a business', async () => {
    getAccess.mockClear();
    await expect(guard.canActivate(at(['cash.view'], true))).resolves.toBe(true);
    expect(getAccess).not.toHaveBeenCalled();
  });
});
