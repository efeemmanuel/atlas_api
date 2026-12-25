import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const HireErrors = {
  notFound: () => new NotFoundException({ code: 'HIRE_NOT_FOUND', message: 'This vehicle given out was not found.' }),
  chargeNotFound: () => new NotFoundException({ code: 'HIRE_CHARGE_NOT_FOUND', message: 'This payment day was not found.' }),
  paymentNotFound: () => new NotFoundException({ code: 'PAYMENT_NOT_FOUND', message: 'Payment not found.' }),
  whoRequired: () => new BadRequestException({ code: 'HIRE_WHO_REQUIRED', message: 'Choose who gets the vehicle: a driver or a client.' }),
  firstBeforeStart: () => new BadRequestException({ code: 'HIRE_FIRST_BEFORE_START', message: "The first payment day can't be before the day it went out." }),
  endBeforeStart: () => new BadRequestException({ code: 'HIRE_END_BEFORE_START', message: "It can't come back before the first payment day." }),
  endInPast: () => new BadRequestException({ code: 'HIRE_END_IN_PAST', message: 'That day is over. If the vehicle is back, use "It came back".' }),
  startInFuture: () => new BadRequestException({ code: 'HIRE_START_IN_FUTURE', message: "Write it down on the day it goes out: the date can't be in the future." }),
  tooLongAgo: () => new BadRequestException({ code: 'HIRE_TOO_LONG_AGO', message: 'Choose a first payment day in the last 12 months. For an older arrangement, start with the next payment day.' }),
  alreadyOut: (reg: string, who: string) => new ConflictException({ code: 'VEHICLE_GIVEN_OUT', message: `${reg} is given out to ${who}. Write down that it came back first.` }),
  ended: (number: string) => new ConflictException({ code: 'HIRE_ENDED', message: `${number} has ended.` }),
  backInFuture: () => new BadRequestException({ code: 'DATE_IN_FUTURE', message: "The date can't be in the future." }),
  backBeforeStart: () => new BadRequestException({ code: 'HIRE_BACK_BEFORE_START', message: "It can't come back before it went out." }),
  paidAhead: (cash: string) => new ConflictException({ code: 'HIRE_PAID_AHEAD', message: `${cash} is already paid for days after that date. Take that payment back first, then record what you keep.` }),
  tooMuchMoney: (most: string) => new UnprocessableEntityException({ code: 'PAYMENT_TOO_MUCH', message: `That is too much. At most ${most} can be recorded now.` }),
  nothingOwed: () => new ConflictException({ code: 'NOTHING_OWED', message: 'Everything is paid.' }),
  sameReference: (number: string) => new ConflictException({ code: 'PAYMENT_REFERENCE_USED', message: `${number} already has this reference. Check that the same money isn't recorded twice.` }),
  alreadyReversed: (number: string) => new ConflictException({ code: 'PAYMENT_REVERSED', message: `${number} was already taken back.` }),
  notOpen: () => new ConflictException({ code: 'HIRE_CHARGE_NOT_OPEN', message: 'Nothing is open on this payment day.' }),
  notLetOff: () => new ConflictException({ code: 'HIRE_CHARGE_NOT_LET_OFF', message: 'This payment day was not let off.' }),
};
