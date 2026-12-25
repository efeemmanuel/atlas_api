import { platformPermissionName } from './platform-permissions';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, NotFoundException, UnauthorizedException } from '@nestjs/common';

export const PlatformErrors = {
  invalidCredentials: () => new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Wrong email or password.' }),
  locked: (minutes: number) =>
    new HttpException({ code: 'TOO_MANY_ATTEMPTS', message: `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` }, HttpStatus.TOO_MANY_REQUESTS),
  codeRequired: () => new UnauthorizedException({ code: 'CODE_REQUIRED', message: 'Enter the 6-digit code from your authenticator app.' }),
  codeWrong: () => new UnauthorizedException({ code: 'CODE_WRONG', message: 'That code is wrong or was already used. Enter the newest one.' }),
  alreadySetUp: () => new ConflictException({ code: 'ALREADY_SET_UP', message: 'This account is already set up. Sign in.' }),
  samePassword: () => new BadRequestException({ code: 'PASSWORD_UNCHANGED', message: 'Your new password must be different from the temporary one.' }),
  sessionOver: () => new UnauthorizedException({ code: 'REFRESH_TOKEN_INVALID', message: 'Your session has expired or was signed out. Sign in again.' }),

  notAllowed: (key: string) => new ForbiddenException({ code: 'PERMISSION_DENIED', message: `You don't have permission to ${platformPermissionName(key)}.` }),
  lookOnly: () => new ForbiddenException({ code: 'LOOK_ONLY', message: 'You can look around this business, but your role on Atlas does not let you change anything in it.' }),
  memberNotFound: () => new NotFoundException({ code: 'MEMBER_NOT_FOUND', message: 'Person not found on the team.' }),
  emailTaken: (email: string) => new ConflictException({ code: 'EMAIL_TAKEN', message: `${email} is already on the team.` }),
  notYourself: () => new ConflictException({ code: 'NOT_YOURSELF', message: "You can't do this to your own account. Ask another person who manages the team." }),
  aboveYou: (who: string) => new ForbiddenException({ code: 'ABOVE_YOU', message: `${who} can do things you can't, so someone with more access has to change this.` }),
  beyondYou: (key: string) => new ForbiddenException({ code: 'BEYOND_YOU', message: `You can only give what you have yourself, and you can't ${platformPermissionName(key)}.` }),
  roleNotFound: () => new NotFoundException({ code: 'ROLE_NOT_FOUND', message: 'Role not found.' }),
  roleIsSystem: () => new ConflictException({ code: 'ROLE_IS_SYSTEM', message: 'Super admin always has every permission and can\'t be changed.' }),
  roleInUse: (name: string, n: number) => new ConflictException({ code: 'ROLE_IN_USE', message: `${n} ${n === 1 ? 'person has' : 'people have'} the ${name} role. Give them another first.` }),
  permissionUnknown: (key: string) => new BadRequestException({ code: 'PERMISSION_UNKNOWN', message: `There is no permission called ${key}.` }),

  tenantNotFound: () => new NotFoundException({ code: 'TENANT_NOT_FOUND', message: 'Business not found.' }),
  alreadySuspended: (name: string) => new ConflictException({ code: 'ALREADY_SUSPENDED', message: `${name} is already suspended.` }),
  notSuspended: (name: string) => new ConflictException({ code: 'NOT_SUSPENDED', message: `${name} isn't suspended.` }),
  periodBackwards: () => new BadRequestException({ code: 'PERIOD_BACKWARDS', message: 'The first day must come before the last.' }),
  exportTooBig: (n: number, max: number) => new BadRequestException({ code: 'EXPORT_TOO_BIG', message: `That is ${n.toLocaleString('en-NG')} lines. One file holds ${max.toLocaleString('en-NG')}: choose a shorter time or fewer types.` }),
  periodTooLong: () => new BadRequestException({ code: 'PERIOD_TOO_LONG', message: 'Choose two years or less.' }),
  personNotFound: () => new NotFoundException({ code: 'PERSON_NOT_FOUND', message: 'Person not found in this business.' }),
  personNotActive: (name: string) => new ConflictException({ code: 'PERSON_NOT_ACTIVE', message: `${name}'s account is deactivated.` }),

  analyticsAlone: () => new BadRequestException({ code: 'ANALYTICS_ALONE', message: 'Analytics needs records to work on. Choose Logistics or Supply chain with it.' }),
  packNotFound: () => new NotFoundException({ code: 'PACK_NOT_FOUND', message: 'Sector pack not found.' }),
  otherPack: (feature: string) => new BadRequestException({ code: 'OTHER_PACK', message: `${feature} belongs to another sector pack. Choose that pack with it.` }),
  modelNeedsPack: (model: string, pack: string) => new BadRequestException({ code: 'MODEL_NEEDS_PACK', message: `${model} is a kind of ${pack} business. Choose the ${pack} pack with it.` }),
  modelNeeds: (model: string, feature: string) => new BadRequestException({ code: 'MODEL_NEEDS', message: `A ${model} business can't work without ${feature}.` }),
  requestNotFound: () => new NotFoundException({ code: 'REQUEST_NOT_FOUND', message: 'Request not found.' }),
  requestDecided: () => new ConflictException({ code: 'REQUEST_DECIDED', message: 'This request was already answered or taken back.' }),
  requestWaiting: (what: string) => new ConflictException({ code: 'REQUEST_WAITING', message: `You already asked for ${what}. Atlas will answer soon.` }),
  hasAlready: (what: string) => new ConflictException({ code: 'HAS_ALREADY', message: `This business already has ${what}.` }),
  planNotFound: () => new NotFoundException({ code: 'PLAN_NOT_FOUND', message: 'Plan not found.' }),
  retired: (name: string) => new ConflictException({ code: 'RETIRED', message: `${name} is retired, so it can't be given to a business.` }),
  themeNotInPlan: () => new ConflictException({ code: 'THEME_NOT_IN_PLAN', message: 'That theme is not in the plan you chose. Choose another, or add it for this business.' }),
  extraNotOffered: (name: string) => new ConflictException({ code: 'EXTRA_NOT_OFFERED', message: `The plan has no price for ${name}. Add one to the plan first.` }),
  nameTaken: (name: string) => new ConflictException({ code: 'NAME_TAKEN', message: `"${name}" already exists.` }),
  inUse: (name: string, n: number) => new ConflictException({ code: 'IN_USE', message: `${n} business${n === 1 ? ' uses' : 'es use'} ${name}. Retire it instead.` }),
  copyInstead: () => new ConflictException({ code: 'COPY_INSTEAD', message: 'To charge only new businesses in another currency or period, copy the plan and change the copy.' }),
  chooseWho: (n: number) =>
    new ConflictException({ code: 'CHOOSE_WHO', message: `${n} business${n === 1 ? ' uses' : 'es use'} this. Say whether they get the change or only new ones do.` }),
};
