/** Every error the inventory module can return. */
import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { displayDate } from '../drivers/drivers.errors';

/** 1234.5 -> "1,234.5" */
export const qty = (n: number) => n.toLocaleString('en', { maximumFractionDigits: 3 });

export const InventoryErrors = {
  insufficient: (available: number, unit: string, product: string, location: string, needed: number) =>
    new ConflictException({
      code: 'STOCK_INSUFFICIENT',
      message: `Only ${qty(available)} ${unit} of ${product} available at ${location}. You need ${qty(needed)}.`,
    }),

  negativeNotAllowed: (product: string, location: string) =>
    new UnprocessableEntityException({
      code: 'NEGATIVE_STOCK_NOT_ALLOWED',
      message: `This adjustment would take ${product} below zero at ${location}.`,
    }),

  batchRequired: (product: string) =>
    new BadRequestException({ code: 'BATCH_REQUIRED', message: `${product} is batch-tracked. Enter a batch number.` }),

  batchNotTracked: (product: string) =>
    new BadRequestException({ code: 'BATCH_NOT_TRACKED', message: `${product} isn't batch-tracked. Leave the batch empty.` }),

  expiryRequired: (product: string) =>
    new BadRequestException({ code: 'EXPIRY_REQUIRED', message: `${product} has expiry dates. Enter the batch expiry date.` }),

  batchExpired: (batch: string, expiresAt: string) =>
    new UnprocessableEntityException({
      code: 'BATCH_EXPIRED',
      message: `Batch ${batch} expired on ${displayDate(expiresAt)} and can't be reserved or shipped.`,
    }),

  batchRecalled: (batch: string) => new UnprocessableEntityException({ code: 'BATCH_RECALLED', message: `Batch ${batch} has been recalled.` }),

  batchAlreadyRecalled: (batch: string) => new ConflictException({ code: 'BATCH_ALREADY_RECALLED', message: `Batch ${batch} is already recalled.` }),

  batchDetailsMismatch: (batch: string, existing: string | null, given: string | null) =>
    new UnprocessableEntityException({
      code: 'BATCH_DETAILS_MISMATCH',
      message: `Batch ${batch} already exists with expiry ${existing ? displayDate(existing) : 'not set'}, not ${given ? displayDate(given) : 'empty'}.`,
    }),

  batchNotFound: () => new NotFoundException({ code: 'BATCH_NOT_FOUND', message: 'Batch not found.' }),

  receiptNotFound: () => new NotFoundException({ code: 'RECEIPT_NOT_FOUND', message: 'Goods receipt not found.' }),

  receiptNotDraft: (number: string, status: string) =>
    new ConflictException({ code: 'RECEIPT_NOT_DRAFT', message: `${number} is already ${status} and can't be edited.` }),

  receiptAlreadyVoided: (number: string) => new ConflictException({ code: 'RECEIPT_ALREADY_VOIDED', message: `${number} was already voided.` }),

  voidWouldGoNegative: (number: string, short: number) =>
    new UnprocessableEntityException({
      code: 'VOID_WOULD_GO_NEGATIVE',
      message: `Can't void ${number}: ${qty(short)} of its units have already left the warehouse.`,
    }),

  receivedInFuture: () => new BadRequestException({ code: 'RECEIVED_DATE_INVALID', message: "The received date can't be in the future." }),

  adjustmentNotFound: () => new NotFoundException({ code: 'ADJUSTMENT_NOT_FOUND', message: 'Stock adjustment not found.' }),

  reasonRequired: () => new BadRequestException({ code: 'ADJUSTMENT_REASON_REQUIRED', message: 'Choose a reason for this adjustment.' }),

  reasonNotFound: () => new NotFoundException({ code: 'ADJUSTMENT_REASON_NOT_FOUND', message: 'Adjustment reason not found.' }),

  reasonNameTaken: (name: string) => new ConflictException({ code: 'ADJUSTMENT_REASON_NAME_TAKEN', message: `A reason named ${name} already exists.` }),

  countedRequired: () =>
    new BadRequestException({ code: 'COUNTED_QUANTITY_REQUIRED', message: 'A count needs the counted quantity on every line.' }),

  openingExists: (location: string) =>
    new ConflictException({ code: 'OPENING_BALANCE_EXISTS', message: `${location} already has opening balances.` }),

  quantityInvalid: () => new BadRequestException({ code: 'QUANTITY_INVALID', message: 'Quantity must be greater than zero.' }),

  wholeNumbersOnly: (product: string, unit: string) =>
    new BadRequestException({ code: 'QUANTITY_INVALID', message: `${product} is counted in ${unit}, which needs whole numbers.` }),

  duplicateLine: (product: string) =>
    new BadRequestException({ code: 'DUPLICATE_LINE', message: `${product} is on more than one line for the same batch.` }),

  stockConflict: () =>
    new ConflictException({ code: 'STOCK_CONFLICT', message: 'Stock changed while you were working. Refresh and try again.' }),
};
