/** Every error the partners module can return. */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const PartnerErrors = {
  notFound: () => new NotFoundException({ code: 'PARTNER_NOT_FOUND', message: 'Customer or supplier not found.' }),

  roleRequired: () =>
    new BadRequestException({ code: 'PARTNER_ROLE_REQUIRED', message: 'Mark the partner as a customer, a supplier, or both.' }),

  /** The client shows this and resends with confirmDuplicate: true to save anyway. */
  possibleDuplicate: (name: string, field: string, value: string, matches: Array<{ id: string; code: string; name: string }>) =>
    new ConflictException({
      code: 'PARTNER_POSSIBLE_DUPLICATE',
      message: `${name} already uses ${field === 'phone' ? '' : 'the email '}${value}. Save anyway?`,
      matches,
    }),

  inactive: (name: string) =>
    new UnprocessableEntityException({ code: 'PARTNER_INACTIVE', message: `${name} is inactive and can't be used on new orders.` }),

  notCustomer: (name: string) => new UnprocessableEntityException({ code: 'PARTNER_NOT_CUSTOMER', message: `${name} isn't marked as a customer.` }),

  notSupplier: (name: string) => new UnprocessableEntityException({ code: 'PARTNER_NOT_SUPPLIER', message: `${name} isn't marked as a supplier.` }),

  alreadyActive: (name: string) => new ConflictException({ code: 'PARTNER_ALREADY_ACTIVE', message: `${name} is already active.` }),

  alreadyInactive: (name: string) => new ConflictException({ code: 'PARTNER_ALREADY_INACTIVE', message: `${name} is already inactive.` }),

  addressNotFound: () => new NotFoundException({ code: 'ADDRESS_NOT_FOUND', message: 'Address not found.' }),

  branchNotFound: () => new NotFoundException({ code: 'BRANCH_NOT_FOUND', message: 'Branch not found.' }),

  moduleDisabled: (module: string) =>
    new ForbiddenException({ code: 'MODULE_DISABLED', message: `The ${module} module is switched off for this business.` }),
};
