/**
 * Shipment routes (signed in, under /api/v1). Every route needs the "Shipments" module on.
 * Only shipments leaving from branches in your scope are visible.
 *
 *   GET  /shipments?status=&branchId=&driverId=&orderId=&transferId=&late=true&from=&to=   shipments.view
 *   POST /shipments                    from an order or a transfer           shipments.manage
 *   GET  /deliveries?day=              one day, everything in a row       shipments.view
 *   POST /deliveries                   without an order or stock            shipments.manage
 *   GET  /shipments/:id                lines and events                       shipments.view
 *   PATCH /shipments/:id               draft only                             shipments.manage
 *   POST /shipments/:id/assign | ready | dispatch | in-transit | fail | retry | deliver | return | cancel | delay-reason
 *   POST /shipments/:id/truck          another truck, or who goes along       shipments.assign
 *   GET  /shipment-reasons?kind=       delay / failure reasons                shipments.view
 *   POST /shipment-reasons             add a reason                           shipments.manage
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JobsService } from '../../common/jobs/jobs.service';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { SettingsService } from '../settings/settings.service';
import {
  AssignShipmentDto, ChangeTruckDto, SendOrderDto, CreateDeliveryDto, CreateShipmentDto, CreateShipmentReasonDto, DelayReasonDto, DayQuery, DeliverShipmentDto, DeliverWithoutCodeDto, DispatchShipmentDto,
  FailShipmentDto, ListShipmentsQuery, NoteDto, SummaryQuery, ReasonsQuery, ReturnShipmentDto, UpdateDeliveryDto, UpdateShipmentDto,
} from './dto/shipment.dto';
import { DeliveriesService } from './deliveries.service';
import { ShipmentErrors } from './shipments.errors';
import { ShipmentsService } from './shipments.service';

const VIEW = 'shipments.view';
const MANAGE = 'shipments.manage';

@ApiTags('Shipments')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@RequireModule('shipments')
@Controller()
export class ShipmentsController {
  constructor(
    private readonly shipments: ShipmentsService,
    private readonly deliveries: DeliveriesService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly jobs: JobsService,
  ) {}

  private scope(user: AuthUser, permission = MANAGE) {
    return this.access.requireScope(user, permission);
  }

  @Get('shipment-reasons')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Delay and failure reasons (defaults created the first time)' })
  reasons(@CurrentUser() user: AuthUser, @Query() q: ReasonsQuery) {
    return this.shipments.listReasons(user.tenantId, q.kind);
  }

  @Post('shipment-reasons')
  @RequirePermission('shipments.reasons')
  @ApiOperation({ summary: 'Add a delay or failure reason' })
  addReason(@CurrentUser() user: AuthUser, @Body() dto: CreateShipmentReasonDto) {
    return this.shipments.createReason(user, dto);
  }

  @Get('deliveries')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: "One day's deliveries: customer, driver, vehicle, items and address together" })
  async day(@CurrentUser() user: AuthUser, @Query() q: DayQuery) {
    return this.deliveries.day(user.tenantId, q, await this.access.getAccess(user.tenantId, user.userId), await this.scope(user, VIEW), user.hidden);
  }

  @Post('deliveries')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'A delivery on its own, without an order or stock' })
  async createDirect(@CurrentUser() user: AuthUser, @Body() dto: CreateDeliveryDto) {
    if (dto.driverId || dto.vehicleId || dto.rider) {
      const assign = await this.scope(user, 'shipments.assign');
      if (assign !== 'all' && !assign.includes(dto.branchId)) throw ShipmentErrors.branchNotAllowed();
    }
    return this.shipments.createDirect(user, dto, await this.scope(user));
  }

  @Patch('deliveries/:id')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Put a direct delivery right, until it leaves' })
  async updateDirect(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDeliveryDto) {
    return this.shipments.updateDirect(user, id, dto, await this.scope(user));
  }

  @Post('orders/:id/send')
  @RequirePermission(MANAGE, 'shipments.assign')
  @ApiOperation({ summary: 'Send an order with any rider or driver: their name, and a phone or email for their link. No vehicle or driver record is needed.' })
  async sendOrder(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SendOrderDto) {
    const [manage, assign] = [await this.scope(user), await this.scope(user, 'shipments.assign')];
    return this.shipments.sendOrder(user, id, dto, manage === 'all' ? assign : assign === 'all' ? manage : manage.filter((b) => assign.includes(b)));
  }

  @Post('orders/:id/hand-over')
  @HttpCode(HttpStatus.OK)
  @RequireModule('orders')
  @RequirePermission('orders.hand_over')
  @ApiOperation({ summary: 'The customer took the order themselves: it leaves the stock and is fulfilled. Works without Shipments.' })
  async handOver(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.shipments.collected(user, id, await this.scope(user, 'orders.hand_over'));
  }

  @Get('deliveries/riders')
  @RequirePermission('shipments.assign')
  @ApiOperation({ summary: 'Drivers who already carry direct deliveries, with their vehicle: they can take more' })
  async riders(@CurrentUser() user: AuthUser) {
    return this.deliveries.riders(user.tenantId, await this.access.getAccess(user.tenantId, user.userId), await this.scope(user, 'shipments.assign'));
  }

  @Get('shipments/summary')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Shipment counts per status and how many are late (your branches)' })
  async summary(@CurrentUser() user: AuthUser, @Query() q: SummaryQuery) {
    return this.shipments.summary(user.tenantId, q.branchId, await this.scope(user, VIEW));
  }

  @Get('shipments')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Shipments, newest first. late=true: open shipments past their window' })
  async list(@CurrentUser() user: AuthUser, @Query() q: ListShipmentsQuery) {
    return this.shipments.list(user.tenantId, q, await this.scope(user, VIEW));
  }

  @Post('shipments')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Create a draft from a confirmed order or transfer (lines default to everything left to ship)' })
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateShipmentDto) {
    return this.shipments.create(user, dto, await this.scope(user));
  }

  @Get('shipments/:id')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'One shipment with lines and events' })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.shipments.get(user.tenantId, id, await this.scope(user, VIEW));
  }

  @Patch('shipments/:id')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Edit a draft. Sending lines replaces all lines.' })
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateShipmentDto) {
    return this.shipments.update(user, id, dto, await this.scope(user));
  }

  @Post('shipments/:id/truck')
  @RequirePermission('shipments.assign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Another rented truck, or somebody else who goes along; also on the road' })
  async truck(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ChangeTruckDto) {
    return this.shipments.changeTruck(user, id, dto, await this.scope(user, 'shipments.assign'));
  }

  @Post('shipments/:id/assign')
  @RequirePermission('shipments.assign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Internal: driver + vehicle. External: provider name' })
  @ApiConflictResponse({ description: 'DRIVER_BUSY or VEHICLE_BUSY' })
  async assign(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignShipmentDto) {
    return this.shipments.assign(user, id, dto, await this.scope(user, 'shipments.assign'));
  }

  @Post('shipments/:id/ready')
  @RequirePermission('shipments.dispatch')
  @HttpCode(HttpStatus.OK)
  async ready(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto) {
    return this.shipments.ready(user, id, dto.note, await this.scope(user, 'shipments.dispatch'));
  }

  @Post('shipments/:id/dispatch')
  @RequirePermission('shipments.dispatch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Goods leave: stock out (orders) or transfer dispatched; driver and vehicle on trip' })
  async dispatch(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DispatchShipmentDto) {
    await this.settings.assertNoCheckRequired(user.tenantId, 'checkShipmentLoading');
    return this.shipments.dispatch(user, id, dto.lines, await this.scope(user, 'shipments.dispatch'));
  }

  @Post('shipments/:id/in-transit')
  @RequirePermission('shipments.dispatch')
  @HttpCode(HttpStatus.OK)
  async inTransit(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto) {
    return this.shipments.inTransit(user, id, dto.note, await this.scope(user, 'shipments.dispatch'));
  }

  @Post('shipments/:id/fail')
  @RequirePermission('shipments.deliver')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delivery attempt failed (reason required; no stock change)' })
  async fail(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FailShipmentDto) {
    return this.shipments.fail(user, id, dto.reasonId, dto.note, await this.scope(user, 'shipments.deliver'));
  }

  @Post('shipments/:id/retry')
  @RequirePermission('shipments.deliver')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Try again after a failed attempt (back in transit)' })
  async retry(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto) {
    return this.shipments.retry(user, id, dto.note, await this.scope(user, 'shipments.deliver'));
  }

  @Post('shipments/:id/deliver')
  @RequirePermission('shipments.deliver')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delivered (proof of delivery comes in Module 16). Late deliveries need a delay reason' })
  async deliver(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DeliverShipmentDto) {
    return this.shipments.deliver(user, id, dto, await this.scope(user, 'shipments.deliver'));
  }

  @Post('shipments/:id/deliver-without-code')
  @RequirePermission('pod.nocode')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Delivered, but the customer can't give the code. The customer and the owners are told." })
  async deliverWithoutCode(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() { reason, ...dto }: DeliverWithoutCodeDto) {
    const done = await this.shipments.deliver(user, id, dto, await this.scope(user, 'pod.nocode'), reason);
    await this.jobs.add('pod.no_code', { tenantId: user.tenantId, shipmentId: id, by: user.userId, reason }, { tenantId: user.tenantId });
    return done;
  }

  @Post('shipments/:id/return')
  @RequirePermission('shipments.deliver')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'After a failed delivery: back into stock at a location, or written off' })
  async returnGoods(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReturnShipmentDto) {
    return this.shipments.returnGoods(user, id, dto.locationId, dto.writeOff ?? false, dto.note, await this.scope(user, 'shipments.deliver'));
  }

  @Post('shipments/:id/cancel')
  @RequirePermission('shipments.cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Before dispatch only (an order keeps its reservation)' })
  async cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto) {
    return this.shipments.cancel(user, id, dto.note, await this.scope(user, 'shipments.cancel'));
  }

  @Post('shipments/:id/delay-reason')
  @RequirePermission('shipments.deliver')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Why a late shipment is late' })
  async delayReason(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DelayReasonDto) {
    return this.shipments.setDelayReason(user, id, dto.reasonId, dto.note, await this.scope(user, 'shipments.deliver'));
  }
}
