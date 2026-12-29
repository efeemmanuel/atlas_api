/**
 * Shipment routes (signed in, under /api/v1). Every route needs the "Shipments" module on.
 * Only deliveries of branches in your scope are visible.
 *
 *   GET  /shipments?status=&branchId=&driverId=&late=true&from=&to=           shipments.view
 *   GET  /deliveries?day=              one day, everything in a row       shipments.view
 *   POST /deliveries                   a new delivery                       shipments.manage
 *   POST /deliveries/many              a pasted list for one client         shipments.manage
 *   GET  /deliveries/usual?customerId= how this client did it last time     shipments.manage
 *   GET  /deliveries/riders            who could best carry it, and why    shipments.dispatch
 *   GET  /deliveries/before            who got one at this phone         shipments.manage
 *   POST /deliveries/places            places known from before             shipments.manage
 *   GET  /shipments/:id                lines and events                       shipments.view
 *   PATCH /shipments/:id               draft only                             shipments.manage
 *   POST /shipments/:id/assign | ready | dispatch | in-transit | fail | retry | deliver | return | cancel | delay-reason
 *   POST /shipments/:id/truck          another truck, or who goes along       shipments.dispatch
 *   GET  /shipment-reasons?kind=       delay / failure reasons                shipments.view
 *   POST /shipment-reasons             add a reason                           shipments.manage
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JobsService } from '../../common/jobs/jobs.service';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { NeedsSwitch } from '../access/needs-switch.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import {
  AssignShipmentDto, ChangeTruckDto, CreateDeliveryDto, BestRiderQuery, CreateManyDto, BeforeQuery, FindPlacesDto, CreateShipmentReasonDto, DelayReasonDto, DayQuery, DeliverShipmentDto, DeliverWithoutCodeDto, DispatchShipmentDto,
  FailShipmentDto, ListShipmentsQuery, NoteDto, SummaryQuery, ReasonsQuery, UpdateDeliveryDto, UpdateShipmentDto, UsualQuery,
} from './dto/shipment.dto';
import { DeliveriesService } from './deliveries.service';
import { RidersService } from './riders.service';
import { ShipmentErrors } from './shipments.errors';
import { ShipmentsService } from './shipments.service';

const VIEW = 'shipments.view';
const MANAGE = 'shipments.manage';

@ApiTags('Shipments')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@Controller()
export class ShipmentsController {
  constructor(
    private readonly shipments: ShipmentsService,
    private readonly deliveries: DeliveriesService, private readonly riders: RidersService,
    private readonly access: AccessService,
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
  @RequirePermission('settings.manage')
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
  @ApiOperation({ summary: 'A new delivery' })
  async createDirect(@CurrentUser() user: AuthUser, @Body() dto: CreateDeliveryDto) {
    if (dto.driverId || dto.vehicleId || dto.rider) {
      const assign = await this.scope(user, 'shipments.dispatch');
      if (assign !== 'all' && !assign.includes(dto.branchId)) throw ShipmentErrors.branchNotAllowed();
    }
    return this.shipments.createDirect(user, dto, await this.scope(user));
  }

  @Post('deliveries/many')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Many deliveries at once for one client: all of them, or none' })
  async createMany(@CurrentUser() user: AuthUser, @Body() dto: CreateManyDto) {
    return this.shipments.createMany(user, dto, await this.scope(user));
  }

  @Get('deliveries/usual')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Who paid for the last delivery of this client, and where it was picked up' })
  usual(@CurrentUser() user: AuthUser, @Query() q: UsualQuery) {
    return this.shipments.usual(user.tenantId, q.customerId);
  }

  @Patch('deliveries/:id')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Put a delivery right, until it leaves' })
  async updateDirect(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDeliveryDto) {
    return this.shipments.updateDirect(user, id, dto, await this.scope(user));
  }

  @Get('deliveries/riders')
  @NeedsSwitch('suggestRiders')
  @RequirePermission('shipments.dispatch')
  @ApiOperation({ summary: 'Who could best carry a delivery (saved, or still being typed), the best first, and why. A person chooses' })
  async bestRiders(@CurrentUser() user: AuthUser, @Query() q: BestRiderQuery) {
    return this.riders.best(user.tenantId, q, await this.access.getAccess(user.tenantId, user.userId), await this.scope(user, 'shipments.dispatch'));
  }

  @Get('deliveries/before')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Who got a delivery at this phone number before: their name, email and last address. Null: nobody' })
  async before(@CurrentUser() user: AuthUser, @Query() q: BeforeQuery) {
    return { found: await this.shipments.before(user, q.phone, await this.scope(user)) };
  }

  @Post('deliveries/places')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'For each address, or the phone of a receiver without one, the place this business knows from earlier deliveries, or null' })
  async places(@CurrentUser() user: AuthUser, @Body() dto: FindPlacesDto) {
    return this.shipments.places(user, dto.places, await this.scope(user));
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

  @Get('shipments/:id/holder')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Who has the goods, and the money collected for them, now' })
  async holder(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.deliveries.holder(user.tenantId, id, await this.access.getAccess(user.tenantId, user.userId), await this.scope(user, VIEW), user.hidden);
  }

  @Get('shipments/:id')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'One shipment with lines and events' })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.shipments.get(user.tenantId, id, await this.scope(user, VIEW));
  }

  @Patch('shipments/:id')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Who receives it, the day and the note' })
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateShipmentDto) {
    return this.shipments.update(user, id, dto, await this.scope(user));
  }

  @Post('shipments/:id/truck')
  @RequirePermission('shipments.dispatch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Another rented truck, or somebody else who goes along; also on the road' })
  async truck(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ChangeTruckDto) {
    return this.shipments.changeTruck(user, id, dto, await this.scope(user, 'shipments.dispatch'));
  }

  @Post('shipments/:id/assign')
  @RequirePermission('shipments.dispatch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Internal: driver + vehicle. External: provider name' })
  @ApiConflictResponse({ description: 'DRIVER_BUSY or VEHICLE_BUSY' })
  async assign(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignShipmentDto) {
    return this.shipments.assign(user, id, dto, await this.scope(user, 'shipments.dispatch'));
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
  @ApiOperation({ summary: 'The rider has the goods' })
  async dispatch(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DispatchShipmentDto) {
    return this.shipments.dispatch(user, id, dto.lines, await this.scope(user, 'shipments.dispatch'));
  }

  @Post('shipments/:id/in-transit')
  @RequirePermission('shipments.dispatch')
  @HttpCode(HttpStatus.OK)
  async inTransit(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto) {
    return this.shipments.inTransit(user, id, dto.note, await this.scope(user, 'shipments.dispatch'));
  }

  @Post('shipments/:id/fail')
  @RequirePermission('shipments.dispatch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delivery attempt failed (reason required)' })
  async fail(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FailShipmentDto) {
    return this.shipments.fail(user, id, dto.reasonId, dto.note, await this.scope(user, 'shipments.dispatch'));
  }

  @Post('shipments/:id/retry')
  @RequirePermission('shipments.dispatch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Try again after a failed attempt (back in transit)' })
  async retry(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto) {
    return this.shipments.retry(user, id, dto.note, await this.scope(user, 'shipments.dispatch'));
  }

  @Post('shipments/:id/deliver')
  @RequirePermission('shipments.dispatch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delivered. Late deliveries need a delay reason' })
  async deliver(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DeliverShipmentDto) {
    return this.shipments.deliver(user, id, dto, await this.scope(user, 'shipments.dispatch'));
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
  @RequirePermission('shipments.dispatch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'After a failed delivery: back to the sender' })
  async returnGoods(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto) {
    return this.shipments.returnGoods(user, id, dto.note, await this.scope(user, 'shipments.dispatch'));
  }

  @Post('shipments/:id/cancel')
  @RequirePermission('shipments.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Only before it left' })
  async cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto) {
    return this.shipments.cancel(user, id, dto.note, await this.scope(user, 'shipments.manage'));
  }

  @Post('shipments/:id/delay-reason')
  @RequirePermission('shipments.dispatch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Why a late shipment is late' })
  async delayReason(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DelayReasonDto) {
    return this.shipments.setDelayReason(user, id, dto.reasonId, dto.note, await this.scope(user, 'shipments.dispatch'));
  }
}
