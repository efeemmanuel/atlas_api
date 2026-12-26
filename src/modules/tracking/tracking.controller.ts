/**
 * Live map (signed in, under /api/v1). Needs "Fleet and drivers" or "Shipments" on. A business without vehicles of its own sees who carries its deliveries now.
 *   GET /fleet-map?branchId=   fleet.view, or shipments.view without a fleet   every vehicle in your branches, where it was last seen and what it carries
 *   GET /fleet-map/trips/:shipmentId   shipments.view   the goods on a picked vehicle, and the road it takes
 *   GET /fleet-map/replay?day=&branchId=   fleet.view   riders with something to replay on a day (places are kept for 30 days)
 *   GET /fleet-map/replay/:riderId?day=   fleet.view   one rider's day; what they carried only with shipments.view
 * Shipment and driver details are left out for people who can't see shipments or drivers.
 */
import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsISO8601, IsOptional, IsUUID, Matches } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { SettingsService } from '../settings/settings.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { ReplayService } from './replay.service';
import { TrackingService } from './tracking.service';

export class FleetMapQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;
}

export class DayQuery {
  @ApiProperty({ example: '2026-12-24' }) @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Day must look like 2026-12-24.' }) @IsISO8601({ strict: true }, { message: 'Day must be a real date.' })
  day: string;
}

export class ReplayQuery extends DayQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;
}

@ApiTags('Live map')
@ApiBearerAuth()
@Controller('fleet-map')
export class TrackingController {
  constructor(
    private readonly tracking: TrackingService,
    private readonly replay: ReplayService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Every vehicle, where it was last seen, and what it carries' })
  async map(@CurrentUser() user: AuthUser, @Query() query: FleetMapQuery) {
    const all = await this.access.getAccess(user.tenantId, user.userId);
    const vehicles = await this.access.requireScope(user, 'fleet.view');
    return this.tracking.map(user.tenantId, { vehicles, shipments: all.get('shipments.view') ?? null, drivers: all.get('fleet.view') ?? null }, query.branchId);
  }

  @Get('trips/:shipmentId')
  @RequirePermission('shipments.view')
  @ApiOperation({ summary: 'The goods on a picked vehicle, and the road it takes' })
  async trip(@CurrentUser() user: AuthUser, @Param('shipmentId', ParseUUIDPipe) id: string) {
    const trip = await this.tracking.trip(user.tenantId, await this.access.requireScope(user, 'shipments.view'), id);
    if (!trip) throw new NotFoundException({ code: 'SHIPMENT_NOT_FOUND', message: 'Delivery not found.' });
    return trip;
  }

  @Get('replay')
  @RequirePermission('fleet.view')
  @ApiOperation({ summary: 'Riders with something to replay on a day' })
  async riders(@CurrentUser() user: AuthUser, @Query() query: ReplayQuery) {
    const x = await this.sees(user);
    return this.replay.riders(user.tenantId, x.riders, x.shipments, query.day, x.timezone, query.branchId);
  }

  @Get('replay/:riderId')
  @RequirePermission('fleet.view')
  @ApiOperation({ summary: "One rider's day: the way they went and what happened" })
  async day(@CurrentUser() user: AuthUser, @Param('riderId', ParseUUIDPipe) id: string, @Query() query: DayQuery) {
    const x = await this.sees(user);
    return this.replay.day(user.tenantId, x.riders, x.shipments, id, query.day, x.timezone);
  }

  private async sees(user: AuthUser) {
    const [riders, all, organisation] = await Promise.all([this.access.requireScope(user, 'fleet.view'), this.access.getAccess(user.tenantId, user.userId), this.settings.getOrganisation(user.tenantId)]);
    return { riders, shipments: all.get('shipments.view') ?? null, timezone: organisation.timezone };
  }
}
