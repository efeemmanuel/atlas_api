/** Every error the roles and permissions module can return. */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { findPermission } from './permissions.catalog';

/** "View orders" -> "view orders", to go inside a sentence. */
const sentence = (name: string) => name[0].toLowerCase() + name.slice(1);

export const AccessErrors = {
  turnedOff: () => new ForbiddenException({ code: 'TURNED_OFF', message: 'Your business has this switched off in Settings.' }),

  permissionDenied: (key: string) =>
    new ForbiddenException({
      code: 'PERMISSION_DENIED',
      message: `You don't have permission to ${sentence(findPermission(key)?.name ?? key)}.`,
    }),

  roleNotFound: (name?: string) =>
    new NotFoundException({ code: 'ROLE_NOT_FOUND', message: name ? `Role "${name}" doesn't exist.` : 'Role not found.' }),

  roleNameTaken: (name: string) => new ConflictException({ code: 'ROLE_NAME_TAKEN', message: `A role named ${name} already exists.` }),

  nothingToChoose: () => new ConflictException({ code: 'NOTHING_TO_CHOOSE', message: 'Somebody already chose this for the role. Open the page again.' }),
  roleInUse: (name: string, count: number) =>
    new UnprocessableEntityException({
      code: 'ROLE_IN_USE',
      message: `${name} is assigned to ${count} employee${count === 1 ? '' : 's'}. Reassign them before deleting.`,
    }),

  roleIsSystem: () =>
    new UnprocessableEntityException({ code: 'ROLE_IS_SYSTEM', message: "The Administrator role can't be changed or deleted." }),

  roleAlreadyAssigned: (person: string, role: string) =>
    new ConflictException({ code: 'ROLE_ALREADY_ASSIGNED', message: `${person} already has the ${role} role.` }),

  beyondYou: (key: string) =>
    new ForbiddenException({ code: 'BEYOND_YOU', message: `You can't give "${findPermission(key)?.name ?? key}" because you don't have it yourself.` }),

  beyondYourBranches: (role: string) =>
    new ForbiddenException({ code: 'BEYOND_YOUR_BRANCHES', message: `You can't give ${role} for branches you don't cover yourself.` }),
  notToYourself: (role: string) =>
    new ForbiddenException({ code: 'NOT_YOURSELF', message: `${role} can do more than you can, so someone else has to give it to you.` }),

  assignmentNotFound: () => new NotFoundException({ code: 'ASSIGNMENT_NOT_FOUND', message: 'Role assignment not found.' }),

  scopeBranchesRequired: () =>
    new BadRequestException({ code: 'SCOPE_BRANCHES_REQUIRED', message: 'Choose at least one branch, or choose all branches.' }),

  branchesNotFound: () => new NotFoundException({ code: 'BRANCH_NOT_FOUND', message: 'One or more branches were not found.' }),

  permissionUnknown: (keys: string[]) =>
    new BadRequestException({ code: 'PERMISSION_UNKNOWN', message: `Unknown permission: ${keys.join(', ')}.` }),

  lastAdmin: () =>
    new UnprocessableEntityException({
      code: 'LAST_ADMIN',
      message: "You can't remove the last active administrator. Give someone else the Administrator role first.",
    }),

  employeeNotFound: () => new NotFoundException({ code: 'EMPLOYEE_NOT_FOUND', message: 'Employee not found.' }),
};
