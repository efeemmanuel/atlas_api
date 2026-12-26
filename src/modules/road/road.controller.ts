/**
 * The road, for the command center (signed in, under /api/v1; "Shipments" on).
 *   GET  /road/attention?branchId=     vehicles.view    everything that needs somebody, worst first. Also with only "Trips and tickets" on
 *   GET  /road/ahead?branchId=         shipments.view   deliveries due by today, and whether they will make it
 *   GET  /road/trips/:id               shipments.view   one trip's story
 *   POST /road/events/:id/handle       road.handle      what was done about it
 *   GET  /map-zones                    vehicles.view
 *   POST, PUT, DELETE /map-zones       road.zones
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { SettingsService } from '../settings/settings.service';
import { FleetMapQuery } from '../tracking/tracking.controller';
import { RoadViewsService } from './road-views.service';
import { HandleDto, ZoneDto } from './road.dto';
import { RoadService } from './road.service';

@ApiTags('Command centre') @ApiBearerAuth() @RequireModule('shipments')
@Controller('road')
export class RoadController {
  constructor(private readonly road: RoadService, private readonly views: RoadViewsService, private readonly access: AccessService, private readonly settings: SettingsService) {}

  @Get('attention') @RequireModule('shipments', 'passengers') @RequirePermission('vehicles.view') @ApiOperation({ summary: 'Everything that needs somebody, worst first' })
  async attention(@CurrentUser() user: AuthUser, @Query() q: FleetMapQuery) {
    const [all, shipmentsOn, tripsOn] = await Promise.all([this.access.getAccess(user.tenantId, user.userId), this.settings.isModuleEnabled(user.tenantId, 'shipments'), this.settings.isModuleEnabled(user.tenantId, 'passengers')]);
    return { data: await this.views.attention(user.tenantId, { vehicles: await this.access.requireScope(user, 'vehicles.view'), shipments: (shipmentsOn && all.get('shipments.view')) || null, drivers: null, trips: tripsOn ? (all.get('passengers.view') ?? null) : undefined }, q.branchId) };
  }

  @Get('ahead') @RequirePermission('shipments.view') @ApiOperation({ summary: 'Deliveries due by today: in time, tight, or late' })
  async ahead(@CurrentUser() user: AuthUser, @Query() q: FleetMapQuery) {
    return this.views.ahead(user.tenantId, await this.access.requireScope(user, 'shipments.view'), q.branchId);
  }

  @Get('trips/:id') @RequirePermission('shipments.view') @ApiOperation({ summary: "One trip's story: speed, stops, papers, money, messages" })
  async story(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    const all = await this.access.getAccess(user.tenantId, user.userId);
    return this.views.story(user.tenantId, id, await this.access.requireScope(user, 'shipments.view'), {
      costs: all.has('costs.view') && (await this.settings.isModuleEnabled(user.tenantId, 'costs')), vehicles: all.has('vehicles.view'), drivers: all.has('drivers.view'),
    });
  }

  @Post('events/:id/handle') @HttpCode(HttpStatus.OK) @RequirePermission('road.handle') @ApiOperation({ summary: 'Write what was done; it leaves the list' })
  async handle(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HandleDto) {
    return this.road.handle(user, id, dto.note, await this.access.requireScope(user, 'road.handle'));
  }
}

@ApiTags('Zones on the map') @ApiBearerAuth() @RequireModule('shipments')
@Controller('map-zones')
export class ZonesController {
  constructor(private readonly road: RoadService, private readonly access: AccessService) {}

  @Get() @RequirePermission('vehicles.view')
  async list(@CurrentUser() user: AuthUser) {
    return { data: await this.road.zones(user.tenantId, await this.access.requireScope(user, 'vehicles.view')) };
  }
  @Post() @RequirePermission('road.zones')
  async add(@CurrentUser() user: AuthUser, @Body() dto: ZoneDto) {
    return this.road.saveZone(user, null, dto, await this.access.requireScope(user, 'road.zones'));
  }
  @Put(':id') @RequirePermission('road.zones')
  async save(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ZoneDto) {
    return this.road.saveZone(user, id, dto, await this.access.requireScope(user, 'road.zones'));
  }
  @Delete(':id') @RequirePermission('road.zones')
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.road.removeZone(user, id, await this.access.requireScope(user, 'road.zones'));
  }
}
