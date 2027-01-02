/**
 * Proof of delivery routes (under /api/v1).
 *
 * Staff (signed in, "Shipments" module on):
 *   POST /shipments/:id/links                    shipments.dispatch      { role: driver | receiver } -> token + url (shown once)
 *   GET  /shipments/:id/proof                    shipments.view  custody records, proof, loaded vs received
 *   POST /shipments/:id/custody/:recordId/correct shipments.dispatch     a new linked record; the original stays
 *
 * Link holders (no login; the token is the key; rate-limited):
 *   GET  /delivery-links/:token
 *   POST /delivery-links/:token/confirm-loading   driver only
 *   POST /delivery-links/:token/position          driver only, while the goods are on the road
 *   POST /delivery-links/:token/send-code
 *   POST /delivery-links/:token/receive
 *   POST /delivery-links/:token/failed            driver only: nobody there, refused, ...
 *
 * A rider's own page opens on one phone (rider-phone.guard.ts), with everything they carry (each delivery opens as /delivery-links/<page token>.<delivery id>):
 *   POST /rider-pages/:driverId                   shipments.dispatch      its address;  /renew makes another one
 *   GET  /rider-page/:token                       no login;  /agree and /position are for all of it at once
 */
import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { AgreeDto } from '../consent/consent.dto';
import { ConfirmLoadingDto, CorrectionDto, CouldNotDeliverDto, GoingThereDto, IssueLinkDto, LetPhoneInDto, PhoneDto, PositionDto, ReceiveDto } from './dto/pod.dto';
import { AnswerDto, ReportDto } from '../road/road.dto';
import { PodService } from './pod.service';
import { PHONE_HEADER, RiderPhoneGuard } from './rider-phone.guard';
import { RiderPageService } from './rider-page.service';

@ApiTags('Proof of delivery')
@ApiBearerAuth()
@Controller('shipments/:id')
export class PodStaffController {
  constructor(
    private readonly pod: PodService,
    private readonly access: AccessService,
  ) {}

  @Post('links')
  @RequirePermission('shipments.dispatch')
  @ApiOperation({ summary: 'A delivery link for the driver or receiver (closes any earlier open link of that role)' })
  async issue(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: IssueLinkDto) {
    return this.pod.issueLink(user, id, dto.role, await this.access.requireScope(user, 'shipments.dispatch'), dto.send);
  }

  @Get('proof')
  @RequirePermission('shipments.view')
  @ApiOperation({ summary: 'Custody records, proof and loaded-vs-received differences' })
  async proof(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.pod.proof(user.tenantId, id, await this.access.requireScope(user, 'shipments.view'));
  }

  @Post('custody/:recordId/correct')
  @RequirePermission('pod.nocode')
  @ApiOperation({ summary: 'Correct a custody record (adds a new linked record; the original never changes)' })
  async correct(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('recordId', ParseUUIDPipe) recordId: string, @Body() dto: CorrectionDto) {
    return this.pod.correct(user, id, recordId, dto, await this.access.requireScope(user, 'pod.nocode'));
  }
}

@ApiTags('Delivery links (no login)')
@Public()
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@UseGuards(RiderPhoneGuard)
@Controller('delivery-links/:token')
export class DeliveryLinksController {
  constructor(private readonly pod: PodService) {}

  @Get()
  @ApiOperation({ summary: 'What this link opens: one shipment and its lines' })
  open(@Param('token') token: string) {
    return this.pod.open(token);
  }

  @Post('confirm-loading')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Driver confirms loaded quantities' })
  confirmLoading(@Param('token') token: string, @Body() dto: ConfirmLoadingDto) {
    return this.pod.confirmLoading(token, dto);
  }

  @Post('agree')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'The driver agrees to share their position' })
  agree(@Param('token') token: string, @Body() dto: AgreeDto) {
    return this.pod.agree(token, dto.version);
  }

  /** Sent every half minute. The limit is per internet address, which many phones on one network share. */
  @Post('position')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @ApiOperation({ summary: "Where the driver's phone is, for the live map" })
  position(@Param('token') token: string, @Body() dto: PositionDto) {
    return this.pod.position(token, dto);
  }

  @Post('report')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'SOS, a breakdown, an accident, a checkpoint, a bad road: the office hears at once' })
  report(@Param('token') token: string, @Body() dto: ReportDto) {
    return this.pod.report(token, dto);
  }

  @Post('questions/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'The driver says why they stopped or took another road' })
  answer(@Param('token') token: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AnswerDto) {
    return this.pod.answer(token, id, dto);
  }

  @Post('going-there')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'A rider from outside is on the way to this one now, or has other stops first' })
  goingThere(@Param('token') token: string, @Body() dto: GoingThereDto) {
    return this.pod.goingThere(token, dto.going);
  }

  @Post('send-code')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOperation({ summary: "Send the receiver their 4-digit code by SMS" })
  sendCode(@Param('token') token: string) {
    return this.pod.sendCode(token);
  }

  @Post('failed')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "The driver was there but couldn't deliver: why, from where, and a photo" })
  failed(@Param('token') token: string, @Body() dto: CouldNotDeliverDto) {
    return this.pod.failed(token, dto);
  }

  @Post('receive')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Receiver confirms quantities with proof; the shipment is delivered' })
  receive(@Param('token') token: string, @Body() dto: ReceiveDto) {
    return this.pod.receive(token, dto);
  }
}

@ApiTags('Rider pages')
@ApiBearerAuth()
@Controller('rider-pages/:driverId')
export class RiderPagesController {
  constructor(private readonly pages: RiderPageService, private readonly access: AccessService) {}

  @Post()
  @RequirePermission('shipments.dispatch', 'fleet.view')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "The address of a rider's own page" })
  async link(@CurrentUser() user: AuthUser, @Param('driverId', ParseUUIDPipe) id: string) {
    return this.pages.link(user, id, await this.access.requireScope(user, 'shipments.dispatch'));
  }

  @Get()
  @RequirePermission('shipments.dispatch', 'fleet.view')
  @ApiOperation({ summary: 'Which phone it opens on, and which one asks' })
  async phones(@CurrentUser() user: AuthUser, @Param('driverId', ParseUUIDPipe) id: string) {
    return this.pages.phones(user, id, await this.access.requireScope(user, 'shipments.dispatch'));
  }

  @Post('phone')
  @RequirePermission('shipments.dispatch', 'fleet.view')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Let the phone in that asks, in place of the first one, or say no' })
  async decide(@CurrentUser() user: AuthUser, @Param('driverId', ParseUUIDPipe) id: string, @Body() dto: LetPhoneInDto) {
    return this.pages.decide(user, id, dto.ask, dto.yes, await this.access.requireScope(user, 'shipments.dispatch'));
  }

  @Post('renew')
  @RequirePermission('shipments.dispatch', 'fleet.view')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Another address; the old one stops working' })
  async renew(@CurrentUser() user: AuthUser, @Param('driverId', ParseUUIDPipe) id: string) {
    return this.pages.renew(user, id, await this.access.requireScope(user, 'shipments.dispatch'));
  }
}

@ApiTags('Rider page (no login)')
@Public()
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller('rider-page/:token')
export class RiderPageController {
  constructor(private readonly pages: RiderPageService) {}

  @Get()
  @ApiOperation({ summary: 'Everything this rider carries, and the cash they hold' })
  page(@Param('token') token: string, @Headers(PHONE_HEADER) phone?: string) {
    return this.pages.page(token, phone);
  }

  @Post('phone')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'This is my phone: the first one is in, another one asks the office. The web app sends its key as x-rider-phone' })
  phone(@Param('token') token: string, @Body() dto: PhoneDto, @Headers(PHONE_HEADER) phone = '') {
    return this.pages.phone(token, phone, dto.name);
  }

  @Post('agree')
  @UseGuards(RiderPhoneGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'The rider agrees to share their position' })
  agree(@Param('token') token: string, @Body() dto: AgreeDto) {
    return this.pages.agree(token, dto.version);
  }

  @Post('position')
  @UseGuards(RiderPhoneGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @ApiOperation({ summary: "Where the rider's phone is, for every delivery they have on the road" })
  position(@Param('token') token: string, @Body() dto: PositionDto) {
    return this.pages.position(token, dto);
  }
}
