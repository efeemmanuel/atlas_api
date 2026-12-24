/**
 * What customers owe (signed in, under /api/v1). Every route needs the "Invoices and payments" module, and seeing prices.
 *
 *   GET  /invoices, /invoices/summary, /invoices/to-invoice, /invoices/start/:orderId, /invoices/:id      invoices.view
 *   POST /invoices, /invoices/:id/email                                                                  invoices.manage
 *   POST /invoices/:id/void                                                                              invoices.void
 *   GET  /customer-payments      invoices.view        POST /customer-payments      payments.record
 *   POST /customer-payments/:id/reverse               payments.reverse
 *   GET/PATCH /invoice-settings  invoices.view / settings.manage
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { BranchQuery, InvoiceSettingsDto, ListInvoicesQuery, ListPaymentsQuery, MakeInvoiceDto, ReasonDto, RecordPaymentDto, ToInvoiceQuery } from './invoices.dto';
import { InvoicesService } from './invoices.service';

const PRICES = 'private.prices';

@ApiTags('Invoices and payments')
@ApiBearerAuth()
@RequireModule('invoices')
@Controller()
export class InvoicesController {
  constructor(
    private readonly invoices: InvoicesService,
    private readonly access: AccessService,
  ) {}
  private scope = (user: AuthUser, key = 'invoices.view') => this.access.requireScope(user, key);

  @Get('invoices') @RequirePermission('invoices.view', PRICES) @ApiOperation({ summary: 'Invoices, newest first' })
  async list(@CurrentUser() user: AuthUser, @Query() q: ListInvoicesQuery) {
    return this.invoices.list(user.tenantId, q, await this.scope(user));
  }

  @Get('invoices/summary') @RequirePermission('invoices.view', PRICES) @ApiOperation({ summary: 'Owed, late, received this month, delivered but not invoiced' })
  async summary(@CurrentUser() user: AuthUser, @Query() q: BranchQuery) {
    return this.invoices.summary(user.tenantId, await this.scope(user), q);
  }

  @Get('invoices/owed-by/:customerId') @RequirePermission('invoices.view', PRICES) @ApiOperation({ summary: 'The same figures for one customer' })
  async owedBy(@CurrentUser() user: AuthUser, @Param('customerId', ParseUUIDPipe) customerPartnerId: string) {
    return this.invoices.summary(user.tenantId, await this.scope(user), { customerPartnerId });
  }

  @Get('invoices/to-invoice') @RequirePermission('invoices.view', PRICES) @ApiOperation({ summary: 'Orders with delivered goods nobody invoiced yet, oldest first' })
  async toInvoice(@CurrentUser() user: AuthUser, @Query() q: ToInvoiceQuery) {
    return this.invoices.toInvoice(user.tenantId, q, await this.scope(user));
  }

  @Get('invoices/start/:orderId') @RequirePermission('invoices.manage', PRICES) @ApiOperation({ summary: 'What can be invoiced on an order' })
  async start(@CurrentUser() user: AuthUser, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return this.invoices.start(user.tenantId, orderId, await this.scope(user, 'invoices.manage'));
  }

  @Get('invoices/:id') @RequirePermission('invoices.view', PRICES) @ApiOperation({ summary: 'One invoice with its lines and payments' })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.get(user.tenantId, id, await this.scope(user));
  }

  @Post('invoices') @RequirePermission('invoices.manage', PRICES) @ApiOperation({ summary: 'Make an invoice, for an order or without one' })
  async make(@CurrentUser() user: AuthUser, @Body() dto: MakeInvoiceDto) {
    return this.invoices.make(user, dto, await this.scope(user, 'invoices.manage'));
  }

  @Post('invoices/:id/email') @RequirePermission('invoices.manage', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Email it to the customer' })
  async email(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.email(user, id, await this.scope(user, 'invoices.manage'));
  }

  @Post('invoices/:id/void') @RequirePermission('invoices.void', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Cancel an invoice nothing was paid on' })
  async void(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.invoices.void(user, id, dto.reason, await this.scope(user, 'invoices.void'));
  }

  @Get('customer-payments') @RequirePermission('invoices.view', PRICES) @ApiOperation({ summary: 'Money that came in, newest first' })
  async payments(@CurrentUser() user: AuthUser, @Query() q: ListPaymentsQuery) {
    return this.invoices.payments(user.tenantId, q, await this.scope(user));
  }

  @Post('customer-payments') @RequirePermission('payments.record', PRICES) @ApiOperation({ summary: 'Record money that came in; it pays the oldest invoices first' })
  async pay(@CurrentUser() user: AuthUser, @Body() dto: RecordPaymentDto) {
    return this.invoices.pay(user, dto, await this.scope(user, 'payments.record'));
  }

  @Post('customer-payments/:id/reverse') @RequirePermission('payments.reverse', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Take back a payment recorded by mistake. The owners are told' })
  async reverse(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.invoices.reverse(user, id, dto.reason, await this.scope(user, 'payments.reverse'));
  }

  @Get('invoice-settings') @RequirePermission('settings.view') @ApiOperation({ summary: 'Tax, days to pay and bank details on invoices' })
  settings(@CurrentUser() user: AuthUser) {
    return this.invoices.settingsOf(user.tenantId);
  }

  @Patch('invoice-settings') @RequirePermission('settings.manage') @ApiOperation({ summary: 'Change them. The other owners hear when the bank account changes' })
  save(@CurrentUser() user: AuthUser, @Body() dto: InvoiceSettingsDto) {
    return this.invoices.saveSettings(user, dto);
  }
}
