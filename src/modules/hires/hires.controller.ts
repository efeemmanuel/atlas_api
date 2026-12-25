/**
 * Vehicles given out (signed in, under /api/v1). Every route needs the "Vehicles given out" module, and seeing prices.
 *
 *   GET  /hires, /hires/summary, /hires/:id                    hires.view
 *   POST /hires/preview, /hires, /hires/:id/end, PATCH /hires/:id     hires.manage
 *   POST /hires/:id/payments                                   hires.pay
 *   POST /hires/:id/payments/:payment/reverse, /hires/:id/charges/:charge/let-off, /ask-again     hires.forgive
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { ChangeHireDto, EndHireDto, GiveOutDto, HireReasonDto, HireSummaryQuery, HireTermsDto, ListHiresQuery, PayHireDto } from './hires.dto';
import { HiresService } from './hires.service';

const PRICES = 'private.prices';

@ApiTags('Vehicles given out')
@ApiBearerAuth()
@RequireModule('hires')
@Controller('hires')
export class HiresController {
  constructor(private readonly hires: HiresService, private readonly access: AccessService) {}
  private scope = (user: AuthUser, key: string) => this.access.requireScope(user, key);

  @Get() @RequirePermission('hires.view', PRICES) @ApiOperation({ summary: 'Who has which vehicle and what they owe; those who are late first' })
  async list(@CurrentUser() user: AuthUser, @Query() q: ListHiresQuery) {
    return this.hires.list(user.tenantId, q, await this.scope(user, 'hires.view'));
  }

  @Get('summary') @RequirePermission('hires.view', PRICES) @ApiOperation({ summary: 'How many are out, owed, late, and received this month' })
  async summary(@CurrentUser() user: AuthUser, @Query() q: HireSummaryQuery) {
    return this.hires.summary(user.tenantId, q, await this.scope(user, 'hires.view'));
  }

  @Post('preview') @RequirePermission('hires.manage', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The payment days these terms give, without saving' })
  preview(@CurrentUser() user: AuthUser, @Body() dto: HireTermsDto) {
    return this.hires.preview(user.tenantId, dto);
  }

  @Get(':id') @RequirePermission('hires.view', PRICES) @ApiOperation({ summary: 'One, with its payment days and payments' })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.hires.get(user.tenantId, id, await this.scope(user, 'hires.view'));
  }

  @Post() @RequirePermission('hires.manage', PRICES) @ApiOperation({ summary: 'Give a vehicle to a driver who pays for it, or to a client' })
  async giveOut(@CurrentUser() user: AuthUser, @Body() dto: GiveOutDto) {
    return this.hires.giveOut(user, dto, await this.scope(user, 'hires.manage'));
  }

  @Patch(':id') @RequirePermission('hires.manage', PRICES) @ApiOperation({ summary: 'Change the amount for the days to come, the day it comes back, or the note' })
  async change(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ChangeHireDto) {
    return this.hires.change(user, id, dto, await this.scope(user, 'hires.manage'));
  }

  @Post(':id/end') @RequirePermission('hires.manage', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The vehicle came back; what is owed stays owed' })
  async end(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: EndHireDto) {
    return this.hires.end(user, id, dto, await this.scope(user, 'hires.manage'));
  }

  @Post(':id/payments') @RequirePermission('hires.pay', PRICES) @ApiOperation({ summary: 'Record money that came in; it pays the oldest day first, and may pay ahead' })
  async pay(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PayHireDto) {
    return this.hires.pay(user, id, dto, await this.scope(user, 'hires.pay'));
  }

  @Post(':id/payments/:payment/reverse') @RequirePermission('hires.forgive', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Take back a payment recorded by mistake. The owners are told' })
  async reverse(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('payment', ParseUUIDPipe) payment: string, @Body() dto: HireReasonDto) {
    return this.hires.reverse(user, id, payment, dto.reason, await this.scope(user, 'hires.forgive'));
  }

  @Post(':id/charges/:charge/let-off') @RequirePermission('hires.forgive', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: "Don't ask for what is open on one payment day. The owners are told" })
  async letOff(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('charge', ParseUUIDPipe) charge: string, @Body() dto: HireReasonDto) {
    return this.hires.letOff(user, id, charge, dto.reason, await this.scope(user, 'hires.forgive'));
  }

  @Post(':id/charges/:charge/ask-again') @RequirePermission('hires.forgive', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'It was let off by mistake' })
  async askAgain(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('charge', ParseUUIDPipe) charge: string) {
    return this.hires.askAgain(user, id, charge, await this.scope(user, 'hires.forgive'));
  }
}
