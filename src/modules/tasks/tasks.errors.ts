/** Errors only tasks return. */
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';

export const TaskErrors = {
  notFound: () => new NotFoundException({ code: 'TASK_NOT_FOUND', message: 'Task not found.' }),
  assigneeNotFound: () => new BadRequestException({ code: 'ASSIGNEE_NOT_FOUND', message: 'That person is not an active member of this business.' }),
  branchNotAllowed: () => new ForbiddenException({ code: 'BRANCH_NOT_ALLOWED', message: "You can't add tasks for that branch." }),
  recordIncomplete: () => new BadRequestException({ code: 'TASK_RECORD_INCOMPLETE', message: 'Give both the record type and the record id, or neither.' }),
  onlyStatus: () => new ForbiddenException({ code: 'PERMISSION_DENIED', message: "You can only move tasks given to you. Changing anything else needs permission to manage tasks." }),
};
