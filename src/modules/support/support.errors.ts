import { ConflictException, NotFoundException } from '@nestjs/common';

export const SupportErrors = {
  notFound: () => new NotFoundException({ code: 'SUPPORT_REQUEST_NOT_FOUND', message: 'Support request not found.' }),
  alreadySolved: () => new ConflictException({ code: 'ALREADY_SOLVED', message: 'This request is already marked as solved.' }),
};
