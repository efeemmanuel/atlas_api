/** Every error the settings module can return (Nest built-in exceptions, specific code + message). */
import { BadRequestException, ForbiddenException, NotFoundException, UnprocessableEntityException, ConflictException } from '@nestjs/common';

/** ["A"] -> "A", ["A","B"] -> "A and B", ["A","B","C"] -> "A, B and C" */
const names = (keys: string[]) => (keys.length < 2 ? keys.join('') : `${keys.slice(0, -1).join(', ')} and ${keys.at(-1)}`);

export const SettingsErrors = {
  unknownModule: (key: string) => new NotFoundException({ code: 'MODULE_NOT_FOUND', message: `There is no module called "${key}".` }),

  dependencyMissing: (module: string, missing: string[]) =>
    new UnprocessableEntityException({
      code: 'MODULE_DEPENDENCY_MISSING',
      message: `${module} needs ${names(missing)} switched on first.`,
    }),

  hasDependents: (module: string, dependents: string[]) =>
    new UnprocessableEntityException({
      code: 'MODULE_HAS_DEPENDENTS',
      message: `Can't switch off ${module} while ${names(dependents)} ${dependents.length === 1 ? 'is' : 'are'} on.`,
    }),

  moduleDisabled: (module: string) =>
    new ForbiddenException({ code: 'MODULE_DISABLED', message: `The ${module} module is switched off for this business.` }),

  invalidPhone: (example: string) =>
    new BadRequestException({ code: 'INVALID_PHONE', message: `Enter a valid phone number, e.g. ${example}.` }),

  invalidCurrency: (code: string) => new BadRequestException({ code: 'INVALID_CURRENCY', message: `Unknown currency code: ${code}.` }),

  invalidTimezone: (tz: string) => new BadRequestException({ code: 'INVALID_TIMEZONE', message: `Unknown time zone: ${tz}.` }),
  checkRequired: () =>
    new ConflictException({
      code: 'CHECK_REQUIRED',
      message: 'This step needs a maker and a checker. Start a handover (POST /handovers) instead.',
    }),
};
