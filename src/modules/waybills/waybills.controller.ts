/**
 * Waybills, under /api/v1. Every answer after a change is how it is now.
 *   GET, PUT /shipments/:id/waybill                       shipments.view / shipments.manage
 *   GET  /shipments/:id/waybill/paper                     shipments.view       what is printed
 *   PUT  /shipments/:id/waybill/checkpoints               shipments.manage     all of them, in order
 *   POST /shipments/:id/waybill/checkpoints/:point        shipments.dispatch   passed, or not after all
 *   POST /shipments/:id/waybill/counts                    shipments.dispatch (loading) or shipments.deliver (unloading)
 * The driver, on their link (no sign-in):
 *   GET  /delivery-links/:token/load, /load/paper, POST …/load/checkpoints/:point, …/load/counts
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { TripsService } from '../trips/trips.service';
import { CountDto, PassDto, PointsDto, WaybillDto } from './waybills.dto';
import { WaybillsService } from './waybills.service';

@ApiTags('Waybills') @ApiBearerAuth() @RequireModule('waybills')
@Controller('shipments/:id/waybill')
export class WaybillsController {
  constructor(private readonly waybills: WaybillsService, private readonly trips: TripsService, private readonly access: AccessService) {}

  private async load(user: AuthUser, id: string, permission: string) {
    return this.trips.find(user.tenantId, id, await this.access.requireScope(user, permission));
  }

  @Get() @RequirePermission('shipments.view') @ApiOperation({ summary: 'Its waybill, papers, checkpoints and counts, and what you can do' })
  async view(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.waybills.view(user, id, await this.access.requireScope(user, 'shipments.view'));
  }

  @Get('paper') @RequirePermission('shipments.view') @ApiOperation({ summary: 'The waybill as it is printed' })
  async paper(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.waybills.officePaper(user, id, await this.access.requireScope(user, 'shipments.view'));
  }

  @Put() @RequirePermission('shipments.manage') @ApiOperation({ summary: 'Make the waybill, or change it' })
  async save(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: WaybillDto) {
    await this.waybills.save(user, await this.load(user, id, 'shipments.manage'), dto);
    return this.view(user, id);
  }

  @Put('checkpoints') @RequirePermission('shipments.manage') @ApiOperation({ summary: 'The checkpoints on its way' })
  async points(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PointsDto) {
    await this.waybills.setPoints(user, await this.load(user, id, 'shipments.manage'), dto);
    return this.view(user, id);
  }

  @Post('checkpoints/:point') @HttpCode(HttpStatus.OK) @RequirePermission('shipments.dispatch') @ApiOperation({ summary: 'It passed this checkpoint' })
  async pass(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('point', ParseUUIDPipe) point: string, @Body() dto: PassDto) {
    await this.waybills.pass(await this.load(user, id, 'shipments.dispatch'), point, dto, user.userId);
    return this.view(user, id);
  }

  @Post('counts') @HttpCode(HttpStatus.OK) @RequirePermission('shipments.view') @ApiOperation({ summary: 'What you counted at loading or unloading' })
  async count(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CountDto) {
    await this.waybills.count(await this.load(user, id, dto.at === 'loading' ? 'shipments.dispatch' : 'shipments.deliver'), dto, user.userId);
    return this.view(user, id);
  }
}

@ApiTags('Delivery links (no login)') @Public() @Throttle({ default: { limit: 40, ttl: 60_000 } })
@Controller('delivery-links/:token/load')
export class DriverLoadController {
  constructor(private readonly waybills: WaybillsService) {}

  @Get() @ApiOperation({ summary: 'What the driver counts, and the checkpoints on the way' })
  view(@Param('token') token: string) {
    return this.waybills.forDriver(token);
  }

  @Get('paper') @ApiOperation({ summary: 'The waybill, to show at a checkpoint' })
  paper(@Param('token') token: string) {
    return this.waybills.driverPaper(token);
  }

  @Post('checkpoints/:point') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Passed this one' })
  pass(@Param('token') token: string, @Param('point', ParseUUIDPipe) point: string, @Body() dto: PassDto) {
    return this.waybills.passByLink(token, point, dto);
  }

  @Post('counts') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'What the driver counted' })
  count(@Param('token') token: string, @Body() dto: CountDto) {
    return this.waybills.countByLink(token, dto);
  }
}
