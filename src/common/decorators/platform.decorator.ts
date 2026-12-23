/**
 * @Platform() marks routes for the people who run Atlas. JwtAuthGuard lets only a platform session in,
 * and keeps a platform session that hasn't entered a tenant out of every other route.
 */
import { SetMetadata } from '@nestjs/common';

export const IS_PLATFORM_KEY = 'isPlatform';
export const Platform = () => SetMetadata(IS_PLATFORM_KEY, true);
