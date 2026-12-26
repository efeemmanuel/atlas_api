/**
 * Driver routes (signed in, under /api/v1). Every route needs the "Fleet and drivers" module on.
 * Only drivers in the caller's branches are visible.
 *   GET  /drivers?branchId=&availability=&status=&licenceExpiringWithinDays=&q=   fleet.view
 *   GET  /drivers/assignable?branchId=&date=&q=&limit=     fleet.view    who can take a trip on that date
 *   POST /drivers                                fleet.manage
 *   GET  /drivers/:id                            fleet.view
 *   PATCH /drivers/:id                           fleet.manage
 *   POST /drivers/:id/availability               fleet.manage  { availability: available | off_duty }
 *   POST /drivers/:id/suspend                    fleet.manage  { reason }
 *   POST /drivers/:id/reinstate | deactivate     fleet.manage
 */
import { IsOptional, IsUUID } from 'class-validator';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiNotFoundResponse, ApiOperation, ApiPropertyOptional, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { AssignableQuery, CreateDriverDto, ListDriversQuery, SetAvailabilityDto, SuspendDriverDto, UpdateDriverDto } from './dto/driver.dto';
import { withAssigned } from '../vehicles/assigned';
import { withNow } from '../vehicles/on-the-road';
import { DriversService } from './drivers.service';


class BranchSummaryQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;
}

@ApiTags('Drivers')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@Controller('drivers')
export class DriversController {
  constructor(
    private readonly drivers: DriversService,
    private readonly access: AccessService,
    private readonly db: DataSource,
  ) {}

  /** With the vehicle they are assigned, as far as this person may see. */
  private async assigned<T extends { id: string }>(user: AuthUser, rows: T[]) {
    return withAssigned(this.db, user.tenantId, 'driver', rows, await this.access.getAccess(user.tenantId, user.userId));
  }

  /** And with who is out right now. */
  private async now<T extends { id: string }>(user: AuthUser, rows: T[]) {
    return withNow(this.db, user.tenantId, 'driver', await this.assigned(user, rows), await this.access.getAccess(user.tenantId, user.userId));
  }

  private scope(user: AuthUser, permission: string) {
    return this.access.requireScope(user, permission);
  }

  @Get('summary')
  @RequirePermission('fleet.view')
  @ApiOperation({ summary: 'Driver counts by status and availability (your branches)' })
  async summary(@CurrentUser() user: AuthUser, @Query() q: BranchSummaryQuery) {
    return this.drivers.summary(user.tenantId, q.branchId, await this.scope(user, 'fleet.view'));
  }

  @Get()
  @RequirePermission('fleet.view')
  @ApiOperation({ summary: 'List drivers in your branches' })
  async list(@CurrentUser() user: AuthUser, @Query() query: ListDriversQuery) {
    const found = await this.drivers.list(user.tenantId, query, await this.scope(user, 'fleet.view'), user.hidden);
    return { ...found, data: await this.now(user, found.data) };
  }

  @Get('licence-classes')
  @RequirePermission('fleet.view')
  @ApiOperation({ summary: 'Licence classes your drivers hold, for the filter' })
  async licenceClasses(@CurrentUser() user: AuthUser) {
    return this.drivers.licenceClasses(user.tenantId, await this.scope(user, 'fleet.view'));
  }

  @Get('assignable')
  @RequirePermission('fleet.view')
  @ApiOperation({ summary: 'Drivers who can take a trip: active, available, licence valid on the date' })
  async assignable(@CurrentUser() user: AuthUser, @Query() query: AssignableQuery) {
    return this.assigned(user, await this.drivers.assignable(user.tenantId, query, await this.scope(user, 'fleet.view'), user.hidden));
  }

  @Post()
  @RequirePermission('fleet.manage')
  @ApiOperation({ summary: 'Add a driver (code is given automatically)' })
  @ApiConflictResponse({ description: 'LICENCE_NUMBER_TAKEN' })
  @ApiUnprocessableEntityResponse({ description: 'BRANCH_INACTIVE' })
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateDriverDto) {
    return this.drivers.create(user, dto, await this.scope(user, 'fleet.manage'));
  }

  @Get(':id')
  @RequirePermission('fleet.view')
  @ApiOperation({ summary: 'One driver' })
  @ApiNotFoundResponse({ description: 'DRIVER_NOT_FOUND' })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return (await this.now(user, [await this.drivers.get(user.tenantId, id, await this.scope(user, 'fleet.view'))]))[0];
  }

  @Patch(':id')
  @RequirePermission('fleet.manage')
  @ApiOperation({ summary: 'Edit a driver. Send only the fields to change.' })
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDriverDto) {
    return this.drivers.update(user, id, dto, await this.scope(user, 'fleet.manage'));
  }

  @Post(':id/availability')
  @RequirePermission('fleet.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set available or off duty ("on trip" is set by shipments)' })
  @ApiUnprocessableEntityResponse({ description: 'DRIVER_ON_TRIP' })
  async availability(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetAvailabilityDto) {
    return this.drivers.setAvailability(user, id, dto.availability, await this.scope(user, 'fleet.manage'));
  }

  @Post(':id/suspend')
  @RequirePermission('fleet.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Suspend a driver, with a reason' })
  async suspend(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SuspendDriverDto) {
    return this.drivers.suspend(user, id, dto.reason, await this.scope(user, 'fleet.manage'));
  }

  @Post(':id/reinstate')
  @RequirePermission('fleet.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Make a suspended or inactive driver active again' })
  async reinstate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.drivers.reinstate(user, id, await this.scope(user, 'fleet.manage'));
  }

  @Post(':id/deactivate')
  @RequirePermission('fleet.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deactivate a driver (not while on a trip)' })
  async deactivate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.drivers.deactivate(user, id, await this.scope(user, 'fleet.manage'));
  }
}
