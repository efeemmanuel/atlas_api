/**
 * Order routes (signed in, under /api/v1). Every route needs the "Orders" module on.
 * Only orders of branches in your scope are visible.
 *
 *   GET  /orders?status=&branchId=&customerId=&from=&to=&q=   orders.view
 *   POST /orders                         orders.create (draft)
 *   GET  /orders/:id                     orders.view   (lines and status history)
 *   GET  /orders/:id/availability        orders.view   (stock per line before confirming)
 *   PATCH /orders/:id                    orders.create (draft only)
 *   POST /orders/:id/confirm             orders.create (reserves stock)
 *   POST /orders/:id/discount            orders.discount { approve, note }
 *   POST /orders/:id/cancel              orders.cancel { reason }
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { CancelOrderDto, CreateOrderDto, DecideDiscountDto, ListOrdersQuery, OrderSummaryQuery, UpdateOrderDto } from './dto/order.dto';
import { DiscountsService } from './discounts.service';
import { OrdersService } from './orders.service';
import { SalesNoticesService } from './sales-notices.service';

const VIEW = 'orders.view';
const CREATE = 'orders.create';
/** Whoever writes an order types its prices, so they must be able to see them. */
const PRICES = 'private.prices';

@ApiTags('Orders')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@RequireModule('orders')
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly access: AccessService,
    private readonly discounts: DiscountsService,
    private readonly sales: SalesNoticesService,
  ) {}

  private scope(user: AuthUser, permission: string) {
    return this.access.requireScope(user, permission);
  }

  /** With what is known about a discount, and whether this person may decide about it. */
  private async seen(user: AuthUser, order: Awaited<ReturnType<OrdersService['get']>>) {
    return { ...order, discount: await this.discounts.about(user, order) };
  }

  @Get()
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Orders, newest first' })
  async list(@CurrentUser() user: AuthUser, @Query() q: ListOrdersQuery) {
    // Sorting or filtering by a total would give away what is hidden.
    if (user.hidden?.includes('prices')) {
      q.minTotal = q.maxTotal = undefined;
      if (q.sort?.startsWith('total')) q.sort = 'newest';
    }
    return this.orders.list(user.tenantId, q, await this.scope(user, VIEW));
  }

  @Get('summary')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Order counts per status and the value still open (your branches)' })
  async summary(@CurrentUser() user: AuthUser, @Query() q: OrderSummaryQuery) {
    return this.orders.summary(user.tenantId, q.branchId, await this.scope(user, VIEW));
  }

  @Post()
  @RequirePermission(CREATE, PRICES)
  @ApiOperation({ summary: "Create a draft order (the customer's delivery address is copied onto it)" })
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateOrderDto) {
    return this.seen(user, await this.orders.create(user, dto, await this.scope(user, CREATE)));
  }

  @Get(':id')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'One order with its lines and status history' })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.seen(user, await this.orders.get(user.tenantId, id, await this.scope(user, VIEW)));
  }

  @Get(':id/availability')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Stock available per line at its ship-from location' })
  async availability(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.orders.availability(user.tenantId, id, await this.scope(user, VIEW));
  }

  @Patch(':id')
  @RequirePermission('orders.edit', PRICES)
  @ApiOperation({ summary: 'Edit a draft. Sending lines replaces all lines.' })
  @ApiConflictResponse({ description: 'ORDER_NOT_DRAFT' })
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateOrderDto) {
    return this.seen(user, await this.orders.update(user, id, dto, await this.scope(user, 'orders.edit')));
  }

  @Post(':id/confirm')
  @RequirePermission('orders.confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm: reserves stock per line, batches first expiry first' })
  @ApiConflictResponse({ description: 'STOCK_INSUFFICIENT or ORDER_INVALID_STATUS' })
  async confirm(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    const order = await this.orders.confirm(user, id, await this.scope(user, 'orders.confirm'));
    await this.sales.sold(user, id);
    return this.seen(user, order);
  }

  @Post(':id/discount')
  @RequirePermission('orders.discount', PRICES)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve or refuse selling below the price. Never your own order.' })
  @ApiConflictResponse({ description: 'NO_DISCOUNT_WAITING' })
  async discount(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideDiscountDto) {
    const scope = await this.scope(user, 'orders.discount');
    await this.discounts.decide(user, id, dto.approve, dto.note || null, scope);
    return this.seen(user, await this.orders.get(user.tenantId, id, scope));
  }

  @Post(':id/cancel')
  @RequirePermission('orders.cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel (releases reserved stock; refused once anything was delivered)' })
  @ApiConflictResponse({ description: 'ORDER_HAS_DELIVERIES or ORDER_INVALID_STATUS' })
  async cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelOrderDto) {
    return this.seen(user, await this.orders.cancel(user, id, dto.reason, await this.scope(user, 'orders.cancel')));
  }
}
