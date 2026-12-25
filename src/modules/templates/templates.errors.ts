import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

const bad = (code: string, message: string) => new BadRequestException({ code, message });
export const TemplateErrors = {
  kindNotFound: () => new NotFoundException({ code: 'MESSAGE_KIND_NOT_FOUND', message: 'Message not found.' }),
  notFound: () => new NotFoundException({ code: 'TEMPLATE_NOT_FOUND', message: 'Template not found.' }),
  sendNotFound: () => new NotFoundException({ code: 'SEND_NOT_FOUND', message: 'Message not found.' }),
  wrong: (problems: string[]) => bad('TEMPLATE_NOT_READY', problems.join(' ')),
  notByHand: () => bad('NOT_BY_HAND', 'Atlas sends this message by itself. Only your own messages are sent by hand.'),
  noSms: () => bad('NO_SMS_TEST', 'Only emails can be tried out this way.'),
  testNotSent: (why: string) => bad('TEST_NOT_SENT', `The email didn't go. ${why}`),
  inUse: () => new ConflictException({ code: 'TEMPLATE_IN_USE', message: 'This template is in use. Go back to the standard one, or use another, before you delete it.' }),
  waiting: () => new ConflictException({ code: 'TEMPLATE_WAITING', message: 'A message with this template still has to go out. Cancel it first.' }),
  nobody: () => bad('NOBODY_TO_SEND_TO', 'Nobody you chose can get it: people need an email address, and customers must have agreed to get news.'),
  badDay: () => bad('BAD_DAY', 'Choose a time in the coming year.'),
  tooLate: () => new ConflictException({ code: 'ALREADY_GOING', message: 'It is already going out.' }),
  audience: () => bad('WRONG_AUDIENCE', 'Choose who gets it.'),
};
