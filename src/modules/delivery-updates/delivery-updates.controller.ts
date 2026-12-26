/**
 * Customer updates (under /api/v1).
 *   GET  /shipments/:id/customer-updates        shipments.view   what the customer was told, and how
 *   POST /shipments/:id/customer-updates        shipments.dispatch       tell them now where things stand
 *   PUT  /shipments/:id/customer-updates        shipments.dispatch       hear every so many minutes where it is: on or off
 *   POST /shipments/:id/tracking-link           shipments.dispatch       the customer's own page (always the same address)
 *   POST /shipments/:id/told                    shipments.dispatch       somebody sent it from their own WhatsApp
 *   GET  /receivers/to-tell                     shipments.dispatch       today's clients (or receivers), with the words to send
 *   POST /receivers/clients/:id/told            shipments.dispatch       somebody sent a client their page of today
 *   POST /track/:token/ready                    no sign-in; the customer says if somebody can receive it
 *   POST /track/:token/regular                  no sign-in; the customer stops those messages, or wants them again
 *   GET  /track/:token                          no sign-in; the token is the key; rate-limited
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { CameDto, ReadyDto, RegularDto, ToTellDto } from './ready.dto';
import { DeliveryUpdatesService } from './delivery-updates.service';

@ApiTags('Customer updates')
@ApiBearerAuth()
@Controller('shipments/:id')
export class DeliveryUpdatesController {
  constructor(
    private readonly updates: DeliveryUpdatesService,
    private readonly access: AccessService,
  ) {}

  @Get('customer-updates')
  @RequirePermission('shipments.view')
  @ApiOperation({ summary: 'What the customer was told about this delivery' })
  async log(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.updates.log(user.tenantId, id, await this.access.requireScope(user, 'shipments.view'));
  }

  @Post('customer-updates')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('shipments.dispatch')
  @ApiOperation({ summary: 'Tell the customer now where the delivery stands' })
  async sendNow(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.updates.sendNow(user, id, await this.access.requireScope(user, 'shipments.dispatch'));
  }

  @Put('customer-updates')
  @RequirePermission('shipments.dispatch')
  @ApiOperation({ summary: 'Tell this customer every so many minutes where it is, or stop that' })
  async regular(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RegularDto) {
    return this.updates.regular(user, id, dto.on, await this.access.requireScope(user, 'shipments.dispatch'));
  }

  @Post('told')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('shipments.dispatch')
  @ApiOperation({ summary: 'Somebody sent the receiver their page from their own WhatsApp' })
  async told(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.updates.told(user, id, await this.access.requireScope(user, 'shipments.dispatch'));
  }

  @Post('tracking-link')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('shipments.dispatch')
  @ApiOperation({ summary: "The customer's own page for this delivery" })
  async link(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.updates.link(user, id, await this.access.requireScope(user, 'shipments.dispatch'));
  }
}

@ApiTags('Customer updates')
@ApiBearerAuth()
@Controller('receivers')
export class ReceiversController {
  constructor(private readonly updates: DeliveryUpdatesService, private readonly access: AccessService) {}

  @Get('to-tell')
  @RequirePermission('shipments.dispatch')
  @ApiOperation({ summary: "Today's clients (or receivers, when they are told directly) with their page and the words to send, who has not heard yet first" })
  async toTell(@CurrentUser() user: AuthUser, @Query() dto: ToTellDto) {
    return this.updates.toTell(user, dto.branchId, await this.access.requireScope(user, 'shipments.dispatch'));
  }

  @Post('clients/:id/told')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('shipments.dispatch')
  @ApiOperation({ summary: 'Somebody sent a client their page of today from their own WhatsApp' })
  async toldClient(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.updates.toldClient(user, id, await this.access.requireScope(user, 'shipments.dispatch'));
  }
}

@ApiTags('Delivery tracking (no login)')
@Public()
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller('track')
export class TrackController {
  constructor(private readonly updates: DeliveryUpdatesService) {}

  @Get(':token')
  @ApiOperation({ summary: "What the customer's tracking page shows" })
  page(@Param('token') token: string) {
    return this.updates.page(token);
  }

  @Post(':token/ready')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Can somebody receive it: yes, another day, or another address' })
  ready(@Param('token') token: string, @Body() dto: ReadyDto) {
    return this.updates.ready(token, dto);
  }

  @Post(':token/came')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'After a failed delivery: did the rider come?' })
  came(@Param('token') token: string, @Body() dto: CameDto) {
    return this.updates.came(token, dto.came);
  }

  @Post(':token/regular')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop the messages about where it is, or start them again' })
  regular(@Param('token') token: string, @Body() dto: RegularDto) {
    return this.updates.regularByCustomer(token, dto.on);
  }
}
