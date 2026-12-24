/**
 * Product routes (signed in, under /api/v1). Every route needs the Products module switched on.
 *   GET   /products                    products.view    search name/SKU/barcode, category, status, page
 *   POST  /products                    products.create
 *   GET   /products/:id                products.view
 *   PATCH /products/:id                products.edit
 *   POST  /products/:id/activate       products.edit
 *   POST  /products/:id/deactivate     products.edit
 *   GET   /product-categories          products.view
 *   POST  /product-categories          products.create
 *   PATCH /product-categories/:id      products.edit
 *   GET   /units                       products.view    standard units + this business's own
 *   POST  /units                       products.create
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { JobsService } from '../../common/jobs/jobs.service';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import {
  CreateCategoryDto,
  CreateProductDto,
  CreateUnitDto,
  ListProductsQuery,
  UpdateCategoryDto,
  SetCostsDto, SetPricesDto, UpdateProductDto,
  UpdateUnitDto,
} from './dto/product.dto';
import { ProductsService } from './products.service';

@ApiTags('Products')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@RequireModule('products')
@Controller()
export class ProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly jobs: JobsService,
  ) {}

  // ---------------------------------------------------------------- products

  @Get('products/summary')
  @RequirePermission('products.view')
  @ApiOperation({ summary: 'Product counts: active, inactive, batch-tracked, with expiry, no reorder level' })
  summary(@CurrentUser() user: AuthUser) {
    return this.products.summary(user.tenantId);
  }

  @Get('products')
  @RequirePermission('products.view')
  @ApiOperation({ summary: 'List products' })
  list(@CurrentUser() user: AuthUser, @Query() query: ListProductsQuery) {
    return this.products.list(user.tenantId, query);
  }

  @Post('products')
  @RequirePermission('products.create')
  @ApiOperation({ summary: 'Create a product' })
  @ApiConflictResponse({ description: 'SKU_TAKEN' })
  @ApiBadRequestResponse({ description: 'EXPIRY_NEEDS_BATCH or validation errors' })
  @ApiNotFoundResponse({ description: 'UNIT_NOT_FOUND or CATEGORY_NOT_FOUND' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateProductDto) {
    return this.products.create(user, dto);
  }

  @Put('products/prices')
  @RequirePermission('products.prices', 'private.prices')
  @ApiOperation({ summary: 'Set what products sell for' })
  async prices(@CurrentUser() user: AuthUser, @Body() dto: SetPricesDto) {
    const changed = await this.products.setPrices(user, dto.prices);
    // Theft protection tells the owners, when prices are fixed.
    if (changed.length) await this.jobs.add('protection.prices_changed', { tenantId: user.tenantId, by: user.userId, changed }, { tenantId: user.tenantId });
    return { changed: changed.length };
  }

  @Put('products/costs')
  @RequirePermission('products.prices', 'private.costs')
  @ApiOperation({ summary: 'Set what products cost the business. Goods received at a known cost change it afterwards' })
  costs(@CurrentUser() user: AuthUser, @Body() dto: SetCostsDto) {
    return this.products.setCosts(user, dto.costs);
  }

  @Get('products/:id')
  @RequirePermission('products.view')
  @ApiOperation({ summary: 'One product' })
  @ApiNotFoundResponse({ description: 'PRODUCT_NOT_FOUND' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.products.get(user.tenantId, id);
  }

  @Patch('products/:id')
  @RequirePermission('products.edit')
  @ApiOperation({ summary: 'Edit a product. Send only the fields to change.' })
  @ApiConflictResponse({ description: 'SKU_TAKEN' })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductDto) {
    return this.products.update(user, id, dto);
  }

  @Post('products/:id/activate')
  @RequirePermission('products.deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Activate a product' })
  @ApiConflictResponse({ description: 'PRODUCT_ALREADY_ACTIVE' })
  activate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.products.activate(user, id);
  }

  @Post('products/:id/deactivate')
  @RequirePermission('products.deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Deactivate a product: it stays on past records but can't go on new orders" })
  @ApiConflictResponse({ description: 'PRODUCT_ALREADY_INACTIVE' })
  deactivate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.products.deactivate(user, id);
  }

  // -------------------------------------------------------------- categories

  @Get('product-categories')
  @RequirePermission('products.view')
  @ApiOperation({ summary: 'All categories (use parentId to build the tree)' })
  listCategories(@CurrentUser() user: AuthUser) {
    return this.products.listCategories(user.tenantId);
  }

  @Post('product-categories')
  @RequirePermission('products.setup')
  @ApiOperation({ summary: 'Create a category or sub-category' })
  @ApiConflictResponse({ description: 'CATEGORY_NAME_TAKEN' })
  createCategory(@CurrentUser() user: AuthUser, @Body() dto: CreateCategoryDto) {
    return this.products.createCategory(user, dto);
  }

  @Patch('product-categories/:id')
  @RequirePermission('products.setup')
  @ApiOperation({ summary: 'Rename, move or (de)activate a category' })
  @ApiBadRequestResponse({ description: 'CATEGORY_PARENT_INVALID' })
  updateCategory(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCategoryDto) {
    return this.products.updateCategory(user, id, dto);
  }

  // ------------------------------------------------------------------- units

  @Get('units')
  @RequirePermission('products.view')
  @ApiOperation({ summary: 'Units of measure: standard ones plus your own' })
  listUnits(@CurrentUser() user: AuthUser) {
    return this.products.listUnits(user.tenantId);
  }

  @Post('units')
  @RequirePermission('products.setup')
  @ApiOperation({ summary: 'Add your own unit, e.g. "Bag (50kg)"' })
  @ApiConflictResponse({ description: 'UNIT_CODE_TAKEN' })
  createUnit(@CurrentUser() user: AuthUser, @Body() dto: CreateUnitDto) {
    return this.products.createUnit(user, dto);
  }
  @Patch('units/:code')
  @RequirePermission('products.setup')
  @ApiOperation({ summary: 'Rename your own unit, or change whether it allows part quantities' })
  @ApiConflictResponse({ description: 'UNIT_STANDARD, UNIT_IN_USE' })
  updateUnit(@CurrentUser() user: AuthUser, @Param('code') code: string, @Body() dto: UpdateUnitDto) {
    return this.products.updateUnit(user, code, dto);
  }

  @Delete('units/:code')
  @RequirePermission('products.setup')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove your own unit, when no product uses it' })
  @ApiConflictResponse({ description: 'UNIT_STANDARD, UNIT_IN_USE' })
  removeUnit(@CurrentUser() user: AuthUser, @Param('code') code: string) {
    return this.products.removeUnit(user, code);
  }
}
