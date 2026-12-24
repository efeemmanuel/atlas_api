/** Every error the locations module can return. */
import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const LocationErrors = {
  notFound: () => new NotFoundException({ code: 'LOCATION_NOT_FOUND', message: 'Warehouse not found.' }),

  codeTaken: (code: string, usedBy?: string) =>
    new ConflictException({ code: 'LOCATION_CODE_TAKEN', message: usedBy ? `Code ${code} is already used by ${usedBy}.` : `Code ${code} is already in use.` }),

  inactive: (name: string) =>
    new UnprocessableEntityException({ code: 'LOCATION_INACTIVE', message: `${name} is inactive and can't receive or send stock.` }),

  alreadyActive: (name: string) => new ConflictException({ code: 'LOCATION_ALREADY_ACTIVE', message: `${name} is already active.` }),

  alreadyInactive: (name: string) => new ConflictException({ code: 'LOCATION_ALREADY_INACTIVE', message: `${name} is already inactive.` }),

  operatorRequired: () =>
    new BadRequestException({ code: 'OPERATOR_REQUIRED', message: 'Choose the partner who runs this third-party warehouse.' }),

  operatorNotAllowed: () =>
    new BadRequestException({ code: 'OPERATOR_NOT_ALLOWED', message: 'Only a third-party warehouse has an operator.' }),

  partnerNotFound: () => new NotFoundException({ code: 'PARTNER_NOT_FOUND', message: 'Operator partner not found, or inactive.' }),
};
