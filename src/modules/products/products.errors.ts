/** Every error the products module can return. */
import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const ProductErrors = {
  skuTaken: (sku: string, usedBy?: string) =>
    new ConflictException({ code: 'SKU_TAKEN', message: usedBy ? `SKU ${sku} is already used by ${usedBy}.` : `SKU ${sku} is already in use.` }),

  productNotFound: () => new NotFoundException({ code: 'PRODUCT_NOT_FOUND', message: 'Product not found.' }),

  productInactive: (name: string) =>
    new UnprocessableEntityException({ code: 'PRODUCT_INACTIVE', message: `${name} is inactive and can't be added to new orders.` }),

  alreadyActive: (name: string) => new ConflictException({ code: 'PRODUCT_ALREADY_ACTIVE', message: `${name} is already active.` }),

  alreadyInactive: (name: string) => new ConflictException({ code: 'PRODUCT_ALREADY_INACTIVE', message: `${name} is already inactive.` }),

  expiryNeedsBatch: () => new BadRequestException({ code: 'EXPIRY_NEEDS_BATCH', message: 'Turn on batch tracking to record expiry dates.' }),

  categoryNameTaken: (name: string) => new ConflictException({ code: 'CATEGORY_NAME_TAKEN', message: `A category named ${name} already exists.` }),

  categoryNotFound: (name?: string) =>
    new NotFoundException({ code: 'CATEGORY_NOT_FOUND', message: name ? `Category "${name}" doesn't exist.` : 'Category not found.' }),

  categoryParentInvalid: () =>
    new BadRequestException({ code: 'CATEGORY_PARENT_INVALID', message: "A category can't be inside itself or one of its own sub-categories." }),

  unitCodeTaken: (code: string) => new ConflictException({ code: 'UNIT_CODE_TAKEN', message: `Unit code ${code} is already in use.` }),

  unitStandard: (code: string) => new ConflictException({ code: 'UNIT_STANDARD', message: `${code} is a standard unit and can't be changed.` }),

  unitInUse: (code: string, what: string) => new ConflictException({ code: 'UNIT_IN_USE', message: `Products use ${code}, so ${what}.` }),

  unitNotFound: (code: string) => new NotFoundException({ code: 'UNIT_NOT_FOUND', message: `Unit "${code}" doesn't exist.` }),
};
