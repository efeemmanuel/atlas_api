/** Every error the settings module can return (Nest built-in exceptions, specific code + message). */
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';

export const SettingsErrors = {
  limitReached: (kind: 'users' | 'branches', max: number) =>
    new ForbiddenException({ code: 'LIMIT_REACHED', message: `Your plan allows ${max} ${kind === 'users' ? (max === 1 ? 'person' : 'people') : max === 1 ? 'branch' : 'branches'}. Ask Atlas support for more.` }),

  invalidPhone: (example: string) =>
    new BadRequestException({ code: 'INVALID_PHONE', message: `Enter a valid phone number, e.g. ${example}.` }),

  invalidCurrency: (code: string) => new BadRequestException({ code: 'INVALID_CURRENCY', message: `Unknown currency code: ${code}.` }),

  currencyInUse: (now: string, wanted: string) => new ConflictException({ code: 'CURRENCY_IN_USE', message: `There are invoices or payments in ${now} already, so the currency can't become ${wanted}: Atlas would add different money together. Put the currency back to ${now} to save.` }),

  cashOpen: (what: string[]) => new ConflictException({ code: 'CASH_STILL_OPEN', message: `Settle this first, then switch it off: ${what.join(', ')}.` }),

  deliversOpen: (what: string[]) => new ConflictException({ code: 'DELIVERS_STILL_OPEN', message: `Finish this first, so it stays clear whose money is whose: ${what.join(', ')}.` }),

  logoNotPicture: () => new BadRequestException({ code: 'LOGO_NOT_PICTURE', message: "This picture can't be read. Choose a JPG or PNG." }),

  invalidTimezone: (tz: string) => new BadRequestException({ code: 'INVALID_TIMEZONE', message: `Unknown time zone: ${tz}.` }),

  fieldMissing: (label: string) => new BadRequestException({ code: 'FIELD_REQUIRED', message: `Fill this in too: ${label.toLowerCase()}.` }),

  fieldWrong: (label: string) => new BadRequestException({ code: 'FIELD_RULE_WRONG', message: `${label} can't be set like that.` }),
};
