import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

export const MessageErrors = {
  notFound: () => new NotFoundException({ code: 'MESSAGE_NOT_FOUND', message: 'This message was not found, or it was not sent to you.' }),
  shipment: () => new NotFoundException({ code: 'SHIPMENT_NOT_FOUND', message: 'Delivery not found.' }),
  customer: () => new NotFoundException({ code: 'CUSTOMER_NOT_FOUND', message: 'Client not found.' }),
  noClient: () => new ConflictException({ code: 'NO_CLIENT', message: 'This delivery has no client to write to. Add the client first.' }),
  notTheirs: () => new ConflictException({ code: 'NOT_THEIR_DELIVERY', message: "This delivery is not for this client, so they can't be told about it." }),
  refused: (name: string) => new ConflictException({ code: 'CUSTOMER_REFUSED', message: `${name} chose not to get messages. Call them instead.` }),
  noOne: () => new BadRequestException({ code: 'NOBODY_CHOSEN', message: 'Choose who should get it.' }),
  noColleague: () => new BadRequestException({ code: 'COLLEAGUE_NOT_FOUND', message: 'One of these people is no longer in the business. Choose again.' }),
  whatsappNeedsDelivery: () => new BadRequestException({ code: 'WHATSAPP_NEEDS_DELIVERY', message: 'WhatsApp only takes messages about a delivery. Choose the delivery, or use email or SMS.' }),
  justSent: () => new ConflictException({ code: 'JUST_SENT', message: 'The same message was sent less than a minute ago.' }),
  notSent: (why: string) => new BadRequestException({ code: 'MESSAGE_NOT_SENT', message: `The message didn't go. ${why}` }),
  unknownField: (f: string) => new BadRequestException({ code: 'UNKNOWN_FIELD', message: `There is no field called {{${f}}}. Choose one from the list.` }),
};
