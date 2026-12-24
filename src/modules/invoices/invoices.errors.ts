import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const InvoiceErrors = {
  notFound: () => new NotFoundException({ code: 'INVOICE_NOT_FOUND', message: 'Invoice not found.' }),
  paymentNotFound: () => new NotFoundException({ code: 'PAYMENT_NOT_FOUND', message: 'Payment not found.' }),
  orderNotReady: (number: string) => new ConflictException({ code: 'ORDER_NOT_READY', message: `${number} has to be confirmed before it can be invoiced.` }),
  nothingLeft: (number: string) => new ConflictException({ code: 'NOTHING_TO_INVOICE', message: `Everything on ${number} is already on an invoice.` }),
  tooMany: (name: string, left: number) => new UnprocessableEntityException({ code: 'INVOICE_TOO_MUCH', message: `Only ${left} of ${name} is left to invoice.` }),
  lineNotOnOrder: () => new UnprocessableEntityException({ code: 'LINE_NOT_ON_ORDER', message: "One of these products isn't on the order any more. Open the form again." }),
  branch: () => new NotFoundException({ code: 'BRANCH_NOT_FOUND', message: 'Choose one of your branches.' }),
  empty: () => new BadRequestException({ code: 'INVOICE_EMPTY', message: 'Put at least one line on the invoice.' }),
  customerRequired: () => new BadRequestException({ code: 'CUSTOMER_REQUIRED', message: 'Choose the customer and the branch.' }),
  dueBeforeIssue: () => new BadRequestException({ code: 'DUE_BEFORE_ISSUE', message: "The pay-by date can't be before the invoice date." }),
  inFuture: () => new BadRequestException({ code: 'DATE_IN_FUTURE', message: "The date can't be in the future." }),
  alreadyVoid: (number: string) => new ConflictException({ code: 'INVOICE_VOID', message: `${number} is cancelled.` }),
  hasPayments: (number: string) => new ConflictException({ code: 'INVOICE_HAS_PAYMENTS', message: `Money was recorded on ${number}. Reverse that payment first.` }),
  nothingOwed: () => new ConflictException({ code: 'NOTHING_OWED', message: 'This customer owes nothing at the moment.' }),
  tooMuchMoney: (owed: string) => new UnprocessableEntityException({ code: 'PAYMENT_TOO_MUCH', message: `That is more than the ${owed} still owed. Make the invoice first, then record the rest.` }),
  sameReference: (number: string) => new ConflictException({ code: 'PAYMENT_REFERENCE_USED', message: `${number} already has this reference. Check that the same money isn't recorded twice.` }),
  alreadyReversed: (number: string) => new ConflictException({ code: 'PAYMENT_REVERSED', message: `${number} was already reversed.` }),
  noEmail: () => new UnprocessableEntityException({ code: 'CUSTOMER_HAS_NO_EMAIL', message: 'This customer has no email address. Add one on their page first.' }),
};
