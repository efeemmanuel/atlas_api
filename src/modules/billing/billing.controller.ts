/**
 * Billing routes (under /api/v1).
 *
 *   GET, PUT /platform/billing/settings
 *   GET  /platform/billing/summary
 *   GET  /platform/billing/accounts?state=&q=      GET, PUT /platform/billing/accounts/:tenantId
 *   GET, POST /platform/billing/invoices           GET, PUT /platform/billing/invoices/:id
 *   POST /platform/billing/invoices/:id/send, /void, /payments      DELETE /platform/billing/invoices/:id/notice
 *   POST /platform/billing/payments/:id/reverse
 *
 *   For the business:
 *   GET  /billing            billing.manage     its plan, next invoice, what it owes and how to pay
 *   GET  /billing/invoices, /billing/invoices/:id
 *   POST /billing/invoices/:id/notice         billing.manage    "we paid"
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Platform, PlatformCan } from '../../common/decorators/platform.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { AccountDto, BillingSettingsDto, CreateInvoiceDto, InvoiceFieldsDto, ListAccountsQuery, ListInvoicesQuery, PaidNoticeDto, ReasonDto, RecordPaymentDto } from './billing.dto';
import { BillingService } from './billing.service';

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

@ApiTags('Platform')
@ApiBearerAuth()
@Platform()
@Controller('platform/billing')
export class PlatformBillingController {
  constructor(private readonly billing: BillingService) {}

  @PlatformCan('billing.view') @Get('settings')
  settings() {
    return this.billing.settings();
  }
  @PlatformCan('billing.manage') @Put('settings')
  @ApiOperation({ summary: 'Who is paid and how, tax, reminders, and what happens when a bill stays unpaid' })
  saveSettings(@CurrentUser() user: AuthUser, @Body() dto: BillingSettingsDto) {
    return this.billing.saveSettings(user, dto);
  }
  @PlatformCan('billing.view') @Get('summary')
  summary() {
    return this.billing.summary();
  }

  @PlatformCan('billing.view') @Get('accounts')
  accounts(@Query() q: ListAccountsQuery) {
    return this.billing.accounts(q);
  }
  @PlatformCan('billing.view') @Get('accounts/:tenantId')
  account(@Id('tenantId') tenantId: string) {
    return this.billing.account(tenantId);
  }
  @PlatformCan('billing.manage') @Put('accounts/:tenantId')
  @ApiOperation({ summary: 'When the next invoice is made, extras and discounts, and where bills go' })
  saveAccount(@CurrentUser() user: AuthUser, @Id('tenantId') tenantId: string, @Body() dto: AccountDto) {
    return this.billing.saveAccount(user, tenantId, dto);
  }

  @PlatformCan('billing.view') @Get('invoices')
  list(@Query() q: ListInvoicesQuery) {
    return this.billing.list(q);
  }
  @PlatformCan('billing.manage') @Post('invoices')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateInvoiceDto) {
    return this.billing.create(user, dto);
  }
  @PlatformCan('billing.view') @Get('invoices/:id')
  get(@Id() id: string) {
    return this.billing.get(id);
  }
  @PlatformCan('billing.manage') @Put('invoices/:id')
  @ApiOperation({ summary: 'Its lines, due date and note. Once something was paid, only the date and note.' })
  change(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: InvoiceFieldsDto) {
    return this.billing.change(user, id, dto);
  }
  @PlatformCan('billing.manage') @Post('invoices/:id/send') @HttpCode(HttpStatus.OK)
  send(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.billing.sendNow(user, id);
  }
  @PlatformCan('billing.manage') @Post('invoices/:id/void') @HttpCode(HttpStatus.OK)
  void(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: ReasonDto) {
    return this.billing.void(user, id, dto.reason);
  }
  @PlatformCan('billing.record') @Post('invoices/:id/payments')
  pay(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: RecordPaymentDto) {
    return this.billing.pay(user, id, dto);
  }
  @PlatformCan('billing.record') @Delete('invoices/:id/notice')
  @ApiOperation({ summary: 'The payment the business told us about was not found' })
  clearNotice(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.billing.clearNotice(user, id);
  }
  @PlatformCan('billing.record') @Post('payments/:id/reverse') @HttpCode(HttpStatus.OK)
  reverse(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: ReasonDto) {
    return this.billing.reverse(user, id, dto.reason);
  }
}

@ApiTags('Billing')
@ApiBearerAuth()
@RequirePermission('billing.manage')
@Controller('billing')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  mine(@CurrentUser() user: AuthUser) {
    return this.billing.mine(user.tenantId);
  }
  @Get('invoices')
  list(@CurrentUser() user: AuthUser, @Query() q: ListInvoicesQuery) {
    return this.billing.list({ ...q, tenantId: user.tenantId });
  }
  @Get('invoices/:id')
  get(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.billing.get(id, user.tenantId);
  }
  @RequirePermission('billing.manage') @Post('invoices/:id/notice') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tell Atlas you paid, so they look for the money' })
  notice(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: PaidNoticeDto) {
    return this.billing.notice(user, id, dto);
  }
}
