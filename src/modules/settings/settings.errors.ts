/** Every error the settings module can return (Nest built-in exceptions, specific code + message). */
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';

export const SettingsErrors = {
  limitReached: (kind: 'users' | 'branches', max: number) =>
    new ForbiddenException({ code: 'LIMIT_REACHED', message: `Your plan allows ${max} ${kind === 'users' ? (max === 1 ? 'person' : 'people') : max === 1 ? 'branch' : 'branches'}. Ask Atlas support for more.` }),

  themeNotInPlan: () => new ForbiddenException({ code: 'THEME_NOT_IN_PLAN', message: 'This theme is not in your plan. Ask Atlas support to add it.' }),

  scenePackNotInPlan: () => new ForbiddenException({ code: 'SCENE_PACK_NOT_IN_PLAN', message: 'This 3D pack is not in your plan. Ask Atlas support to add it.' }),

  notPlainStock: () => new ConflictException({ code: 'NOT_PLAIN_STOCK', message: 'Here goods come in and are counted through processes, so that somebody else approves it.' }),
  moduleDisabled: (module: string) =>
    new ForbiddenException({ code: 'MODULE_DISABLED', message: `The ${module} module is switched off for this business.` }),

  invalidPhone: (example: string) =>
    new BadRequestException({ code: 'INVALID_PHONE', message: `Enter a valid phone number, e.g. ${example}.` }),

  invalidCurrency: (code: string) => new BadRequestException({ code: 'INVALID_CURRENCY', message: `Unknown currency code: ${code}.` }),

  currencyInUse: (now: string, wanted: string) => new ConflictException({ code: 'CURRENCY_IN_USE', message: `There are orders, invoices or payments in ${now} already, so the currency can't become ${wanted}: Atlas would add different money together. Put the currency back to ${now} to save.` }),

  invalidTimezone: (tz: string) => new BadRequestException({ code: 'INVALID_TIMEZONE', message: `Unknown time zone: ${tz}.` }),
};
