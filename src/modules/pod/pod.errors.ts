/** Errors only proof of delivery returns. */
import { BadRequestException, ConflictException, HttpException, HttpStatus, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { qty } from '../inventory/inventory.errors';

export const PodErrors = {
  /** Same answer for wrong, expired and used links: never says which. */
  linkInvalid: () => new NotFoundException({ code: 'LINK_INVALID', message: 'This delivery link is not valid any more. Ask the dispatcher for a new one.' }),
  wrongStage: (status: string) =>
    new ConflictException({ code: 'SHIPMENT_INVALID_STATUS', message: `This shipment is ${status.replace('_', ' ')}; that step isn't open now.` }),
  receiverLinkOnly: () => new BadRequestException({ code: 'DRIVER_LINK_ONLY', message: 'Only the driver confirms loading.' }),
  driverOnly: () => new BadRequestException({ code: 'DRIVER_LINK_ONLY', message: 'Only the driver shares a position.' }),
  noReceiverPhone: () => new UnprocessableEntityException({ code: 'RECEIVER_PHONE_MISSING', message: "This shipment has no receiver phone number to send the code to." }),
  noCustomerPhone: () => new UnprocessableEntityException({ code: 'CUSTOMER_PHONE_MISSING', message: "The code goes only to a number saved for the customer, and this customer has none. Ask the office to add it." }),
  codeRequired: () => new BadRequestException({ code: 'CODE_REQUIRED', message: 'Enter the code sent to the receiver.' }),
  codeInvalid: (left: number) => new BadRequestException({ code: 'CODE_INVALID', message: `That code is wrong. ${left} ${left === 1 ? 'try' : 'tries'} left.` }),
  codeExpired: () => new BadRequestException({ code: 'CODE_EXPIRED', message: 'That code has expired. Send a new one.' }),
  codeAttemptsExceeded: () =>
    new HttpException({ code: 'CODE_ATTEMPTS_EXCEEDED', message: 'Too many wrong codes. Send a new one.' }, HttpStatus.TOO_MANY_REQUESTS),
  signatureRequired: () => new BadRequestException({ code: 'SIGNATURE_REQUIRED', message: "Enter the receiver's name and signature." }),
  shortageReasonRequired: (line: number, received: number, loaded: number) =>
    new BadRequestException({ code: 'SHORTAGE_REASON_REQUIRED', message: `Line ${line}: ${qty(received)} received of ${qty(loaded)} loaded. Give a reason.` }),
  receivedExceedsLoaded: (line: number, received: number, loaded: number) =>
    new BadRequestException({ code: 'RECEIVED_EXCEEDS_LOADED', message: `Line ${line}: ${qty(received)} received, but only ${qty(loaded)} was loaded.` }),
  recordNotFound: () => new NotFoundException({ code: 'CUSTODY_RECORD_NOT_FOUND', message: 'Custody record not found.' }),
  unknownLine: (id: string) => new BadRequestException({ code: 'SHIPMENT_LINE_NOT_FOUND', message: `Line ${id} isn't on this shipment.` }),
};
