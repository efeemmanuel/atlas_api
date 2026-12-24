/** Errors only theft protection returns (product, batch, warehouse and reason errors come from Inventory). */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { qty } from '../inventory/inventory.errors';

export const LossErrors = {
  notFound: () => new NotFoundException({ code: 'LOSS_NOT_FOUND', message: 'Report not found.' }),
  switchedOff: () => new ConflictException({ code: 'LOSS_REPORTS_OFF', message: 'This business adjusts stock directly. Use Adjust stock.' }),
  photoRequired: () => new BadRequestException({ code: 'LOSS_PHOTO_REQUIRED', message: 'Add a photo of the damaged goods.' }),
  photoInvalid: () => new BadRequestException({ code: 'LOSS_PHOTO_INVALID', message: 'Choose a photo (JPG, PNG or WebP) of at most 3 MB.' }),
  photoUsed: (number: string) => new ConflictException({ code: 'LOSS_PHOTO_USED', message: `This same photo was already used for ${number}. Take a new one.` }),
  photoNotFound: () => new NotFoundException({ code: 'LOSS_PHOTO_NOT_FOUND', message: 'Photo not found. Add it again.' }),
  nothingDiffers: () => new BadRequestException({ code: 'NOTHING_DIFFERS', message: 'What you counted is what Atlas already says. There is nothing to report.' }),
  notEnough: (product: string, available: number, unit: string, location: string) =>
    new UnprocessableEntityException({ code: 'LOSS_NOT_ENOUGH', message: `Only ${qty(available)} ${unit} of ${product} at ${location} isn't held for an order or another report.` }),
  wrongStep: (number: string, status: string) => new ConflictException({ code: 'LOSS_WRONG_STEP', message: `${number} is ${status.replace('_', ' ')}. That can't be done now.` }),
  ownReport: () => new ForbiddenException({ code: 'LOSS_OWN_REPORT', message: 'You had a hand in this report, so somebody else has to do this.' }),
  notWitness: () => new ForbiddenException({ code: 'LOSS_NOT_WITNESS', message: "You can't confirm reports at this branch." }),
  outsideOnly: () => new ForbiddenException({ code: 'LOSS_OUTSIDE_ONLY', message: 'Somebody from outside this branch decides about it.' }),
  notDecider: () => new ForbiddenException({ code: 'LOSS_NOT_DECIDER', message: "You can't decide about reports at this branch." }),
  notYours: () => new ForbiddenException({ code: 'LOSS_NOT_YOURS', message: 'Only whoever reported it can take it back, before anybody has confirmed it.' }),
};
