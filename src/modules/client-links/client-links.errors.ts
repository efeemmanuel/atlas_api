import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

export const ClientLinkErrors = {
  clientNotFound: () => new NotFoundException({ code: 'CLIENT_NOT_FOUND', message: 'Client not found, or not active.' }),
  closed: () => new NotFoundException({ code: 'CLIENT_PAGE_CLOSED', message: 'This page is closed. Ask the business for a new link.' }),
  requestNotFound: () => new NotFoundException({ code: 'REQUEST_NOT_FOUND', message: 'This request was not found.' }),
  decided: () => new ConflictException({ code: 'REQUEST_DECIDED', message: 'Somebody already dealt with this one. Load the page again.' }),
  tooMany: () => new ConflictException({ code: 'TOO_MANY_REQUESTS', message: 'Many of your deliveries still wait for an answer. Send more once these are accepted.' }),
  dayPast: () => new BadRequestException({ code: 'DAY_PAST', message: 'Choose today or a later day.' }),
  noBranch: () => new ConflictException({ code: 'NO_BRANCH', message: 'The business can\'t take requests at the moment. Call them.' }),
  rowWrong: (row: number, name: string, why: string) => new BadRequestException({ code: 'ROW_WRONG', message: `Delivery ${row}, ${name}: ${why}` }),
};
