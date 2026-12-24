/**
 * Customer and supplier routes (signed in, under /api/v1).
 * Needs the Customers or Suppliers module on (MODULE_DISABLED otherwise).
 *   GET    /partners?role=customer|supplier&tier=&status=&branchId=&q=   partners.view
 *   POST   /partners                              partners.create  can include addresses
 *   POST   /partners/check-duplicate              partners.create  matches on email or phone
 *   GET    /partners/:id                          partners.view    includes addresses
 *   PATCH  /partners/:id                          partners.edit
 *   POST   /partners/:id/activate | deactivate    partners.edit
 *   POST   /partners/:id/addresses                partners.edit
 *   PATCH  /partners/:id/addresses/:addressId     partners.edit
 *   DELETE /partners/:id/addresses/:addressId     partners.edit
 */
import { IsIn } from 'class-validator';
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiNotFoundResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { CheckDuplicateDto, CreateAddressDto, CreatePartnerDto, ListPartnersQuery, UpdateAddressDto, UpdatePartnerDto } from './dto/partner.dto';
import { PhonesService } from './phones.service';
import { PartnersService } from './partners.service';


class RoleSummaryQuery {
  @ApiProperty({ enum: ['customer', 'supplier'] }) @IsIn(['customer', 'supplier'])
  role: 'customer' | 'supplier';
}

@ApiTags('Customers and suppliers')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@Controller('partners')
export class PartnersController {
  constructor(
    private readonly partners: PartnersService,
    private readonly phones: PhonesService,
  ) {}

  @Get('summary')
  @RequirePermission('partners.view')
  @ApiOperation({ summary: 'Customer or supplier counts by status and tier' })
  summary(@CurrentUser() user: AuthUser, @Query() q: RoleSummaryQuery) {
    return this.partners.summary(user.tenantId, q.role);
  }

  @Get()
  @RequirePermission('partners.view')
  @ApiOperation({ summary: 'List customers and suppliers' })
  list(@CurrentUser() user: AuthUser, @Query() query: ListPartnersQuery) {
    return this.partners.list(user.tenantId, query, user.hidden);
  }

  @Post()
  @RequirePermission('partners.create')
  @ApiOperation({ summary: 'Add a customer or supplier (with addresses if you like)' })
  @ApiBadRequestResponse({ description: 'PARTNER_ROLE_REQUIRED, INVALID_PHONE or validation errors' })
  @ApiConflictResponse({ description: 'PARTNER_POSSIBLE_DUPLICATE: resend with confirmDuplicate: true to save anyway' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePartnerDto) {
    return this.partners.create(user, dto);
  }

  @Post('check-duplicate')
  @RequirePermission('partners.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Partners already using this email or phone (to warn while typing)' })
  checkDuplicate(@CurrentUser() user: AuthUser, @Body() dto: CheckDuplicateDto) {
    return this.partners.findDuplicates(user.tenantId, dto);
  }

  @Get(':id')
  @RequirePermission('partners.view')
  @ApiOperation({ summary: 'One partner with its addresses' })
  @ApiNotFoundResponse({ description: 'PARTNER_NOT_FOUND' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.partners.getWithAddresses(user.tenantId, id);
  }

  @Patch(':id')
  @RequirePermission('partners.edit')
  @ApiOperation({ summary: 'Edit a partner. Send only the fields to change.' })
  @ApiConflictResponse({ description: 'PARTNER_POSSIBLE_DUPLICATE' })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePartnerDto) {
    return this.partners.update(user, id, dto);
  }

  @Get(':id/phone-changes')
  @RequirePermission('partners.view')
  @ApiOperation({ summary: 'Numbers that replaced others, and which one delivery codes go to' })
  phoneChanges(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.phones.list(user, id);
  }

  @Post(':id/phone-changes/:changeId/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'An owner says the new number is right, so codes go there at once' })
  confirmPhone(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('changeId', ParseUUIDPipe) changeId: string) {
    return this.phones.confirm(user, id, changeId);
  }

  @Post(':id/activate')
  @RequirePermission('partners.deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Activate a partner' })
  activate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.partners.activate(user, id);
  }

  @Post(':id/deactivate')
  @RequirePermission('partners.deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Deactivate a partner: stays on past records, can't be used on new ones" })
  deactivate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.partners.deactivate(user, id);
  }

  @Post(':id/addresses')
  @RequirePermission('partners.edit')
  @ApiOperation({ summary: 'Add a billing or delivery address' })
  addAddress(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateAddressDto) {
    return this.partners.addAddress(user, id, dto);
  }

  @Patch(':id/addresses/:addressId')
  @RequirePermission('partners.edit')
  @ApiOperation({ summary: 'Edit an address, or make it the default' })
  @ApiNotFoundResponse({ description: 'ADDRESS_NOT_FOUND' })
  updateAddress(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('addressId', ParseUUIDPipe) addressId: string,
    @Body() dto: UpdateAddressDto,
  ) {
    return this.partners.updateAddress(user, id, addressId, dto);
  }

  @Delete(':id/addresses/:addressId')
  @RequirePermission('partners.edit')
  @ApiOperation({ summary: 'Remove an address (past orders keep their own copy)' })
  removeAddress(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('addressId', ParseUUIDPipe) addressId: string) {
    return this.partners.removeAddress(user, id, addressId);
  }
}
