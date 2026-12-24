/** Errors only alerts return. */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

export const AlertErrors = {
  notFound: () => new NotFoundException({ code: 'ALERT_NOT_FOUND', message: 'Notification not found.' }),
  closed: () => new ConflictException({ code: 'ALERT_CLOSED', message: 'This notification is already closed.' }),
  noteRequired: () => new BadRequestException({ code: 'CLOSE_NOTE_REQUIRED', message: 'Add a note saying what was done.' }),
};
