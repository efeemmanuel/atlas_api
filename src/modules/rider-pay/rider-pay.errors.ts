import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

export const RiderPayErrors = {
  riderNotFound: () => new NotFoundException({ code: 'RIDER_NOT_FOUND', message: 'This rider was not found.' }),
  paymentNotFound: () => new NotFoundException({ code: 'RIDER_PAYMENT_NOT_FOUND', message: 'This payment to a rider was not found.' }),
  howMuch: () => new BadRequestException({ code: 'RIDER_PAY_VALUE', message: 'Say how much a rider gets for a delivery.' }),
  tooHigh: () => new BadRequestException({ code: 'RIDER_PAY_PERCENT', message: 'A percentage can be at most 100.' }),
  future: () => new BadRequestException({ code: 'RIDER_PAY_FUTURE', message: 'The day it was paid can’t be later than today.' }),
  nothing: () => new ConflictException({ code: 'RIDER_PAY_NOTHING', message: 'There is nothing to pay this rider any more. Load the page again.' }),
  changed: (now: string) => new ConflictException({ code: 'RIDER_PAY_CHANGED', message: `It is ${now} now, because something changed meanwhile. Load the page again.` }),
  sameReference: (number: string) => new ConflictException({ code: 'RIDER_PAY_SAME_REFERENCE', message: `${number} has the same reference. Is it the same payment?` }),
  alreadyReversed: (number: string) => new ConflictException({ code: 'RIDER_PAY_REVERSED', message: `${number} was already taken back.` }),
};
/** A rate that makes sense, for a rider or for everybody. */
export function checkRate(how: string, value: number) {
  if (how === 'none') return;
  if (!value) throw RiderPayErrors.howMuch();
  if (how === 'percent' && value > 100) throw RiderPayErrors.tooHigh();
}
