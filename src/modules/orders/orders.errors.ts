/** Errors only orders return (product, partner, location and branch errors come from their modules). */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { qty } from '../inventory/inventory.errors';

export const OrderErrors = {
  notFound: () => new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found.' }),
  notDraft: (number: string, status: string) => new ConflictException({ code: 'ORDER_NOT_DRAFT', message: `${number} is ${status} and can't be edited.` }),
  invalidStatus: (number: string, status: string, action: string) =>
    new ConflictException({ code: 'ORDER_INVALID_STATUS', message: `${number} is ${status.replace('_', ' ')} and can't be ${action}.` }),
  hasDeliveries: (number: string) =>
    new ConflictException({ code: 'ORDER_HAS_DELIVERIES', message: `${number} already has deliveries and can't be cancelled. Close the remaining shipments instead.` }),
  insufficient: (line: number, available: number, unit: string, product: string, location: string, needed: number) =>
    new ConflictException({
      code: 'STOCK_INSUFFICIENT',
      message: `Line ${line}: only ${qty(available)} ${unit} of ${product} available at ${location}; order needs ${qty(needed)}.`,
    }),
  discountWaiting: (number: string) =>
    new ConflictException({ code: 'DISCOUNT_WAITING', message: `${number} sells below the price. Somebody else has to approve the discount before it can be confirmed.` }),
  discountRefused: (number: string) =>
    new ConflictException({ code: 'DISCOUNT_REFUSED', message: `The discount on ${number} was refused. Change the prices first.` }),
  noDiscountWaiting: (number: string) => new ConflictException({ code: 'NO_DISCOUNT_WAITING', message: `${number} has no discount waiting for a decision.` }),
  ownDiscount: () => new ForbiddenException({ code: 'OWN_DISCOUNT', message: 'You priced this order, so somebody else decides about the discount.' }),
  shipFromRequired: (line: number) => new BadRequestException({ code: 'SHIP_FROM_REQUIRED', message: `Line ${line}: choose the warehouse this ships from.` }),
  deliveryWindowInvalid: () => new BadRequestException({ code: 'DELIVERY_WINDOW_INVALID', message: "Delivery 'to' date must be after the 'from' date." }),
  cancelReasonRequired: () => new BadRequestException({ code: 'CANCEL_REASON_REQUIRED', message: 'Give a reason for cancelling.' }),
  addressRequired: (customer: string) =>
    new BadRequestException({ code: 'ADDRESS_REQUIRED', message: `${customer} has no delivery address. Add one or choose an address.` }),
  addressNotFound: () => new NotFoundException({ code: 'ADDRESS_NOT_FOUND', message: "Address not found for this customer." }),
};
