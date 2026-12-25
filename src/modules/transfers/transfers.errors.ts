/** Errors only transfers return (stock, batch and location errors come from Inventory and Locations). */
import { BadRequestException, ConflictException } from '@nestjs/common';
import { qty } from '../inventory/inventory.errors';

export const TransferErrors = {
  sameLocation: () => new BadRequestException({ code: 'TRANSFER_SAME_LOCATION', message: 'Goods can only move to a different warehouse.' }),

  notOnTheWay: (number: string) => new ConflictException({ code: 'TRANSFER_INVALID_STATUS', message: `${number} is not on its way any more.` }),

  receiveExceeds: (line: number, receiving: number, sent: number) =>
    new BadRequestException({ code: 'RECEIVE_EXCEEDS_DISPATCHED', message: `Line ${line}: receiving ${qty(receiving)}, but only ${qty(sent)} was sent.` }),

  shortfallReasonRequired: (line: number, received: number, sent: number) =>
    new BadRequestException({ code: 'SHORTFALL_REASON_REQUIRED', message: `Line ${line}: received ${qty(received)} of ${qty(sent)}. Give a reason for the ${qty(sent - received)} missing.` }),
};
