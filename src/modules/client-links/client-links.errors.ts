import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';

export const ClientLinkErrors = {
  clientNotFound: () => new NotFoundException({ code: 'CLIENT_NOT_FOUND', message: 'Client not found, or not active.' }),
  noRequests: () => new ForbiddenException({ code: 'TURNED_OFF', message: 'This business does not take deliveries here. Call them.' }),
  noSharing: () => new ForbiddenException({ code: 'TURNED_OFF', message: 'This business does not give out links for customers. Tell them yourself.' }),
  closed: () => new NotFoundException({ code: 'CLIENT_PAGE_CLOSED', message: 'This page is closed. Ask the business for a new link.' }),
  signIn: () => new ForbiddenException({ code: 'CLIENT_SIGN_IN', message: 'Enter your phone number to open this again.' }),
  deliveryNotFound: () => new NotFoundException({ code: 'SHIPMENT_NOT_FOUND', message: 'Delivery not found.' }),
  codeWrong: (left: number) => new BadRequestException({ code: 'CODE_INVALID', message: `That code is wrong. ${left} ${left === 1 ? 'try' : 'tries'} left.` }),
  codeOver: () => new BadRequestException({ code: 'CODE_OVER', message: 'This code no longer works. Ask for a new one.' }),
  codeNotSent: (business: string) => new ServiceUnavailableException({ code: 'CODE_NOT_SENT', message: `The code could not be sent. Ask ${business || 'the business'} for a fresh link.` }),
  tooManyLines: () => new BadRequestException({ code: 'EXPORT_TOO_BIG', message: 'Choose at most three months.' }),
  requestNotFound: () => new NotFoundException({ code: 'REQUEST_NOT_FOUND', message: 'This request was not found.' }),
  decided: () => new ConflictException({ code: 'REQUEST_DECIDED', message: 'Somebody already dealt with this one. Load the page again.' }),
  tooMany: () => new ConflictException({ code: 'TOO_MANY_REQUESTS', message: 'Many of your deliveries still wait for an answer. Send more once these are accepted.' }),
  dayPast: () => new BadRequestException({ code: 'DAY_PAST', message: 'Choose today or a later day.' }),
  noBranch: () => new ConflictException({ code: 'NO_BRANCH', message: 'The business can\'t take requests at the moment. Call them.' }),
  rowWrong: (row: number, name: string, why: string) => new BadRequestException({ code: 'ROW_WRONG', message: `Delivery ${row}, ${name}: ${why}` }),
};
