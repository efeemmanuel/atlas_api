/**
 * Command centre (signed in, under /api/v1). Needs the "Fleet and drivers" module on.
 *   GET /fleet-map?branchId=   vehicles.view   every vehicle in your branches, where it was last seen and what it carries
 * Shipment and driver details are left out for people who can't see shipments or drivers.
 */
import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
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

@ApiTags('Command centre')
@ApiBearerAuth()
@RequireModule('fleet')
@Controller('fleet-map')
export class TrackingController {
  constructor(
    private readonly tracking: TrackingService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
  ) {}

  @Get()
  @RequirePermission('vehicles.view')
  @ApiOperation({ summary: 'Every vehicle, where it was last seen, and what it carries' })
  async map(@CurrentUser() user: AuthUser, @Query() query: FleetMapQuery) {
    const [vehicles, all, shipmentsOn] = await Promise.all([
      this.access.requireScope(user, 'vehicles.view'),
      this.access.getAccess(user.tenantId, user.userId),
      this.settings.isModuleEnabled(user.tenantId, 'shipments'),
    ]);
    return this.tracking.map(user.tenantId, { vehicles, shipments: (shipmentsOn && all.get('shipments.view')) || null, drivers: all.get('drivers.view') ?? null }, query.branchId);
  }
}
