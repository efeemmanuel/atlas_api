/** Every error the branches module can return (Nest built-in exceptions, specific code + message). */
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const BranchErrors = {
  notFound: () => new NotFoundException({ code: 'BRANCH_NOT_FOUND', message: 'Branch not found.' }),

  codeTaken: (code: string, usedBy?: string) =>
    new ConflictException({
      code: 'BRANCH_CODE_TAKEN',
      message: usedBy ? `Branch code ${code} is already used by ${usedBy}.` : `Branch code ${code} is already in use.`,
    }),

  isDefault: () => new UnprocessableEntityException({ code: 'BRANCH_IS_DEFAULT', message: "The default branch can't be deactivated." }),

  alreadyActive: (name: string) => new ConflictException({ code: 'BRANCH_ALREADY_ACTIVE', message: `${name} is already active.` }),

  alreadyInactive: (name: string) => new ConflictException({ code: 'BRANCH_ALREADY_INACTIVE', message: `${name} is already inactive.` }),

  /** For later modules: adding records to an inactive branch. */
  inactive: (name: string) =>
    new UnprocessableEntityException({ code: 'BRANCH_INACTIVE', message: `${name} is inactive. Activate it to add new records.` }),
};
