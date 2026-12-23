/**
 * @Public() marks a route that does NOT need a logged-in user
 * (register, login, refresh, forgot/reset password, health).
 *
 * Every other route is protected by default by the global JwtAuthGuard.
 * Protected-by-default means a forgotten decorator fails safe.
 */
import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
