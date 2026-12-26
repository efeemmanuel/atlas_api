/**
 * Client routes (signed in, under /api/v1).
 *   GET    /partners?status=&branchId=&q=   partners.view
 *   POST   /partners                              partners.manage  can include addresses
 *   GET    /partners/:id                          partners.view    includes addresses
 *   PATCH  /partners/:id                          partners.manage
 *   POST   /partners/:id/activate | deactivate    partners.manage
 *   POST   /partners/:id/addresses                partners.manage
 *   PATCH  /partners/:id/addresses/:addressId     partners.manage
 *   DELETE /partners/:id/addresses/:addressId     partners.manage
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiNotFoundResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { CreateAddressDto, CreatePartnerDto, ListPartnersQuery, UpdateAddressDto, UpdatePartnerDto } from './dto/partner.dto';
import { PartnersService } from './partners.service';


@ApiTags('Clients')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED' })
@Controller('partners')
export class PartnersController {
  constructor(
    private readonly partners: PartnersService,
  ) {}

  @Get('summary')
  @RequirePermission('partners.view')
  @ApiOperation({ summary: 'Client counts by status' })
  summary(@CurrentUser() user: AuthUser) {
    return this.partners.summary(user.tenantId);
  }

  @Get()
  @RequirePermission('partners.view')
  @ApiOperation({ summary: 'List clients' })
  list(@CurrentUser() user: AuthUser, @Query() query: ListPartnersQuery) {
    return this.partners.list(user.tenantId, query, user.hidden);
  }

  @Post()
  @RequirePermission('partners.manage')
  @ApiOperation({ summary: 'Add a client (with addresses if you like)' })
  @ApiBadRequestResponse({ description: 'INVALID_PHONE or validation errors' })
  @ApiConflictResponse({ description: 'PARTNER_POSSIBLE_DUPLICATE: resend with confirmDuplicate: true to save anyway' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePartnerDto) {
    return this.partners.create(user, dto);
  }

  @Get(':id')
  @RequirePermission('partners.view')
  @ApiOperation({ summary: 'One partner with its addresses' })
  @ApiNotFoundResponse({ description: 'PARTNER_NOT_FOUND' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.partners.getWithAddresses(user.tenantId, id);
  }

  @Patch(':id')
  @RequirePermission('partners.manage')
  @ApiOperation({ summary: 'Edit a partner. Send only the fields to change.' })
  @ApiConflictResponse({ description: 'PARTNER_POSSIBLE_DUPLICATE' })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePartnerDto) {
    return this.partners.update(user, id, dto);
  }

  @Post(':id/activate')
  @RequirePermission('partners.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Activate a partner' })
  activate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.partners.activate(user, id);
  }

  @Post(':id/deactivate')
  @RequirePermission('partners.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Deactivate a partner: stays on past records, can't be used on new ones" })
  deactivate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.partners.deactivate(user, id);
  }

  @Post(':id/addresses')
  @RequirePermission('partners.manage')
  @ApiOperation({ summary: 'Add a billing or delivery address' })
  addAddress(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateAddressDto) {
    return this.partners.addAddress(user, id, dto);
  }

  @Patch(':id/addresses/:addressId')
  @RequirePermission('partners.manage')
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
  @RequirePermission('partners.manage')
  @ApiOperation({ summary: 'Remove an address (past deliveries keep their own copy)' })
  removeAddress(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('addressId', ParseUUIDPipe) addressId: string) {
    return this.partners.removeAddress(user, id, addressId);
  }
}
