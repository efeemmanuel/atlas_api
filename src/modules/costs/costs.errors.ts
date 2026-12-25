/** Errors only delivery costs return. */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

export const CostErrors = {
  notFound: () => new NotFoundException({ code: 'COST_NOT_FOUND', message: 'Cost not found.' }),
  alreadyReversed: () => new ConflictException({ code: 'COST_ALREADY_REVERSED', message: 'This cost has already been reversed.' }),
  cannotReverseReversal: () => new ConflictException({ code: 'COST_IS_REVERSAL', message: 'A reversal cannot itself be reversed. Add a new cost instead.' }),
  reasonRequired: () => new BadRequestException({ code: 'REVERSAL_REASON_REQUIRED', message: 'Give a reason for reversing this cost.' }),
  typeNotFound: () => new NotFoundException({ code: 'COST_TYPE_NOT_FOUND', message: 'Cost type not found.' }),
  shipmentCancelled: (number: string) => new ConflictException({ code: 'SHIPMENT_CANCELLED', message: `${number} was cancelled; costs can't be added to it.` }),
  undoOnTrip: () => new ConflictException({ code: 'UNDO_ON_TRIP', message: 'This came from a receipt of trip money. Undo it there, under Trip.' }),
};
