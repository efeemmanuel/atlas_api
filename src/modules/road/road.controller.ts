/**
 * The road, for the command center (signed in, under /api/v1; "Shipments" on).
 *   GET  /road/attention?branchId=     fleet.view    everything that needs somebody, worst first
 *   GET  /road/ahead?branchId=         shipments.view   deliveries due by today, and whether they will make it
 *   GET  /road/trips/:id               shipments.view   one trip's story
 *   POST /road/events/:id/handle       shipments.dispatch      what was done about it
 *   GET  /map-zones                    fleet.view
 *   POST, PUT, DELETE /map-zones       shipments.dispatch
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { FleetMapQuery } from '../tracking/tracking.controller';
import { RoadViewsService } from './road-views.service';
import { HandleDto, ZoneDto } from './road.dto';
import { RoadService } from './road.service';

@ApiTags('Command centre') @ApiBearerAuth()
@Controller('road')
export class RoadController {
  constructor(private readonly road: RoadService, private readonly views: RoadViewsService, private readonly access: AccessService) {}

  @Get('attention') @RequirePermission('fleet.view') @ApiOperation({ summary: 'Everything that needs somebody, worst first' })
  async attention(@CurrentUser() user: AuthUser, @Query() q: FleetMapQuery) {
    const all = await this.access.getAccess(user.tenantId, user.userId);
    return { data: await this.views.attention(user.tenantId, { vehicles: await this.access.requireScope(user, 'fleet.view'), shipments: all.get('shipments.view') ?? null, drivers: null }, q.branchId) };
  }

  @Get('ahead') @RequirePermission('shipments.view') @ApiOperation({ summary: 'Deliveries due by today: in time, tight, or late' })
  async ahead(@CurrentUser() user: AuthUser, @Query() q: FleetMapQuery) {
    return this.views.ahead(user.tenantId, await this.access.requireScope(user, 'shipments.view'), q.branchId);
  }

  @Get('trips/:id') @RequirePermission('shipments.view') @ApiOperation({ summary: "One trip's story: speed, stops, messages" })
  async story(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    const all = await this.access.getAccess(user.tenantId, user.userId);
    return this.views.story(user.tenantId, id, await this.access.requireScope(user, 'shipments.view'), {
      vehicles: all.has('fleet.view'), drivers: all.has('fleet.view'),
    });
  }

  @Post('events/:id/handle') @HttpCode(HttpStatus.OK) @RequirePermission('shipments.dispatch') @ApiOperation({ summary: 'Write what was done; it leaves the list' })
  async handle(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HandleDto) {
    return this.road.handle(user, id, dto.note, await this.access.requireScope(user, 'shipments.dispatch'));
  }
}

@ApiTags('Zones on the map') @ApiBearerAuth()
@Controller('map-zones')
export class ZonesController {
  constructor(private readonly road: RoadService, private readonly access: AccessService) {}

  @Get() @RequirePermission('fleet.view')
  async list(@CurrentUser() user: AuthUser) {
    return { data: await this.road.zones(user.tenantId, await this.access.requireScope(user, 'fleet.view')) };
  }
  @Post() @RequirePermission('shipments.dispatch')
  async add(@CurrentUser() user: AuthUser, @Body() dto: ZoneDto) {
    return this.road.saveZone(user, null, dto, await this.access.requireScope(user, 'shipments.dispatch'));
  }
  @Put(':id') @RequirePermission('shipments.dispatch')
  async save(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ZoneDto) {
    return this.road.saveZone(user, id, dto, await this.access.requireScope(user, 'shipments.dispatch'));
  }
  @Delete(':id') @RequirePermission('shipments.dispatch')
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.road.removeZone(user, id, await this.access.requireScope(user, 'shipments.dispatch'));
  }
}
