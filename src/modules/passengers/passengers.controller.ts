/**
 * Passenger transport, under /api/v1. Needs the "Trips and tickets" feature.
 *   GET  /terminals, /bus-routes                       passengers.view
 *   POST, PUT /terminals(/:id), /bus-routes(/:id)      passengers.plan
 *   GET  /bus-trips, /bus-trips/:id                    passengers.view     both ends of the trip
 *   GET  /bus-trips/summary, /bus-trips/money         passengers.view     (money: also private.prices; one's own unless passengers.refund)
 *   POST /bus-trips, PATCH /bus-trips/:id, POST …/cancel          passengers.plan
 *   POST /bus-trips/:id/boarding, /depart, /arrive     passengers.run
 *   POST /bus-trips/:id/tickets, PATCH …/:ticket, POST …/:ticket/pay, /cancel (a paid one: passengers.refund)     passengers.sell
 *   POST /bus-trips/:id/tickets/:ticket/board          passengers.run
 *   POST /bus-trips/:id/driver-link, /problems/:event/handled                         passengers.run
 *   GET  /bus-trips/:id/way                            passengers.view     the road it takes, for the map
 *   /bus-driver/:token                                 no sign-in: the driver's own page (GET, and POST agree, position, report, boarding, depart, arrive, tickets/:ticket/board)
 *   GET  /bus-ticket/:token                            no sign-in: the passenger's own ticket
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { AgreeDto } from '../consent/consent.dto';
import { PositionDto } from '../pod/dto/pod.dto';
import { HandleDto, ReportDto } from '../road/road.dto';
import { DriverLinkService } from './driver-link.service';
import { BoardDto, ChangeTicketDto, ChangeTripDto, LineDto, ListTripsQuery, NewTripDto, PayTicketDto, ReasonDto, SellDto, TerminalDto, TicketMoneyQuery } from './passengers.dto';
import { PassengersService } from './passengers.service';

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

@ApiTags('Passenger transport') @ApiBearerAuth() @RequireModule('passengers')
@Controller()
export class PassengersController {
  constructor(private readonly bus: PassengersService, private readonly links: DriverLinkService, private readonly access: AccessService) {}
  private scope = (user: AuthUser, key: string) => this.access.requireScope(user, `passengers.${key}`);
  private seen = async (user: AuthUser, id: string) => this.bus.get(user, id, await this.scope(user, 'view'));

  @Get('terminals') @RequirePermission('passengers.view') @ApiOperation({ summary: 'Where buses leave and arrive' })
  terminals(@CurrentUser() user: AuthUser) { return this.bus.terminals(user.tenantId); }

  @Post('terminals') @RequirePermission('passengers.plan') @ApiOperation({ summary: 'Add a terminal' })
  async addTerminal(@CurrentUser() user: AuthUser, @Body() dto: TerminalDto) { return this.bus.saveTerminal(user, null, dto, await this.scope(user, 'plan')); }

  @Put('terminals/:id') @RequirePermission('passengers.plan') @ApiOperation({ summary: 'Change a terminal, or stop using it' })
  async saveTerminal(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: TerminalDto) { return this.bus.saveTerminal(user, id, dto, await this.scope(user, 'plan')); }

  @Get('bus-routes') @RequirePermission('passengers.view') @ApiOperation({ summary: 'From which terminal to which, with the fare' })
  lines(@CurrentUser() user: AuthUser) { return this.bus.lines(user.tenantId); }

  @Post('bus-routes') @RequirePermission('passengers.plan') @ApiOperation({ summary: 'Add a bus route' })
  async addLine(@CurrentUser() user: AuthUser, @Body() dto: LineDto) { return this.bus.saveLine(user, null, dto, await this.scope(user, 'plan')); }

  @Put('bus-routes/:id') @RequirePermission('passengers.plan') @ApiOperation({ summary: 'Change a bus route: the fare counts for new trips' })
  async saveLine(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: LineDto) { return this.bus.saveLine(user, id, dto, await this.scope(user, 'plan')); }

  @Get('bus-trips') @RequirePermission('passengers.view') @ApiOperation({ summary: 'Trips, with how many seats are sold' })
  async list(@CurrentUser() user: AuthUser, @Query() q: ListTripsQuery) { return this.bus.list(user, q, await this.scope(user, 'view')); }

  @Post('bus-trips') @RequirePermission('passengers.plan') @ApiOperation({ summary: 'Plan a trip, or the same one for some days' })
  async plan(@CurrentUser() user: AuthUser, @Body() dto: NewTripDto) { return this.bus.plan(user, dto, await this.scope(user, 'plan')); }

  @Get('bus-trips/summary') @RequirePermission('passengers.view') @ApiOperation({ summary: 'Today at a glance' })
  async summary(@CurrentUser() user: AuthUser, @Query() q: TicketMoneyQuery) { return this.bus.summary(user.tenantId, q.branchId, await this.scope(user, 'view')); }

  @Get('bus-trips/money') @RequirePermission('passengers.view', 'private.prices') @ApiOperation({ summary: 'Ticket money per person. Your own, unless you may pay money back' })
  async money(@CurrentUser() user: AuthUser, @Query() q: TicketMoneyQuery) { return this.bus.money(user, q, await this.scope(user, 'view')); }

  @Get('bus-trips/:id') @RequirePermission('passengers.view') @ApiOperation({ summary: 'One trip with its passenger list, and what you can do' })
  get(@CurrentUser() user: AuthUser, @Id() id: string) { return this.seen(user, id); }

  @Patch('bus-trips/:id') @RequirePermission('passengers.plan') @ApiOperation({ summary: 'Change the time, bus, driver, seats or fare' })
  async change(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: ChangeTripDto) {
    await this.bus.change(user, id, dto, await this.scope(user, 'plan'));
    return this.seen(user, id);
  }

  @Post('bus-trips/:id/cancel') @HttpCode(HttpStatus.OK) @RequirePermission('passengers.plan') @ApiOperation({ summary: "It doesn't go" })
  async cancel(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: ReasonDto) {
    await this.bus.cancel(user, id, dto.reason, await this.scope(user, 'plan'));
    return this.seen(user, id);
  }

  @Post('bus-trips/:id/boarding') @HttpCode(HttpStatus.OK) @RequirePermission('passengers.run') @ApiOperation({ summary: 'Passengers can get on' })
  async boarding(@CurrentUser() user: AuthUser, @Id() id: string) {
    await this.bus.startBoarding(user, id, await this.scope(user, 'run'));
    return this.seen(user, id);
  }

  @Post('bus-trips/:id/depart') @HttpCode(HttpStatus.OK) @RequirePermission('passengers.run') @ApiOperation({ summary: 'It left. Who is not on it, missed it' })
  async depart(@CurrentUser() user: AuthUser, @Id() id: string) {
    await this.bus.depart(user, id, await this.scope(user, 'run'));
    return this.seen(user, id);
  }

  @Post('bus-trips/:id/arrive') @HttpCode(HttpStatus.OK) @RequirePermission('passengers.run') @ApiOperation({ summary: 'It arrived: bus and driver are free again' })
  async arrive(@CurrentUser() user: AuthUser, @Id() id: string) {
    await this.bus.arrive(user, id, await this.scope(user, 'run'));
    return this.seen(user, id);
  }

  @Get('bus-trips/:id/way') @RequirePermission('passengers.view') @ApiOperation({ summary: 'The road it takes, and the road behind it' })
  async way(@CurrentUser() user: AuthUser, @Id() id: string) { return this.bus.way(user, id, await this.scope(user, 'view')); }

  @Post('bus-trips/:id/driver-link') @RequirePermission('passengers.run') @ApiOperation({ summary: "The driver's link, shown once. A new one closes the one before" })
  async driverLink(@CurrentUser() user: AuthUser, @Id() id: string) { return this.links.make(user, id, await this.scope(user, 'run')); }

  @Post('bus-trips/:id/problems/:event/handled') @HttpCode(HttpStatus.OK) @RequirePermission('passengers.run') @ApiOperation({ summary: 'What was done about an SOS or a problem' })
  async handled(@CurrentUser() user: AuthUser, @Id() id: string, @Id('event') event: string, @Body() dto: HandleDto) { return this.bus.handleProblem(user, id, event, dto.note, await this.scope(user, 'run')); }

  @Post('bus-trips/:id/tickets') @RequirePermission('passengers.sell') @ApiOperation({ summary: 'Sell seats, up to 20 at once' })
  async sell(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: SellDto) { return this.bus.sell(user, id, dto, await this.scope(user, 'sell')); }

  @Patch('bus-trips/:id/tickets/:ticket') @RequirePermission('passengers.sell') @ApiOperation({ summary: 'Another seat, or correct a name or number' })
  async changeTicket(@CurrentUser() user: AuthUser, @Id() id: string, @Id('ticket') ticket: string, @Body() dto: ChangeTicketDto) {
    await this.bus.changeTicket(user, id, ticket, dto, await this.scope(user, 'sell'));
    return this.seen(user, id);
  }

  @Post('bus-trips/:id/tickets/:ticket/pay') @HttpCode(HttpStatus.OK) @RequirePermission('passengers.sell') @ApiOperation({ summary: 'They paid' })
  async pay(@CurrentUser() user: AuthUser, @Id() id: string, @Id('ticket') ticket: string, @Body() dto: PayTicketDto) {
    await this.bus.pay(user, id, ticket, dto.paidBy, await this.scope(user, 'sell'));
    return this.seen(user, id);
  }

  @Post('bus-trips/:id/tickets/:ticket/cancel') @HttpCode(HttpStatus.OK) @RequirePermission('passengers.sell') @ApiOperation({ summary: 'Free the seat; a paid ticket is paid back and the owners are told' })
  async cancelTicket(@CurrentUser() user: AuthUser, @Id() id: string, @Id('ticket') ticket: string, @Body() dto: ReasonDto) {
    await this.bus.cancelTicket(user, id, ticket, dto.reason, await this.scope(user, 'sell'));
    return this.seen(user, id);
  }

  @Post('bus-trips/:id/tickets/:ticket/board') @HttpCode(HttpStatus.OK) @RequirePermission('passengers.run') @ApiOperation({ summary: 'They are on the bus, or not after all' })
  async board(@CurrentUser() user: AuthUser, @Id() id: string, @Id('ticket') ticket: string, @Body() dto: BoardDto) {
    await this.bus.board(user, id, ticket, dto.boarded, await this.scope(user, 'run'));
    return this.seen(user, id);
  }
}

@ApiTags('Passenger transport (no login)') @Public() @Throttle({ default: { limit: 40, ttl: 60_000 } })
@Controller('bus-ticket')
export class BusTicketController {
  constructor(private readonly bus: PassengersService) {}

  @Get(':token') @ApiOperation({ summary: "A passenger's own ticket and where the trip stands" })
  page(@Param('token') token: string) { return this.bus.page(token); }
}

@ApiTags('Passenger transport (no login)') @Public() @Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller('bus-driver/:token')
export class BusDriverController {
  constructor(private readonly links: DriverLinkService) {}

  @Get() @ApiOperation({ summary: "The driver's trip: who is on it, and what comes next" })
  open(@Param('token') token: string) { return this.links.open(token); }

  @Post('agree') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The driver agrees to share their position' })
  agree(@Param('token') token: string, @Body() dto: AgreeDto) { return this.links.agree(token, dto.version); }

  /** Sent every half minute. The limit is per internet address, which many phones on one network share. */
  @Post('position') @HttpCode(HttpStatus.OK) @Throttle({ default: { limit: 300, ttl: 60_000 } }) @ApiOperation({ summary: 'Where the bus is, while it is on the way' })
  position(@Param('token') token: string, @Body() dto: PositionDto) { return this.links.position(token, dto); }

  @Post('report') @HttpCode(HttpStatus.OK) @Throttle({ default: { limit: 30, ttl: 60_000 } }) @ApiOperation({ summary: 'SOS or a problem: the office hears at once' })
  report(@Param('token') token: string, @Body() dto: ReportDto) { return this.links.report(token, dto); }

  @Post('boarding') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Passengers can get on' })
  boarding(@Param('token') token: string) { return this.links.startBoarding(token); }

  @Post('tickets/:ticket/board') @HttpCode(HttpStatus.OK) @Throttle({ default: { limit: 300, ttl: 60_000 } }) @ApiOperation({ summary: 'They are on the bus, or not after all' })
  board(@Param('token') token: string, @Id('ticket') ticket: string, @Body() dto: BoardDto) { return this.links.board(token, ticket, dto.boarded); }

  @Post('depart') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'It left' })
  depart(@Param('token') token: string) { return this.links.depart(token); }

  @Post('arrive') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'It arrived' })
  arrive(@Param('token') token: string) { return this.links.arrive(token); }
}
