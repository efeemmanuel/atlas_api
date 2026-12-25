/**
 * Trips, under /api/v1. Every answer after a change is the trip as it is now.
 *   GET   /shipments/:id/trip                  shipments.view      the whole trip: before leaving, on the road, back
 *   POST  /shipments/:id/trip/check            shipments.dispatch  the safety check
 *   POST  /shipments/:id/trip/release          trips.release       let it go although it failed
 *   POST  /shipments/:id/trip/seal, /odometer  shipments.dispatch
 *   POST  /shipments/:id/trip/money            trips.money         money given, or brought back
 *   POST  /shipments/:id/trip/receipts         trips.money         a receipt written down in the office
 *   POST  /shipments/:id/trip/money/:entry/decide, /undo   trips.money
 *   PATCH /shipments/:id/trip/price            shipments.manage + private.prices
 *   GET, POST /shipments/:id/return-loads      shipments.assign    loads for the way back; give one to the same crew
 *   GET   /vehicles/:id/results                vehicles.view + costs.view
 *   GET   /drivers/:id/score                   drivers.view
 * The driver, on their link (no sign-in):
 *   GET   /delivery-links/:token/trip, POST …/trip/check, seal, odometer, receipts, photos, money/:entry/received
 */
import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsIn, IsOptional } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { MAX_PHOTO_BYTES } from '../../common/image-type';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { ShipmentsService } from '../shipments/shipments.service';
import { TripInsightsService } from './trip-insights.service';
import { CheckDto, DecideDto, MoneyDto, NoteDto, PriceDto, ReadingDto, SealDto, SpentDto, TakeBackDto } from './trips.dto';
import { TripsService } from './trips.service';

const OnePhoto = () => UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_PHOTO_BYTES + 1, files: 1 } }));
const PHOTO = { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } };
type Upload = { buffer: Buffer; size: number };

class ResultsQuery {
  @ApiPropertyOptional({ enum: [30, 90, 365], default: 30 }) @IsOptional() @Type(() => Number) @IsIn([30, 90, 365]) days = 30;
}

@ApiTags('Trips') @ApiBearerAuth() @RequireModule('shipments')
@Controller('shipments/:id')
export class TripsController {
  constructor(private readonly trips: TripsService, private readonly insights: TripInsightsService, private readonly access: AccessService, private readonly shipments: ShipmentsService) {}

  private async load(user: AuthUser, id: string, permission: string) {
    return this.trips.find(user.tenantId, id, await this.access.requireScope(user, permission));
  }
  private async now(user: AuthUser, id: string) {
    return this.trips.view(user, id, await this.access.requireScope(user, 'shipments.view'));
  }

  @Get('trip') @RequirePermission('shipments.view') @ApiOperation({ summary: 'The trip: before leaving, on the road, back; and what you can do' })
  view(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.now(user, id);
  }

  @Post('trip/check') @HttpCode(HttpStatus.OK) @RequirePermission('shipments.dispatch') @ApiOperation({ summary: 'The safety check, done by the office' })
  async check(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CheckDto) {
    await this.trips.check(await this.load(user, id, 'shipments.dispatch'), dto, user.userId);
    return this.now(user, id);
  }

  @Post('trip/release') @HttpCode(HttpStatus.OK) @RequirePermission('trips.release') @ApiOperation({ summary: 'Let it go although the check failed. The owners are told' })
  async release(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto) {
    await this.trips.release(user, await this.load(user, id, 'trips.release'), dto.note);
    return this.now(user, id);
  }

  @Post('trip/seal') @HttpCode(HttpStatus.OK) @RequirePermission('shipments.dispatch') @ApiOperation({ summary: 'The number and photo of the seal on the doors' })
  async seal(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SealDto) {
    await this.trips.seal(await this.load(user, id, 'shipments.dispatch'), dto, user.userId);
    return this.now(user, id);
  }

  @Post('trip/odometer') @HttpCode(HttpStatus.OK) @RequirePermission('shipments.dispatch') @ApiOperation({ summary: 'What the odometer said when it left, or when it was back' })
  async odometer(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReadingDto) {
    await this.trips.reading(await this.load(user, id, 'shipments.dispatch'), dto, user.userId);
    return this.now(user, id);
  }

  @Post('trip/money') @HttpCode(HttpStatus.OK) @RequireModule('costs') @RequirePermission('trips.money') @ApiOperation({ summary: 'Money given to the driver, or brought back' })
  async money(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MoneyDto) {
    await this.trips.give(user, await this.load(user, id, 'trips.money'), dto);
    return this.now(user, id);
  }

  @Post('trip/receipts') @HttpCode(HttpStatus.OK) @RequireModule('costs') @RequirePermission('trips.money') @ApiOperation({ summary: 'A receipt written down in the office. Somebody else checks it' })
  async receipt(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SpentDto) {
    await this.trips.spent(await this.load(user, id, 'trips.money'), dto, user.userId);
    return this.now(user, id);
  }

  @Post('trip/money/:entry/decide') @HttpCode(HttpStatus.OK) @RequireModule('costs') @RequirePermission('trips.money') @ApiOperation({ summary: 'Count a receipt, or refuse it with a reason' })
  async decide(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('entry', ParseUUIDPipe) entry: string, @Body() dto: DecideDto) {
    await this.trips.decide(user, await this.load(user, id, 'trips.money'), entry, dto);
    return this.now(user, id);
  }

  @Post('trip/money/:entry/undo') @HttpCode(HttpStatus.OK) @RequireModule('costs') @RequirePermission('trips.money') @ApiOperation({ summary: 'Take back a mistake, with a reason' })
  async undo(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('entry', ParseUUIDPipe) entry: string, @Body() dto: NoteDto) {
    await this.trips.undo(user, await this.load(user, id, 'trips.money'), entry, dto.note);
    return this.now(user, id);
  }

  @Patch('trip/price') @RequirePermission('shipments.manage') @ApiOperation({ summary: 'What the customer pays for this delivery, and for waiting' })
  async price(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PriceDto) {
    await this.load(user, id, 'private.prices');
    await this.trips.price(user, await this.load(user, id, 'shipments.manage'), dto);
    return this.now(user, id);
  }

  @Post('trip/photos') @RequirePermission('shipments.view') @OnePhoto() @ApiConsumes('multipart/form-data') @ApiBody(PHOTO) @ApiOperation({ summary: 'A photo of a receipt or a seal, before the form itself' })
  async addPhoto(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file?: Upload) {
    const held = await this.access.getAccess(user.tenantId, user.userId);
    return this.trips.addPhoto(await this.load(user, id, held.has('trips.money') ? 'trips.money' : 'shipments.dispatch'), file, user.userId);
  }

  @Get('trip/photos/:photoId') @RequirePermission('shipments.view') @Header('Cache-Control', 'private, max-age=3600') @Header('X-Content-Type-Options', 'nosniff') @ApiOperation({ summary: 'A photo of this trip' })
  async photo(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('photoId', ParseUUIDPipe) photoId: string) {
    const p = await this.trips.photo(await this.load(user, id, 'shipments.view'), photoId);
    return new StreamableFile(p.data, { type: p.mimeType });
  }

  @Post('return-loads') @HttpCode(HttpStatus.OK) @RequirePermission('shipments.assign') @ApiOperation({ summary: 'Give one of them to the same driver and vehicle' })
  async takeBack(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TakeBackDto) {
    return this.shipments.takeBack(user, id, dto.shipmentId, await this.access.requireScope(user, 'shipments.assign'));
  }

  @Get('return-loads') @RequirePermission('shipments.assign') @ApiOperation({ summary: 'Loads that wait near where it unloads and go its way home' })
  async back(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    const scope = await this.access.requireScope(user, 'shipments.assign');
    return this.insights.back(await this.trips.find(user.tenantId, id, scope), scope);
  }
}

@ApiTags('Trips') @ApiBearerAuth()
@Controller()
export class TripInsightsController {
  constructor(private readonly insights: TripInsightsService, private readonly access: AccessService) {}

  @Get('vehicles/:id/results') @RequireModule('costs') @RequirePermission('costs.view') @ApiOperation({ summary: 'What a vehicle earned, cost and used' })
  async vehicle(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() q: ResultsQuery) {
    const held = await this.access.getAccess(user.tenantId, user.userId);
    await this.access.requireScope(user, 'costs.view');
    return this.insights.vehicle(user, id, q.days, await this.access.requireScope(user, 'vehicles.view'), { prices: held.has('private.prices'), servicing: held.has('private.servicing') });
  }

  @Get('drivers/:id/score') @RequireModule('shipments') @RequirePermission('drivers.view') @ApiOperation({ summary: "How a driver's trips went, part by part" })
  async score(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.insights.score(user.tenantId, id, await this.access.requireScope(user, 'drivers.view'));
  }
}

@ApiTags('Delivery links (no login)') @Public() @Throttle({ default: { limit: 40, ttl: 60_000 } })
@Controller('delivery-links/:token/trip')
export class DriverTripController {
  constructor(private readonly trips: TripsService) {}

  @Get() @ApiOperation({ summary: "The driver's part of the trip; goes on for three days after the delivery" })
  view(@Param('token') token: string) {
    return this.trips.forDriver(token);
  }

  @Post('check') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The safety check' })
  async check(@Param('token') token: string, @Body() dto: CheckDto) {
    await this.trips.check(await this.trips.ofLink(token), dto, null);
    return this.trips.forDriver(token);
  }

  @Post('seal') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The seal on the doors' })
  async seal(@Param('token') token: string, @Body() dto: SealDto) {
    await this.trips.seal(await this.trips.ofLink(token), dto, null);
    return this.trips.forDriver(token);
  }

  @Post('odometer') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'What the odometer says' })
  async odometer(@Param('token') token: string, @Body() dto: ReadingDto) {
    await this.trips.reading(await this.trips.ofLink(token), dto, null);
    return this.trips.forDriver(token);
  }

  @Post('receipts') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Something paid on the road, with its receipt' })
  async receipt(@Param('token') token: string, @Body() dto: SpentDto) {
    await this.trips.spent(await this.trips.ofLink(token), dto, null);
    return this.trips.forDriver(token);
  }

  @Post('money/:entry/received') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The money given is in my hands' })
  async received(@Param('token') token: string, @Param('entry', ParseUUIDPipe) entry: string) {
    await this.trips.received(await this.trips.ofLink(token), entry);
    return this.trips.forDriver(token);
  }

  @Post('photos') @OnePhoto() @ApiConsumes('multipart/form-data') @ApiBody(PHOTO) @ApiOperation({ summary: 'A photo, before the form itself' })
  async photo(@Param('token') token: string, @UploadedFile() file?: Upload) {
    return this.trips.addPhoto(await this.trips.ofLink(token), file, null);
  }
}
