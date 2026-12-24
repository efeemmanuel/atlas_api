import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

export const BillingErrors = {
  tenantNotFound: () => new NotFoundException({ code: 'TENANT_NOT_FOUND', message: 'Business not found.' }),
  invoiceNotFound: () => new NotFoundException({ code: 'INVOICE_NOT_FOUND', message: 'Invoice not found.' }),
  paymentNotFound: () => new NotFoundException({ code: 'PAYMENT_NOT_FOUND', message: 'Payment not found.' }),
  notOpen: (number: string, status: string) => new ConflictException({ code: 'INVOICE_NOT_OPEN', message: `${number} is ${status === 'void' ? 'cancelled' : 'already paid'}.` }),
  hasPayments: (number: string) => new ConflictException({ code: 'INVOICE_HAS_PAYMENTS', message: `${number} has a payment on it. Reverse the payment first.` }),
  tooMuch: (left: string) => new BadRequestException({ code: 'PAYMENT_TOO_BIG', message: `Only ${left} is left to pay on this invoice.` }),
  nothingToBill: () => new BadRequestException({ code: 'NOTHING_TO_BILL', message: 'The invoice must come to more than zero.' }),
  future: () => new BadRequestException({ code: 'DATE_IN_FUTURE', message: 'The payment date can’t be after today.' }),
  past: () => new BadRequestException({ code: 'DATE_IN_PAST', message: 'The next invoice can’t be before today.' }),
  dueBeforeIssue: () => new BadRequestException({ code: 'DUE_BEFORE_ISSUE', message: 'The due date can’t be before the invoice date.' }),
  alreadyReversed: () => new ConflictException({ code: 'ALREADY_REVERSED', message: 'This payment was already reversed.' }),
  noEmail: () => new ConflictException({ code: 'NO_EMAIL', message: 'Nobody to send it to: the business has no owner yet and no billing email.' }),
  notSent: () => new ConflictException({ code: 'NOT_SENT', message: 'The email could not be sent. Check the email provider and try again.' }),
  invalidTimezone: (tz: string) => new BadRequestException({ code: 'INVALID_TIMEZONE', message: `Unknown time zone: ${tz}.` }),
};
