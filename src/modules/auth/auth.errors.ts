/**
 * Every error the auth module can return, using Nest's built-in exceptions.
 * Each one has a specific code and message so the frontend can react to it.
 *
 * Nest sends them as: { "code": "EMAIL_ALREADY_REGISTERED", "message": "..." } with the HTTP status.
 *
 * INVALID_CREDENTIALS stays vague on purpose, so attackers can't learn which emails exist.
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

export const AuthErrors = {
  emailAlreadyRegistered: () =>
    new ConflictException({ code: 'EMAIL_ALREADY_REGISTERED', message: 'This email is already registered. Sign in or reset your password.' }),

  invalidCredentials: () => new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Wrong email or password.' }),

  accountLocked: (minutes: number) =>
    new HttpException(
      { code: 'TOO_MANY_ATTEMPTS', message: `Too many failed sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` },
      HttpStatus.TOO_MANY_REQUESTS,
    ),

  accountDeactivated: () =>
    new ForbiddenException({ code: 'ACCOUNT_DEACTIVATED', message: 'Your account has been deactivated. Contact your administrator.' }),

  accountNotActivated: () =>
    new ForbiddenException({ code: 'ACCOUNT_NOT_ACTIVATED', message: 'Your invitation has not been accepted yet. Use the link in your invitation email.' }),

  tenantSuspended: () => new ForbiddenException({ code: 'TENANT_SUSPENDED', message: 'This business account is suspended. Contact Atlas support.' }),

  refreshTokenInvalid: () =>
    new UnauthorizedException({ code: 'REFRESH_TOKEN_INVALID', message: 'Your session has expired or was signed out. Sign in again.' }),

  resetTokenInvalid: () =>
    new BadRequestException({ code: 'RESET_TOKEN_INVALID', message: 'This reset link is invalid or has expired. Request a new one.' }),

  samePassword: () =>
    new BadRequestException({ code: 'PASSWORD_UNCHANGED', message: 'Your new password must be different from your current password.' }),

  passwordChangeRequired: () =>
    new ForbiddenException({ code: 'PASSWORD_CHANGE_REQUIRED', message: 'Set a new password to continue. Use POST /auth/change-password.' }),

  userNotFound: () => new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found.' }),
};
