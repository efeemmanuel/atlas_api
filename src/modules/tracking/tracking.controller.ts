/**
 * Command centre (signed in, under /api/v1). Needs "Fleet and drivers" or "Shipments" on. A business without vehicles of its own sees who carries its deliveries now.
 *   GET /fleet-map?branchId=   vehicles.view, or shipments.view without a fleet   every vehicle in your branches, where it was last seen and what it carries
 *   GET /fleet-map/trips/:shipmentId   shipments.view   the goods on a picked vehicle, and the road it takes
 *   GET /fleet-map/trail?day=&branchId=   vehicles.view   where they went on one day (kept for 30 days)
 * Shipment and driver details are left out for people who can't see shipments or drivers.
 */
import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsISO8601, IsOptional, IsUUID, Matches } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { SettingsService } from '../settings/settings.service';
import { TrackingService } from './tracking.service';

export class FleetMapQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;
}

export class TrailQuery extends FleetMapQuery {
  @ApiProperty({ example: '2026-12-24' }) @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Day must look like 2026-12-24.' }) @IsISO8601({ strict: true }, { message: 'Day must be a real date.' })
  day: string;
}

@ApiTags('Command centre')
@ApiBearerAuth()
@RequireModule('fleet', 'shipments')
@Controller('fleet-map')
export class TrackingController {
  constructor(
    private readonly tracking: TrackingService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Every vehicle, where it was last seen, and what it carries' })
  async map(@CurrentUser() user: AuthUser, @Query() query: FleetMapQuery) {
    const [all, shipmentsOn, fleetOn, tripsOn] = await Promise.all([
      this.access.getAccess(user.tenantId, user.userId),
      this.settings.isModuleEnabled(user.tenantId, 'shipments'),
      this.settings.isModuleEnabled(user.tenantId, 'fleet'),
      this.settings.isModuleEnabled(user.tenantId, 'passengers'),
    ]);
    const vehicles = fleetOn ? await this.access.requireScope(user, 'vehicles.view') : (await this.access.requireScope(user, 'shipments.view'), []);
    return this.tracking.map(user.tenantId, { vehicles, shipments: (shipmentsOn && all.get('shipments.view')) || null, drivers: all.get('drivers.view') ?? null, trips: tripsOn ? (all.get('passengers.view') ?? null) : undefined }, query.branchId);
  }

  @Get('trips/:shipmentId')
  @RequireModule('shipments')
  @RequirePermission('shipments.view')
  @ApiOperation({ summary: 'The goods on a picked vehicle, and the road it takes' })
  async trip(@CurrentUser() user: AuthUser, @Param('shipmentId', ParseUUIDPipe) id: string) {
    const trip = await this.tracking.trip(user.tenantId, await this.access.requireScope(user, 'shipments.view'), id);
    if (!trip) throw new NotFoundException({ code: 'SHIPMENT_NOT_FOUND', message: 'Shipment not found.' });
    return trip;
  }

  @Get('trail')
  @RequireModule('fleet')
  @RequirePermission('vehicles.view')
  @ApiOperation({ summary: 'Where the vehicles went on one day, for the replay' })
  async trail(@CurrentUser() user: AuthUser, @Query() query: TrailQuery) {
    const [scope, organisation] = await Promise.all([this.access.requireScope(user, 'vehicles.view'), this.settings.getOrganisation(user.tenantId)]);
    return this.tracking.trail(user.tenantId, scope, query.day, organisation.timezone, query.branchId);
  }
}
