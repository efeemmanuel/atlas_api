/**
 * @Platform() marks routes for the people who run Atlas. JwtAuthGuard lets only a platform session in,
 * and keeps a platform session that hasn't entered a tenant out of every other route.
 *
 * @PlatformCan('plans.manage') says which platform permission a route needs; with several, any one will do, and with none,
 * everyone who runs Atlas may use it. A @Platform() route without it is refused, so a new one can't be left open by mistake.
 */
import { SetMetadata } from '@nestjs/common';

export const IS_PLATFORM_KEY = 'isPlatform';
export const Platform = () => SetMetadata(IS_PLATFORM_KEY, true);

export const PLATFORM_CAN_KEY = 'platformCan';
export const PlatformCan = (...anyOf: string[]) => SetMetadata(PLATFORM_CAN_KEY, anyOf);
