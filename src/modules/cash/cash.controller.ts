/**
 * Cash collected at the door (signed in, under /api/v1). Every route needs the "Cash on delivery" module, and seeing prices.
 *
 *   GET   /cash/summary, /holders, /collections, /clients, /handovers, /handovers/:id, /payouts, /payouts/:id     cash.view
 *   POST  /cash/handovers, /handovers/:id/cancel, /handovers/:id/brought                                          cash.receive
 *   POST  /cash/handovers/:id/confirm, /collections/:id/arrived                                                   cash.confirm
 *   POST  /cash/payouts                                                                                           cash.payout
 *   POST  /cash/handovers/:id/let-off, /collections/:id/correct, /payouts/:id/reverse                             money.correct
 */
import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { NeedsSwitch } from '../access/needs-switch.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { ArrivedDto, CashReasonDto, CashSummaryQuery, ConfirmCashDto, CorrectDto, GiveInDto, ListCashHandoversQuery, ListCollectionsQuery, ListHoldersQuery, ListPayoutsQuery, PayoutDto, SettleShortDto } from './cash.dto';
import { CashService } from './cash.service';

const PRICES = 'private.prices', VIEW = 'cash.view';
const Id = () => Param('id', ParseUUIDPipe);

@ApiTags('Cash on delivery')
@ApiBearerAuth()
@NeedsSwitch('cashAtDoor')
@Controller('cash')
export class CashController {
  constructor(private readonly cash: CashService, private readonly access: AccessService) {}
  private scope = (user: AuthUser, key = VIEW) => this.access.requireScope(user, key);

  @Get('summary') @RequirePermission(VIEW, PRICES) @ApiOperation({ summary: 'Held by drivers, transfers to check, owed to clients, and missing' })
  async summary(@CurrentUser() user: AuthUser, @Query() q: CashSummaryQuery) { return this.cash.summary(user.tenantId, q, await this.scope(user)); }

  @Get('holders') @RequirePermission(VIEW, PRICES) @ApiOperation({ summary: 'Who holds how much, longest first' })
  async holders(@CurrentUser() user: AuthUser, @Query() q: ListHoldersQuery) { return this.cash.holders(user.tenantId, q, await this.scope(user)); }

  @Get('collections') @RequirePermission(VIEW, PRICES) @ApiOperation({ summary: 'What was collected, one row per delivery' })
  async collections(@CurrentUser() user: AuthUser, @Query() q: ListCollectionsQuery) { return this.cash.collections(user.tenantId, q, await this.scope(user)); }

  @Get('clients') @RequirePermission(VIEW, PRICES) @ApiOperation({ summary: 'What each client is owed' })
  async clients(@CurrentUser() user: AuthUser, @Query() q: ListPayoutsQuery) { return this.cash.clients(user.tenantId, q, await this.scope(user)); }

  @Get('handovers') @RequirePermission(VIEW, PRICES) @ApiOperation({ summary: 'Cash given in; amounts are hidden from whoever still counts' })
  async handovers(@CurrentUser() user: AuthUser, @Query() q: ListCashHandoversQuery) { return this.cash.handovers(user, q, await this.scope(user)); }

  @Get('handovers/:id') @RequirePermission(VIEW, PRICES) @ApiOperation({ summary: 'One, with its deliveries and what this person may do' })
  async handover(@CurrentUser() user: AuthUser, @Id() id: string) { return this.cash.handover(user, id, await this.scope(user)); }

  @Get('payouts') @RequirePermission(VIEW, PRICES) @ApiOperation({ summary: 'What was paid to clients' })
  async payouts(@CurrentUser() user: AuthUser, @Query() q: ListPayoutsQuery) { return this.cash.payouts(user.tenantId, q, await this.scope(user)); }

  @Get('payouts/:id') @RequirePermission(VIEW, PRICES) @ApiOperation({ summary: 'One payment to a client, with its deliveries' })
  async payout(@CurrentUser() user: AuthUser, @Id() id: string) { return this.cash.payout(user.tenantId, id, await this.scope(user)); }

  @Post('handovers') @RequirePermission('cash.receive', PRICES) @ApiOperation({ summary: 'A driver gives in cash: the first count' })
  async giveIn(@CurrentUser() user: AuthUser, @Body() dto: GiveInDto) { return this.cash.giveIn(user, dto, await this.scope(user, 'cash.receive')); }

  @Post('handovers/:id/confirm') @RequirePermission('cash.confirm', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The second count, by somebody else' })
  async confirm(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: ConfirmCashDto) { return this.cash.confirm(user, id, dto.counted, await this.scope(user, 'cash.confirm')); }

  @Post('handovers/:id/cancel') @RequirePermission('cash.receive', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The first count was wrong: the cash is with the driver again' })
  async cancel(@CurrentUser() user: AuthUser, @Id() id: string) { return this.cash.cancel(user, id, await this.scope(user, 'cash.receive')); }

  @Post('handovers/:id/brought') @RequirePermission('cash.receive', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The driver brought what was missing, or a part of it. The owners are told' })
  async brought(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: SettleShortDto) { return this.cash.settle(user, id, { ...dto, kind: 'paid' }, await this.scope(user, 'cash.receive')); }

  @Post('handovers/:id/let-off') @RequirePermission('money.correct', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: "Don't ask for what is missing. The owners are told" })
  async letOff(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: SettleShortDto) {
    if (!dto.note) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Say why.' });
    return this.cash.settle(user, id, { ...dto, kind: 'let_off' }, await this.scope(user, 'money.correct'));
  }

  @Post('collections/:id/arrived') @RequirePermission('cash.confirm', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'A transfer was seen in the bank, or never came' })
  async arrived(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: ArrivedDto) { return this.cash.arrived(user, id, dto.arrived, await this.scope(user, 'cash.confirm')); }

  @Post('collections/:id/correct') @RequirePermission('money.correct', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The amount was typed wrong at the door. The owners are told' })
  async correct(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: CorrectDto) { return this.cash.correct(user, id, dto, await this.scope(user, 'money.correct')); }

  @Post('payouts') @RequirePermission('cash.payout', PRICES) @ApiOperation({ summary: 'Pay a client everything that is in the office for them' })
  async pay(@CurrentUser() user: AuthUser, @Body() dto: PayoutDto) { return this.cash.pay(user, dto, await this.scope(user, 'cash.payout')); }

  @Post('payouts/:id/reverse') @RequirePermission('money.correct', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'It was recorded by mistake. The owners are told' })
  async reverse(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: CashReasonDto) { return this.cash.reverse(user, id, dto.reason, await this.scope(user, 'money.correct')); }
}
