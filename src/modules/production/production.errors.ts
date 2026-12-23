/** Errors only production returns (batch, stock and location errors come from Inventory and Locations). */
import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { qty } from '../inventory/inventory.errors';

export const ProductionErrors = {
  notFound: () => new NotFoundException({ code: 'PRODUCTION_NOT_FOUND', message: 'Production record not found.' }),
  alreadyVoided: (number: string) => new ConflictException({ code: 'PRODUCTION_ALREADY_VOIDED', message: `${number} was already voided.` }),
  voidReasonRequired: () => new BadRequestException({ code: 'VOID_REASON_REQUIRED', message: 'Give a reason for voiding this record.' }),
  voidWouldGoNegative: (number: string, short: number, location: string) =>
    new UnprocessableEntityException({ code: 'VOID_WOULD_GO_NEGATIVE', message: `Can't void ${number}: ${qty(short)} of its units have already left ${location}.` }),
  dateInFuture: () => new BadRequestException({ code: 'PRODUCTION_DATE_IN_FUTURE', message: "Production date can't be in the future." }),
};
