/** Errors only processes return. */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

const conflict = (code: string, message: string) => new ConflictException({ code, message });
export const ProcessErrors = {
  notFound: () => new NotFoundException({ code: 'PROCESS_NOT_FOUND', message: 'Process not found.' }),
  runNotFound: () => new NotFoundException({ code: 'RUN_NOT_FOUND', message: 'This plan was not found.' }),
  stepNotFound: () => new NotFoundException({ code: 'STEP_NOT_FOUND', message: 'Step not found.' }),
  shareClosed: () => new NotFoundException({ code: 'SHARE_CLOSED', message: 'This page is no longer shared. Contact the business for news.' }),
  changeWaiting: () => conflict('CHANGE_WAITING', 'A change to this process is already waiting for approval. Approve, refuse or withdraw it first.'),
  notWaiting: () => conflict('NOT_WAITING', 'This change is no longer waiting for approval.'),
  ownChange: () => new ForbiddenException({ code: 'OWN_CHANGE', message: 'Somebody else has to approve your change.' }),
  notYours: () => new ForbiddenException({ code: 'NOT_YOURS', message: 'Only the person who made this change can withdraw it.' }),
  ownStep: () => new ForbiddenException({ code: 'OWN_STEP', message: 'Somebody else has to check a step you finished.' }),
  notApproved: () => conflict('PROCESS_NOT_APPROVED', 'This process has to be approved before it can be used.'),
  inactive: () => conflict('PROCESS_INACTIVE', 'This process is switched off.'),
  momentOff: (name: string) => new BadRequestException({ code: 'MOMENT_NOT_AVAILABLE', message: `"${name}" needs a feature your business does not have.` }),
  branch: () => new ForbiddenException({ code: 'BRANCH_NOT_ALLOWED', message: "You can't make plans for that branch." }),
  recordNotFound: () => new BadRequestException({ code: 'RECORD_NOT_FOUND', message: 'That record was not found, or you may not see it.' }),
  locationNotFound: () => new BadRequestException({ code: 'LOCATION_NOT_FOUND', message: 'That warehouse was not found.' }),
  productNotFound: () => new BadRequestException({ code: 'PRODUCT_NOT_FOUND', message: 'One of the products was not found.' }),
  alreadyLinked: () => conflict('ALREADY_LINKED', 'That record is already on this plan.'),
  ended: () => conflict('RUN_ENDED', 'This plan has ended.'),
  notStarted: () => conflict('RUN_NOT_STARTED', "This plan hasn't started yet. Start it now, or wait for its day."),
  begun: () => conflict('RUN_BEGUN', 'This plan has already started or was cancelled.'),
  endsBeforeStart: () => new BadRequestException({ code: 'ENDS_BEFORE_START', message: 'The day to finish by is before the day it starts.' }),
  chooseProcess: () => new BadRequestException({ code: 'PROCESS_REQUIRED', message: 'Choose how the work goes.' }),
  notNow: () => conflict('STEP_NOT_CURRENT', 'This step cannot be moved like that now. Refresh to see where the plan stands.'),
  followsRecord: () => conflict('STEP_AUTOMATIC', 'Atlas finished this step from the real record, so it cannot be opened again by hand.'),
  noteNeeded: () => new BadRequestException({ code: 'NOTE_REQUIRED', message: 'Say why in a note.' }),
  nothingShared: () => conflict('NOTHING_TO_SHARE', 'None of the steps are marked for customers to see. Change the process first.'),
};
