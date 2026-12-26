/** Every error the drivers module can return. */
import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

/** "2026-12-03" -> "3 Dec 2026" */
export const displayDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export const DriverErrors = {
  notFound: () => new NotFoundException({ code: 'DRIVER_NOT_FOUND', message: 'Rider not found.' }),

  licenceTaken: (licence: string, usedBy?: string) =>
    new ConflictException({
      code: 'LICENCE_NUMBER_TAKEN',
      message: usedBy ? `Licence ${licence} is already registered to ${usedBy}.` : `Licence ${licence} is already registered.`,
    }),

  licenceExpired: (name: string, expiresAt: string) =>
    new UnprocessableEntityException({
      code: 'LICENCE_EXPIRED',
      message: `${name}'s licence expired on ${displayDate(expiresAt)} and can't be assigned.`,
    }),

  licenceDatesInvalid: () =>
    new BadRequestException({ code: 'LICENCE_DATES_INVALID', message: 'The licence expiry date must be after the issue date.' }),

  notActive: (name: string, status: string, reason?: string | null) =>
    new UnprocessableEntityException({ code: 'DRIVER_NOT_ACTIVE', message: `${name} is ${status}${reason ? `: ${reason}` : ''}.` }),

  onTrip: (name: string) => new UnprocessableEntityException({ code: 'DRIVER_ON_TRIP', message: `${name} is on the road.` }),

  offDuty: (name: string) => new UnprocessableEntityException({ code: 'DRIVER_OFF_DUTY', message: `${name} is off duty.` }),

  onTripManual: () =>
    new UnprocessableEntityException({
      code: 'DRIVER_ON_TRIP',
      message: '"On the road" is set by deliveries. It can\'t be changed by hand.',
    }),

  suspensionReasonRequired: () =>
    new BadRequestException({ code: 'SUSPENSION_REASON_REQUIRED', message: 'Give a reason for suspending this rider.' }),

  alreadySuspended: (name: string) => new ConflictException({ code: 'DRIVER_ALREADY_SUSPENDED', message: `${name} is already suspended.` }),

  alreadyInactive: (name: string) => new ConflictException({ code: 'DRIVER_ALREADY_INACTIVE', message: `${name} is already inactive.` }),

  alreadyActive: (name: string) => new ConflictException({ code: 'DRIVER_ALREADY_ACTIVE', message: `${name} is already active.` }),
};
