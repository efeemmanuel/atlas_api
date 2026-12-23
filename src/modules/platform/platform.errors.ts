import { BadRequestException, ConflictException, HttpException, HttpStatus, NotFoundException, UnauthorizedException } from '@nestjs/common';

export const PlatformErrors = {
  invalidCredentials: () => new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Wrong email or password.' }),
  locked: (minutes: number) =>
    new HttpException({ code: 'TOO_MANY_ATTEMPTS', message: `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` }, HttpStatus.TOO_MANY_REQUESTS),
  codeRequired: () => new UnauthorizedException({ code: 'CODE_REQUIRED', message: 'Enter the 6-digit code from your authenticator app.' }),
  codeWrong: () => new UnauthorizedException({ code: 'CODE_WRONG', message: 'That code is wrong or was already used. Enter the newest one.' }),
  alreadySetUp: () => new ConflictException({ code: 'ALREADY_SET_UP', message: 'This account is already set up. Sign in.' }),
  samePassword: () => new BadRequestException({ code: 'PASSWORD_UNCHANGED', message: 'Your new password must be different from the temporary one.' }),
  sessionOver: () => new UnauthorizedException({ code: 'REFRESH_TOKEN_INVALID', message: 'Your session has expired or was signed out. Sign in again.' }),

  tenantNotFound: () => new NotFoundException({ code: 'TENANT_NOT_FOUND', message: 'Business not found.' }),
  alreadySuspended: (name: string) => new ConflictException({ code: 'ALREADY_SUSPENDED', message: `${name} is already suspended.` }),
  notSuspended: (name: string) => new ConflictException({ code: 'NOT_SUSPENDED', message: `${name} isn't suspended.` }),
  personNotFound: () => new NotFoundException({ code: 'PERSON_NOT_FOUND', message: 'Person not found in this business.' }),
  personNotActive: (name: string) => new ConflictException({ code: 'PERSON_NOT_ACTIVE', message: `${name}'s account is deactivated.` }),

  packNotFound: () => new NotFoundException({ code: 'PACK_NOT_FOUND', message: 'Sector pack not found.' }),
  planNotFound: () => new NotFoundException({ code: 'PLAN_NOT_FOUND', message: 'Plan not found.' }),
  retired: (name: string) => new ConflictException({ code: 'RETIRED', message: `${name} is retired, so it can't be given to a business.` }),
  nameTaken: (name: string) => new ConflictException({ code: 'NAME_TAKEN', message: `"${name}" already exists.` }),
  inUse: (name: string, n: number) => new ConflictException({ code: 'IN_USE', message: `${n} business${n === 1 ? ' uses' : 'es use'} ${name}. Retire it instead.` }),
  copyInstead: () => new ConflictException({ code: 'COPY_INSTEAD', message: 'To charge only new businesses in another currency or period, copy the plan and change the copy.' }),
  chooseWho: (n: number) =>
    new ConflictException({ code: 'CHOOSE_WHO', message: `${n} business${n === 1 ? ' uses' : 'es use'} this. Say whether they get the change or only new ones do.` }),
};
