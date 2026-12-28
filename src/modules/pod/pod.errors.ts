/** Errors only proof of delivery returns. */
import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { qty } from '../../common/numbers';

export const PodErrors = {
  /** Same answer for wrong, expired and used links: never says which. */
  linkInvalid: () => new NotFoundException({ code: 'LINK_INVALID', message: 'This delivery link is not valid any more. Ask the dispatcher for a new one.' }),
  phoneFirst: () => new ConflictException({ code: 'PHONE_FIRST', message: 'Open your page first and say that this is your phone.' }),
  otherPhone: () => new ForbiddenException({ code: 'OTHER_PHONE', message: 'Your page is open on another phone. Ask the office to let this one in.' }),
  askGone: () => new ConflictException({ code: 'ASK_GONE', message: 'Something changed just now. Look again at which phone asks.' }),
  riderNotFound: () => new NotFoundException({ code: 'DRIVER_NOT_FOUND', message: 'Rider not found.' }),
  nothingOnRoad: () => new ConflictException({ code: 'NOTHING_ON_ROAD', message: 'Nothing of yours is on the road now.' }),
  wrongStage: (status: string) =>
    new ConflictException({ code: 'SHIPMENT_INVALID_STATUS', message: `This delivery is ${status.replace('_', ' ')}; that step isn't open now.` }),
  receiverLinkOnly: () => new BadRequestException({ code: 'DRIVER_LINK_ONLY', message: 'Only the rider confirms loading.' }),
  driverOnly: () => new BadRequestException({ code: 'DRIVER_LINK_ONLY', message: 'Only the rider can do this.' }),
  noClient: () => new UnprocessableEntityException({ code: 'NO_CLIENT', message: 'This delivery has no client to send the code to. Take a photo instead, or call the office.' }),
  receiversNotTold: () => new ConflictException({ code: 'RECEIVERS_NOT_TOLD', message: 'Your business tells the client, not the receiver. Turn on "Tell receivers directly" in Settings, to send receivers a link.' }),
  noReceiverPhone: () => new UnprocessableEntityException({ code: 'RECEIVER_PHONE_MISSING', message: "This delivery has no receiver phone number to send the code to." }),
  noCustomerPhone: () => new UnprocessableEntityException({ code: 'CUSTOMER_PHONE_MISSING', message: "The code goes only to a number saved for the customer, and this customer has none. Ask the office to add it." }),
  codeRequired: () => new BadRequestException({ code: 'CODE_REQUIRED', message: 'Ask the receiver for their 4-digit code.' }),
  codeInvalid: (left: number) => new BadRequestException({ code: 'CODE_INVALID', message: `That code is wrong. ${left} ${left === 1 ? 'try' : 'tries'} left.` }),
  codeAttemptsExceeded: () =>
    new HttpException({ code: 'CODE_ATTEMPTS_EXCEEDED', message: 'Too many wrong codes, so the code no longer works for this delivery. Finish it with a photo from where the goods are, or call the office.' }, HttpStatus.TOO_MANY_REQUESTS),
  photoRequired: () => new BadRequestException({ code: 'PHOTO_REQUIRED', message: 'Without the code, take a photo of the goods with the receiver or at the door.' }),
  photoOfPlace: () => new BadRequestException({ code: 'PHOTO_REQUIRED', message: 'Take a photo of the place first. It shows that you were there.' }),
  photoAlways: () => new BadRequestException({ code: 'PHOTO_REQUIRED', message: 'Your business wants a photo of every delivery. Take one of the goods with the receiver or at the door.' }),
  positionRequired: () => new BadRequestException({ code: 'POSITION_REQUIRED', message: 'After too many wrong codes we need to see where you are. Turn on location on this phone and try again, or ask the office to finish this delivery.' }),
  signatureRequired: () => new BadRequestException({ code: 'SIGNATURE_REQUIRED', message: "Enter the receiver's name and signature." }),
  shortageReasonRequired: (line: number, received: number, loaded: number) =>
    new BadRequestException({ code: 'SHORTAGE_REASON_REQUIRED', message: `Line ${line}: ${qty(received)} received of ${qty(loaded)} loaded. Give a reason.` }),
  receivedExceedsLoaded: (line: number, received: number, loaded: number) =>
    new BadRequestException({ code: 'RECEIVED_EXCEEDS_LOADED', message: `Line ${line}: ${qty(received)} received, but only ${qty(loaded)} was loaded.` }),
  recordNotFound: () => new NotFoundException({ code: 'CUSTODY_RECORD_NOT_FOUND', message: 'Custody record not found.' }),
  unknownLine: (id: string) => new BadRequestException({ code: 'SHIPMENT_LINE_NOT_FOUND', message: `Line ${id} isn't on this delivery.` }),
};
