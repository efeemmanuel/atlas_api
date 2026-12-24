/** Errors only transfers return (stock, batch and location errors come from Inventory and Locations). */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { qty } from '../inventory/inventory.errors';

export const TransferErrors = {
  notFound: () => new NotFoundException({ code: 'TRANSFER_NOT_FOUND', message: 'Transfer not found.' }),

  sameLocation: () => new BadRequestException({ code: 'TRANSFER_SAME_LOCATION', message: 'Source and destination must be different warehouses.' }),

  notDraft: (number: string, status: string) =>
    new ConflictException({ code: 'TRANSFER_NOT_DRAFT', message: `${number} is ${status} and can't be edited.` }),

  invalidStatus: (number: string, status: string, action: string) =>
    new ConflictException({
      code: 'TRANSFER_INVALID_STATUS',
      message:
        status === 'dispatched' && action === 'cancelled'
          ? `${number} is dispatched and can't be cancelled. The destination must receive it.`
          : `${number} is ${status} and can't be ${action}.`,
    }),

  dispatchExceeds: (line: number, dispatching: number, requested: number) =>
    new BadRequestException({ code: 'DISPATCH_EXCEEDS_REQUESTED', message: `Line ${line}: dispatching ${qty(dispatching)}, but only ${qty(requested)} was requested.` }),

  receiveExceeds: (line: number, receiving: number, dispatched: number) =>
    new BadRequestException({ code: 'RECEIVE_EXCEEDS_DISPATCHED', message: `Line ${line}: receiving ${qty(receiving)}, but only ${qty(dispatched)} was dispatched.` }),

  shortfallReasonRequired: (line: number, received: number, dispatched: number) =>
    new BadRequestException({
      code: 'SHORTFALL_REASON_REQUIRED',
      message: `Line ${line}: received ${qty(received)} of ${qty(dispatched)}. Give a reason for the ${qty(dispatched - received)} missing.`,
    }),

  notDestinationScope: (location: string) =>
    new ForbiddenException({ code: 'NOT_DESTINATION_SCOPE', message: `You can't receive into ${location}.` }),

  unknownLine: (id: string) => new BadRequestException({ code: 'TRANSFER_LINE_NOT_FOUND', message: `Line ${id} isn't on this transfer.` }),

  batchOverrideReasonRequired: (product: string, suggested: string) =>
    new BadRequestException({
      code: 'BATCH_OVERRIDE_REASON_REQUIRED',
      message: `${product}: batch ${suggested} expires first. Give a reason for choosing a different batch.`,
    }),

  linkedToShipment: (number: string) =>
    new ConflictException({ code: 'LINKED_TO_SHIPMENT', message: `${number} is carried by a shipment. Dispatch it from the shipment.` }),

  cancelReasonRequired: () => new BadRequestException({ code: 'CANCEL_REASON_REQUIRED', message: 'Give a reason for cancelling.' }),
};
