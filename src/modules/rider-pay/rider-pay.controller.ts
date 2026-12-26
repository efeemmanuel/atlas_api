/**
 * Paying riders (signed in, under /api/v1). What riders earn is seen only by whoever pays them.
 *
 *   GET   /rider-pay, /rider-pay/riders/:id, /rider-pay/payments, /rider-pay/payments/:id     cash.payout
 *   PUT   /rider-pay/riders/:id     how one rider is paid                                     cash.payout
 *   POST  /rider-pay/payments                                                                 cash.payout
 *   POST  /rider-pay/payments/:id/reverse                                                     cash.payout + money.correct
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { ListRiderPayQuery, PayRiderDto, RateDto, TakeBackDto } from './rider-pay.dto';
import { RiderPayService } from './rider-pay.service';

const PAY = 'cash.payout', PRICES = 'private.prices';
const Id = () => Param('id', ParseUUIDPipe);

@ApiTags('Rider pay')
@ApiBearerAuth()
@Controller('rider-pay')
export class RiderPayController {
  constructor(private readonly pay: RiderPayService, private readonly access: AccessService) {}
  private scope = (user: AuthUser, key = PAY) => this.access.requireScope(user, key);

  @Get() @RequirePermission(PAY, PRICES) @ApiOperation({ summary: 'Riders who are owed something, most first' })
  async owed(@CurrentUser() user: AuthUser, @Query() q: ListRiderPayQuery) { return this.pay.owed(user.tenantId, q, await this.scope(user)); }

  @Get('riders/:id') @RequirePermission(PAY, PRICES) @ApiOperation({ summary: 'How one rider is paid, and what they are owed for' })
  async one(@CurrentUser() user: AuthUser, @Id() id: string) { return this.pay.one(user.tenantId, id, await this.scope(user)); }

  @Put('riders/:id') @RequirePermission(PAY, PRICES) @ApiOperation({ summary: 'Pay one rider another way; counts for deliveries from now on' })
  async setRate(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: RateDto) { return this.pay.setRate(user, id, dto, await this.scope(user)); }

  @Get('payments') @RequirePermission(PAY, PRICES) @ApiOperation({ summary: 'What was paid to riders' })
  async payments(@CurrentUser() user: AuthUser, @Query() q: ListRiderPayQuery) { return this.pay.payments(user.tenantId, q, await this.scope(user)); }

  @Get('payments/:id') @RequirePermission(PAY, PRICES) @ApiOperation({ summary: 'One payment to a rider, with its deliveries' })
  async payment(@CurrentUser() user: AuthUser, @Id() id: string) { return this.pay.payment(user.tenantId, id, await this.scope(user)); }

  @Post('payments') @RequirePermission(PAY, PRICES) @ApiOperation({ summary: 'Write down that a rider was paid everything they are owed' })
  async payRider(@CurrentUser() user: AuthUser, @Body() dto: PayRiderDto) { return this.pay.pay(user, dto, await this.scope(user)); }

  @Post('payments/:id/reverse') @RequirePermission(PAY, 'money.correct', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'It was not paid after all: it is owed again' })
  async takeBack(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: TakeBackDto) { return this.pay.takeBack(user, id, dto.reason, await this.scope(user, 'money.correct')); }
}
