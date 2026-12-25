/**
 * What customers owe (signed in, under /api/v1). Every route needs the "Invoices and payments" module, and seeing prices.
 *
 *   GET  /invoices, /invoices/summary, /invoices/to-invoice, /invoices/start/:orderId, /invoices/deliveries, /invoices/:id      invoices.view
 *   POST /invoices, /invoices/:id/share|send                                                             invoices.manage
 *   POST /invoices/:id/void                                                                              invoices.void
 *   GET  /customer-payments      invoices.view        POST /customer-payments      payments.record
 *   POST /customer-payments/:id/reverse               payments.reverse
 *   GET  /invoice-page/:token   no sign-in; the token is the key; rate-limited
 *   GET/PATCH /invoice-settings  invoices.view / settings.manage
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { BranchQuery, DeliveriesQuery, InvoiceSettingsDto, ListInvoicesQuery, ListPaymentsQuery, MakeInvoiceDto, ReasonDto, RecordPaymentDto, SendInvoiceDto, ShareInvoiceDto, ToInvoiceQuery } from './invoices.dto';
import { InvoicesService } from './invoices.service';
import { InvoiceSendingService } from './sending.service';

const PRICES = 'private.prices';

@ApiTags('Invoices and payments')
@ApiBearerAuth()
@RequireModule('invoices')
@Controller()
export class InvoicesController {
  constructor(
    private readonly invoices: InvoicesService,
    private readonly sending: InvoiceSendingService,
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

  @Get('invoices/deliveries') @RequirePermission('invoices.manage', PRICES) @ApiOperation({ summary: "A customer's deliveries that aren't invoiced yet" })
  async deliveries(@CurrentUser() user: AuthUser, @Query() q: DeliveriesQuery) {
    return this.invoices.startDeliveries(user.tenantId, q, await this.scope(user, 'invoices.manage'));
  }

  @Get('invoices/:id') @RequirePermission('invoices.view', PRICES) @ApiOperation({ summary: 'One invoice with its lines and payments' })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.get(user.tenantId, id, await this.scope(user));
  }

  @Post('invoices') @RequirePermission('invoices.manage', PRICES) @ApiOperation({ summary: 'Make an invoice, for an order or without one' })
  async make(@CurrentUser() user: AuthUser, @Body() dto: MakeInvoiceDto) {
    return this.invoices.make(user, dto, await this.scope(user, 'invoices.manage'));
  }

  @Post('invoices/:id/share') @RequirePermission('invoices.manage', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: "The customer's page, the words to send, and which ways work" })
  async share(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ShareInvoiceDto) {
    return this.sending.share(user, id, dto.what, await this.scope(user, 'invoices.manage'));
  }

  @Post('invoices/:id/send') @RequirePermission('invoices.manage', PRICES) @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Send the invoice, a reminder or a receipt by email, SMS and WhatsApp' })
  async send(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SendInvoiceDto) {
    return this.sending.send(user, id, dto.what, dto.by, await this.scope(user, 'invoices.manage'));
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
    const scope = await this.scope(user, 'payments.record');
    const payment = await this.invoices.pay(user, dto, scope);
    // The money is recorded by now: a receipt that doesn't go out must not look like it wasn't.
    const receipt = dto.invoiceId && dto.receiptBy?.length ? (await this.sending.send(user, dto.invoiceId, 'receipt', dto.receiptBy, scope).catch(() => null))?.results ?? [] : null;
    return { ...payment, receipt };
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

@ApiTags('Invoice page (no login)')
@Public()
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller('invoice-page')
export class InvoicePageController {
  constructor(private readonly sending: InvoiceSendingService) {}

  @Get(':token') @ApiOperation({ summary: 'What the customer sees of their invoice' })
  page(@Param('token') token: string) {
    return this.sending.page(token);
  }
}
