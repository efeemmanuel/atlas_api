/** Every error the vehicles module can return. */
import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { displayDate } from '../drivers/drivers.errors';

export const VehicleErrors = {
  driverHasVehicle: (name: string, reg: string) =>
    new ConflictException({ code: 'DRIVER_HAS_VEHICLE', message: `${name} already has ${reg}.` }),

  driverNotActive: (name: string) => new UnprocessableEntityException({ code: 'DRIVER_NOT_ACTIVE', message: `${name} isn't an active rider.` }),

  notFound: () => new NotFoundException({ code: 'VEHICLE_NOT_FOUND', message: 'Vehicle not found.' }),

  registrationTaken: (reg: string, code?: string) =>
    new ConflictException({ code: 'REGISTRATION_TAKEN', message: code ? `${reg} is already registered as ${code}.` : `${reg} is already registered.` }),

  documentExpired: (reg: string, type: string, expiresAt: string) =>
    new UnprocessableEntityException({
      code: 'VEHICLE_DOCUMENT_EXPIRED',
      message: `${reg} can't be assigned: ${type} expired on ${displayDate(expiresAt)}.`,
    }),

  documentMissing: (reg: string, type: string) =>
    new UnprocessableEntityException({ code: 'VEHICLE_DOCUMENT_MISSING', message: `${reg} has no ${type} document on file.` }),

  inMaintenance: (reg: string) => new UnprocessableEntityException({ code: 'VEHICLE_IN_MAINTENANCE', message: `${reg} is in maintenance.` }),

  onTrip: (reg: string) => new UnprocessableEntityException({ code: 'VEHICLE_ON_TRIP', message: `${reg} is on the road.` }),

  onTripManual: () =>
    new UnprocessableEntityException({ code: 'VEHICLE_ON_TRIP', message: '"On the road" is set by deliveries. It can\'t be changed by hand.' }),

  unavailable: (reg: string) => new UnprocessableEntityException({ code: 'VEHICLE_UNAVAILABLE', message: `${reg} is marked unavailable.` }),

  retired: (reg: string) => new UnprocessableEntityException({ code: 'VEHICLE_RETIRED', message: `${reg} is retired.` }),

  notInMaintenance: (reg: string) => new ConflictException({ code: 'VEHICLE_NOT_IN_MAINTENANCE', message: `${reg} isn't in maintenance.` }),

  odometerDecreased: (reading: number, last: number) =>
    new BadRequestException({
      code: 'ODOMETER_DECREASED',
      message: `Odometer reading ${reading.toLocaleString('en')} km is lower than the last reading of ${last.toLocaleString('en')} km.`,
    }),

  intervalRequired: () => new BadRequestException({ code: 'SERVICE_INTERVAL_REQUIRED', message: 'Set an interval in days, kilometres, or both.' }),

  documentTypeNotFound: () => new NotFoundException({ code: 'DOCUMENT_TYPE_NOT_FOUND', message: 'Document type not found.' }),

  documentTypeNameTaken: (name: string) => new ConflictException({ code: 'DOCUMENT_TYPE_NAME_TAKEN', message: `A document type named ${name} already exists.` }),

  documentNotFound: () => new NotFoundException({ code: 'DOCUMENT_NOT_FOUND', message: 'Document not found.' }),

  documentAlreadyReplaced: () => new ConflictException({ code: 'DOCUMENT_ALREADY_REPLACED', message: 'This document has already been replaced by a newer one.' }),

  documentDatesInvalid: () => new BadRequestException({ code: 'DOCUMENT_DATES_INVALID', message: 'The expiry date must be after the issue date.' }),

  scheduleNotFound: () => new NotFoundException({ code: 'SCHEDULE_NOT_FOUND', message: 'Service schedule not found.' }),
};
