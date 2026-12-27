/**
 * Every error the auth module can return, using Nest's built-in exceptions.
 * Each one has a specific code and message so the frontend can react to it.
 *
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
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

export const AuthErrors = {

  invalidCredentials: () => new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Wrong email or password.' }),

  accountLocked: (minutes: number) =>
    new HttpException(
      { code: 'TOO_MANY_ATTEMPTS', message: `Too many wrong tries. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` },
      HttpStatus.TOO_MANY_REQUESTS,
    ),

  accountDeactivated: () =>
    new ForbiddenException({ code: 'ACCOUNT_DEACTIVATED', message: 'Your account is switched off. Ask the owner of your business to switch it on.' }),

  accountNotActivated: () =>
    new ForbiddenException({ code: 'ACCOUNT_NOT_ACTIVATED', message: 'Open the invitation in your email first and choose a password.' }),

  tenantSuspended: () => new ForbiddenException({ code: 'TENANT_SUSPENDED', message: 'This business is on hold. Contact Atlas.' }),

  // The second step. The page goes by the code, so these names stay.
  codeByEmail: (to: string) => new ForbiddenException({ code: 'CODE_BY_EMAIL', message: `We sent a 6-digit code to ${to}. Look in your spam folder too.` }),
  codeFromApp: () => new ForbiddenException({ code: 'CODE_FROM_APP', message: 'Type the code your authenticator app shows for Atlas.' }),
  codeWrong: () => new BadRequestException({ code: 'CODE_WRONG', message: 'That code is wrong or too old. Check it, or get a new one.' }),
  codeTooOften: () => new HttpException({ code: 'CODE_TOO_OFTEN', message: 'We sent several codes already. Wait an hour, or use the last one.' }, HttpStatus.TOO_MANY_REQUESTS),
  codeNotSent: () => new ServiceUnavailableException({ code: 'CODE_NOT_SENT', message: 'We could not send your code. Try again in a few minutes, or contact Atlas.' }),
  appIsOn: () => new ConflictException({ code: 'APP_IS_ON', message: 'You already use an authenticator app. Take it off first.' }),

  refreshTokenInvalid: () =>
    new UnauthorizedException({ code: 'REFRESH_TOKEN_INVALID', message: 'You were signed out. Sign in again.' }),

  resetTokenInvalid: () =>
    new BadRequestException({ code: 'RESET_TOKEN_INVALID', message: 'This link no longer works. Ask for a new one.' }),

  samePassword: () =>
    new BadRequestException({ code: 'PASSWORD_UNCHANGED', message: "Choose a password you don't use now." }),

  passwordChangeRequired: () =>
    new ForbiddenException({ code: 'PASSWORD_CHANGE_REQUIRED', message: 'Set a new password to continue. Use POST /auth/change-password.' }),

  userNotFound: () => new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found.' }),
};
