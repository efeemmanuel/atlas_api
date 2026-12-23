/** Every error the employees module can return (Nest built-in exceptions, specific code + message). */
import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const EmployeeErrors = {

  notFound: () => new NotFoundException({ code: 'EMPLOYEE_NOT_FOUND', message: 'Employee not found.' }),

  emailTaken: (email: string) => new ConflictException({ code: 'EMAIL_ALREADY_REGISTERED', message: `${email} already has an Atlas account.` }),

  invitationPending: (email: string) =>
    new ConflictException({ code: 'INVITATION_PENDING', message: `An invitation was already sent to ${email}. Resend it instead.` }),

  invitationNotFound: () => new NotFoundException({ code: 'INVITATION_NOT_FOUND', message: 'Invitation not found.' }),

  invitationInvalid: () =>
    new BadRequestException({
      code: 'INVITATION_INVALID',
      message: 'This invitation link is invalid, expired or was cancelled. Ask your administrator for a new one.',
    }),

  invitationClosed: (status: string) =>
    new ConflictException({ code: 'INVITATION_CLOSED', message: `This invitation is ${status} and can't be changed.` }),

  cannotDeactivateSelf: () => new UnprocessableEntityException({ code: 'CANNOT_DEACTIVATE_SELF', message: "You can't deactivate your own account." }),

  /** Until roles exist (Module 5), the owner is the only administrator. */
  ownerProtected: () => new UnprocessableEntityException({ code: 'OWNER_PROTECTED', message: "The business owner can't be deactivated." }),

  lastAdmin: () =>
    new UnprocessableEntityException({
      code: 'LAST_ADMIN',
      message: "You can't deactivate the last active administrator. Give someone else the Administrator role first.",
    }),

  /** A role or branch on the invite doesn't exist (code is ROLE_NOT_FOUND or BRANCH_NOT_FOUND). */
  accessInvalid: (problem: { code: string; message: string }) => new BadRequestException(problem),

  alreadyDeactivated: (name: string) => new ConflictException({ code: 'EMPLOYEE_ALREADY_DEACTIVATED', message: `${name} is already deactivated.` }),

  alreadyActive: (name: string) => new ConflictException({ code: 'EMPLOYEE_ALREADY_ACTIVE', message: `${name} is already active.` }),
};
