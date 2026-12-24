/**
 * Transfer routes (signed in, under /api/v1). Every route needs the "Transfers" module on.
 * You see a transfer if its source or destination is in your branches.
 *
 *   GET  /transfers?status=&sourceLocationId=&destinationLocationId=&direction=incoming|outgoing   transfers.view
 *   POST /transfers                     transfers.create   (draft; source in your scope)
 *   GET  /transfers/:id                 transfers.view
 *   PATCH /transfers/:id                transfers.create   (draft only)
 *   POST /transfers/:id/confirm         transfers.create   (reserves stock at the source)
 *   POST /transfers/:id/dispatch        transfers.dispatch (stock leaves the source)
 *   POST /transfers/:id/receive         transfers.receive  (destination in your scope)
 *   POST /transfers/:id/cancel          transfers.create   { reason } (draft or confirmed only)
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { SettingsService } from '../settings/settings.service';
import { CancelTransferDto, CreateTransferDto, DispatchTransferDto, ListTransfersQuery, ReceiveTransferDto, UpdateTransferDto } from './dto/transfer.dto';
import { TransfersService } from './transfers.service';

const VIEW = 'transfers.view';
const CREATE = 'transfers.create';

@ApiTags('Transfers')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@RequireModule('transfers')
@Controller('transfers')
export class TransfersController {
  constructor(
    private readonly transfers: TransfersService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
  ) {}

  private scope(user: AuthUser, permission: string) {
    return this.access.requireScope(user, permission);
  }

  @Get()
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Transfers in or out of your branches, newest first' })
  async list(@CurrentUser() user: AuthUser, @Query() q: ListTransfersQuery) {
    return this.transfers.list(user.tenantId, q, await this.scope(user, VIEW));
  }

  @Post()
  @RequirePermission(CREATE)
  @ApiOperation({ summary: 'Create a draft transfer' })
  @ApiBadRequestResponse({ description: 'TRANSFER_SAME_LOCATION' })
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateTransferDto) {
    return this.transfers.create(user, dto, await this.scope(user, CREATE));
  }

  @Get(':id')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'One transfer with its lines and quantity in transit' })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.transfers.get(user.tenantId, id, await this.scope(user, VIEW));
  }

  @Patch(':id')
  @RequirePermission(CREATE)
  @ApiOperation({ summary: 'Edit a draft. Sending lines replaces all lines.' })
  @ApiConflictResponse({ description: 'TRANSFER_NOT_DRAFT' })
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTransferDto) {
    return this.transfers.update(user, id, dto, await this.scope(user, CREATE));
  }

  @Post(':id/confirm')
  @RequirePermission('transfers.confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm: reserves the stock at the source' })
  @ApiConflictResponse({ description: 'STOCK_INSUFFICIENT or TRANSFER_INVALID_STATUS' })
  async confirm(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.transfers.confirm(user, id, await this.scope(user, 'transfers.confirm'));
  }

  @Post(':id/dispatch')
  @RequirePermission('transfers.dispatch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Dispatch: stock leaves the source (lines left out go in full)' })
  async dispatch(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DispatchTransferDto) {
    await this.settings.assertNoCheckRequired(user.tenantId, 'checkTransferDispatch');
    return this.transfers.dispatch(user, id, dto, await this.scope(user, 'transfers.dispatch'));
  }

  @Post(':id/receive')
  @RequirePermission('transfers.receive')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Receive at the destination (lines left out arrive in full; a shortfall needs a reason)' })
  @ApiForbiddenResponse({ description: 'NOT_DESTINATION_SCOPE' })
  async receive(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReceiveTransferDto) {
    const receiveScope = await this.scope(user, 'transfers.receive');
    await this.settings.assertNoCheckRequired(user.tenantId, 'checkTransferReceive');
    return this.transfers.receive(user, id, dto, receiveScope, await this.access.requireScope(user, VIEW).catch(() => receiveScope));
  }

  @Post(':id/cancel')
  @RequirePermission('transfers.cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel a draft or confirmed transfer (releases reserved stock)' })
  async cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelTransferDto) {
    return this.transfers.cancel(user, id, dto.reason, await this.scope(user, 'transfers.cancel'));
  }
}
