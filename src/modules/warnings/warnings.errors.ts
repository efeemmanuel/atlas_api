import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

export const WarningErrors = {
  notFound: () => new NotFoundException({ code: 'WARNING_NOT_FOUND', message: 'This warning was not found.' }),
  closed: () => new ConflictException({ code: 'WARNING_CLOSED', message: 'This warning is closed already.' }),
  aboutYou: () => new ForbiddenException({ code: 'WARNING_ABOUT_YOU', message: 'This is about records you made yourself, so somebody else has to look at it.' }),
};
