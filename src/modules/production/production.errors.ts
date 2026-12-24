/** Errors only production returns (batch, stock and location errors come from Inventory and Locations). */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { qty } from '../inventory/inventory.errors';

export const ProductionErrors = {
  notFound: () => new NotFoundException({ code: 'PRODUCTION_NOT_FOUND', message: 'Production record not found.' }),
  alreadyVoided: (number: string) => new ConflictException({ code: 'PRODUCTION_ALREADY_VOIDED', message: `${number} was already voided.` }),
  voidReasonRequired: () => new BadRequestException({ code: 'VOID_REASON_REQUIRED', message: 'Give a reason for voiding this record.' }),
  voidWouldGoNegative: (number: string, short: number, location: string) =>
    new UnprocessableEntityException({ code: 'VOID_WOULD_GO_NEGATIVE', message: `Can't void ${number}: ${qty(short)} of its units have already left ${location}.` }),
  dateInFuture: () => new BadRequestException({ code: 'PRODUCTION_DATE_IN_FUTURE', message: "Production date can't be in the future." }),
  materialShort: (name: string, unit: string, location: string, available: number, needed: number) =>
    new UnprocessableEntityException({ code: 'MATERIAL_SHORT', message: `Only ${qty(available)} ${unit} of ${name} at ${location}; this needs ${qty(needed)}.` }),
  notOnRecipe: () => new UnprocessableEntityException({ code: 'MATERIAL_NOT_ON_RECIPE', message: "One of these materials isn't on the recipe any more. Open the form again to see the recipe as it is now." }),
  nothingUsed: () => new BadRequestException({ code: 'MATERIALS_REQUIRED', message: 'Enter what was used.' }),
  reasonNeeded: (name: string, expected: number, unit: string) => new BadRequestException({ code: 'MATERIAL_REASON_REQUIRED', message: `The recipe says ${qty(expected)} ${unit} of ${name}. Say why it was different.` }),
  reportExtra: (name: string, unit: string, most: number) =>
    new ConflictException({ code: 'REPORT_LOSS', message: `At most ${qty(most)} ${unit} of ${name} belongs in this. Report what was lost or damaged on top of that under Damage & losses, so somebody else can look at it.` }),
};

export const RecipeErrors = {
  notFound: () => new NotFoundException({ code: 'RECIPE_NOT_FOUND', message: 'Recipe not found.' }),
  containsItself: (name: string) => new UnprocessableEntityException({ code: 'RECIPE_CIRCLE', message: `${name} would be made of itself. Take out the material that already needs it.` }),
  alreadyWaiting: (version: number) => new ConflictException({ code: 'RECIPE_WAITING', message: `Version ${version} of this recipe still waits for approval. Decide about it or take it back first.` }),
  notWaiting: () => new ConflictException({ code: 'RECIPE_NOT_WAITING', message: 'This recipe is no longer waiting for approval.' }),
  notInUse: () => new ConflictException({ code: 'RECIPE_NOT_IN_USE', message: 'This recipe is not in use.' }),
  ownRecipe: () => new ForbiddenException({ code: 'OWN_RECIPE', message: 'You wrote this recipe, so somebody else decides about it.' }),
  onlyAuthor: () => new ForbiddenException({ code: 'NOT_YOUR_RECIPE', message: 'Only whoever sent this recipe can take it back.' }),
  reasonRequired: () => new BadRequestException({ code: 'REASON_REQUIRED', message: 'Say why.' }),
};
