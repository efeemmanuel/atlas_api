/** Errors only staff management returns. */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

const bad = (code: string, message: string) => new BadRequestException({ code, message });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const days = (n: number) => (n === 1 ? '1 day' : `${n} days`);

export const StaffErrors = {
  notStaff: () => new ForbiddenException({ code: 'NOT_STAFF', message: 'This is only for the people who work here.' }),
  personNotFound: () => new NotFoundException({ code: 'PERSON_NOT_FOUND', message: 'This person was not found, or you may not see them.' }),
  departmentNotFound: () => new NotFoundException({ code: 'DEPARTMENT_NOT_FOUND', message: 'Department not found.' }),
  teamNotFound: () => new NotFoundException({ code: 'TEAM_NOT_FOUND', message: 'Team not found.' }),
  leaveNotFound: () => new NotFoundException({ code: 'LEAVE_NOT_FOUND', message: 'This leave request was not found, or you may not see it.' }),
  typeNotFound: () => new NotFoundException({ code: 'LEAVE_TYPE_NOT_FOUND', message: 'Choose a kind of leave from the list.' }),
  nameTaken: (name: string) => conflict('NAME_TAKEN', `There is already one called ${name}.`),
  departmentInUse: (n: number) => conflict('DEPARTMENT_IN_USE', `${n === 1 ? '1 person is' : `${n} people are`} still in this department. Move them first.`),
  notActive: () => bad('PERSON_NOT_ACTIVE', 'Choose somebody who can still sign in.'),
  ownManager: () => bad('OWN_MANAGER', 'Nobody can be their own line manager.'),
  managerLoop: (name: string) => bad('MANAGER_LOOP', `${name} already works under this person, so they can't be their line manager too.`),
  branchNotFound: () => bad('BRANCH_NOT_FOUND', 'Branch not found.'),
  datesBackwards: () => bad('DATES_BACKWARDS', 'The last day is before the first day.'),
  tooLong: () => bad('LEAVE_TOO_LONG', 'One request can cover a year at most.'),
  tooFarBack: () => bad('LEAVE_TOO_FAR_BACK', 'Leave can start 30 days ago at the earliest.'),
  inThePast: () => bad('IN_THE_PAST', "That is already over. Choose today or a later day."),
  noWorkingDays: () => bad('NO_WORKING_DAYS', 'There is no working day in those dates.'),
  notEnough: (name: string, left: number, asked: number, year: string) => bad('LEAVE_NOT_ENOUGH', `You asked for ${days(asked)} of ${name.toLowerCase()} in ${year} and have ${days(Math.max(0, left))} left.`),
  overlaps: (number: string) => conflict('LEAVE_OVERLAPS', `You already have leave on some of those days (${number}).`),
  reliefNeeded: () => bad('RELIEF_NEEDED', 'Choose who takes over while you are away.'),
  reliefSelf: () => bad('RELIEF_SELF', 'Choose somebody else to take over.'),
  reliefAway: (name: string) => conflict('RELIEF_AWAY', `${name} is away on some of those days. Choose somebody else.`),
  ownRequest: () => new ForbiddenException({ code: 'OWN_REQUEST', message: 'Somebody else has to decide about your own leave.' }),
  notYours: () => new ForbiddenException({ code: 'NOT_YOURS', message: 'Only the person who asked can cancel this.' }),
  notDecider: () => new ForbiddenException({ code: 'NOT_DECIDER', message: 'Only their line manager, or somebody who may approve leave, can decide this.' }),
  decided: () => conflict('LEAVE_DECIDED', 'This request is no longer waiting. Refresh to see what happened.'),
  sayWhy: () => bad('SAY_WHY', 'Say why, so they know what to do next.'),
  over: () => conflict('LEAVE_OVER', 'This leave is already over.'),
  alreadyOut: () => conflict('ALREADY_OUT', 'You are already out of office on some of those days. Say you are back first.'),
  notOut: () => conflict('NOT_OUT', 'You are not out of office.'),
};
