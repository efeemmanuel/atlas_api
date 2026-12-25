/**
 * Vehicle routes (signed in, under /api/v1). Every route needs the "Fleet and drivers" module on.
 * Only vehicles in the caller's branches are visible.
 *
 * Vehicles
 *   GET   /vehicles?branchId=&type=&status=&availability=&q=   vehicles.view
 *   GET   /vehicles/assignable?branchId=&date=&q=&limit=                  vehicles.view   active, available, documents valid
 *   GET   /vehicles/due?days=30&km=1000&branchId=               vehicles.view   services and documents due soon
 *   POST  /vehicles                                             vehicles.manage
 *   GET   /vehicles/:id                                         vehicles.view
 *   PATCH /vehicles/:id                                         vehicles.manage (odometer can't go down)
 *   POST  /vehicles/:id/availability                            vehicles.manage { available | unavailable }
 *   POST  /vehicles/:id/maintenance/start | end                 vehicles.manage
 *   POST  /vehicles/:id/retire                                  vehicles.manage (final)
 * Documents and maintenance
 *   GET   /vehicles/:id/documents                               vehicles.view
 *   POST  /vehicles/:id/documents                               vehicles.manage
 *   POST  /vehicles/:id/documents/:documentId/replace           vehicles.manage (renewal)
 *   GET   /vehicles/:id/service-schedules                       vehicles.view
 *   POST  /vehicles/:id/service-schedules                       vehicles.manage
 *   PATCH /vehicles/:id/service-schedules/:scheduleId           vehicles.manage
 *   GET   /vehicles/:id/service-records                         vehicles.view
 *   POST  /vehicles/:id/service-records                         vehicles.manage
 * Document types (business settings)
 *   GET   /vehicle-document-types                               vehicles.view
 *   POST  /vehicle-document-types                               settings.manage
 *   PATCH /vehicle-document-types/:id                           settings.manage
 */
import { IsOptional, IsUUID } from 'class-validator';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiOperation, ApiPropertyOptional, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import {
  AssignableVehiclesQuery,
  CreateDocumentDto,
  AssignDriverDto,
  CreateDocumentTypeDto,
  CreateScheduleDto,
  CreateServiceRecordDto,
  CreateVehicleDto,
  DueQuery,
  ListVehiclesQuery,
  ReplaceDocumentDto,
  SetVehicleAvailabilityDto,
  UpdateDocumentTypeDto,
  UpdateScheduleDto,
  UpdateVehicleDto,
} from './dto/vehicle.dto';
import { MaintenanceService } from './maintenance.service';
import { withAssigned } from './assigned';
import { withGiven } from './given-out';
import { withNow } from './on-the-road';
import { VehiclesService } from './vehicles.service';

const VIEW = 'vehicles.view';
const MANAGE = 'vehicles.manage';


class BranchSummaryQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;
}

@ApiTags('Vehicles')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@RequireModule('fleet')
@Controller()
export class VehiclesController {
  constructor(
    private readonly vehicles: VehiclesService,
    private readonly maintenance: MaintenanceService,
    private readonly access: AccessService,
    private readonly db: DataSource,
  ) {}

  /** With the driver it is assigned to and whoever it is given out to, as far as this person may see. */
  private async assigned<T extends { id: string }>(user: AuthUser, rows: T[]) {
    const may = await this.access.getAccess(user.tenantId, user.userId);
    return withGiven(this.db, user.tenantId, await withAssigned(this.db, user.tenantId, 'vehicle', rows, may), may);
  }

  /** And with who is out right now. */
  private async now<T extends { id: string }>(user: AuthUser, rows: T[]) {
    return withNow(this.db, user.tenantId, 'vehicle', await this.assigned(user, rows), await this.access.getAccess(user.tenantId, user.userId));
  }

  private scope(user: AuthUser, permission: string) {
    return this.access.requireScope(user, permission);
  }

  /** The vehicle, if it's in the caller's branches for this permission. */
  private async vehicle(user: AuthUser, id: string, permission: string) {
    return this.vehicles.get(user.tenantId, id, await this.scope(user, permission));
  }

  // ---------------------------------------------------------------- vehicles

  @Get('vehicles/summary')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Vehicle counts by status, availability and type (your branches)' })
  async summary(@CurrentUser() user: AuthUser, @Query() q: BranchSummaryQuery) {
    return this.vehicles.summary(user.tenantId, q.branchId, await this.scope(user, VIEW));
  }

  @Get('vehicles')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'List vehicles in your branches' })
  async list(@CurrentUser() user: AuthUser, @Query() query: ListVehiclesQuery) {
    const found = await this.vehicles.list(user.tenantId, query, await this.scope(user, VIEW));
    return { ...found, data: await this.now(user, found.data) };
  }

  @Get('vehicles/assignable')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Vehicles that can take a trip: active, available, required documents valid on the date' })
  async assignable(@CurrentUser() user: AuthUser, @Query() query: AssignableVehiclesQuery) {
    return this.assigned(user, await this.vehicles.assignable(user.tenantId, query, await this.scope(user, VIEW)));
  }

  @Get('vehicles/due')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Services and documents due soon (overdue included)' })
  async due(@CurrentUser() user: AuthUser, @Query() query: DueQuery) {
    return this.vehicles.due(user.tenantId, query, await this.scope(user, VIEW));
  }

  @Post('vehicles')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Add a vehicle (code is given automatically)' })
  @ApiConflictResponse({ description: 'REGISTRATION_TAKEN' })
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateVehicleDto) {
    return this.vehicles.create(user, dto, await this.scope(user, MANAGE));
  }

  @Get('vehicles/:id')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'One vehicle' })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return (await this.now(user, [await this.vehicle(user, id, VIEW)]))[0];
  }

  @Patch('vehicles/:id')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Edit a vehicle. Send only the fields to change.' })
  @ApiBadRequestResponse({ description: 'ODOMETER_DECREASED' })
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateVehicleDto) {
    return this.vehicles.update(user, id, dto, await this.scope(user, MANAGE));
  }

  @Post('vehicles/:id/driver')
  @RequirePermission(MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assign the vehicle to a driver, or take it back (driverId null)' })
  @ApiConflictResponse({ description: 'DRIVER_HAS_VEHICLE: send move to take them off the other one' })
  async assignDriver(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignDriverDto) {
    // Whoever gives it to somebody must be allowed to see drivers.
    const drivers = dto.driverId ? await this.scope(user, 'drivers.view') : 'all';
    return (await this.now(user, [await this.vehicles.assignDriver(user, id, dto, await this.scope(user, MANAGE), drivers)]))[0];
  }

  @Post('vehicles/:id/availability')
  @RequirePermission(MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set available or unavailable ("on trip" is set by shipments)' })
  async availability(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetVehicleAvailabilityDto) {
    return this.vehicles.setAvailability(user, id, dto.availability, await this.scope(user, MANAGE));
  }

  @Post('vehicles/:id/maintenance/start')
  @RequirePermission('vehicles.maintenance')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Put the vehicle in maintenance' })
  @ApiUnprocessableEntityResponse({ description: 'VEHICLE_IN_MAINTENANCE, VEHICLE_ON_TRIP or VEHICLE_RETIRED' })
  async startMaintenance(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.vehicles.startMaintenance(user, id, await this.scope(user, 'vehicles.maintenance'));
  }

  @Post('vehicles/:id/maintenance/end')
  @RequirePermission('vehicles.maintenance')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Take the vehicle out of maintenance' })
  async endMaintenance(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.vehicles.endMaintenance(user, id, await this.scope(user, 'vehicles.maintenance'));
  }

  @Post('vehicles/:id/retire')
  @RequirePermission('vehicles.retire')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retire the vehicle (final)' })
  async retire(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.vehicles.retire(user, id, await this.scope(user, 'vehicles.retire'));
  }

  // --------------------------------------------------------------- documents

  @Get('vehicles/:id/documents')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: "The vehicle's documents (current first, with expired worked out)" })
  async documents(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.maintenance.listDocuments(await this.vehicle(user, id, VIEW));
  }

  @Post('vehicles/:id/documents')
  @RequirePermission('vehicles.documents')
  @ApiOperation({ summary: 'Add a document (an older one of the same type is marked replaced)' })
  async addDocument(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateDocumentDto) {
    return this.maintenance.addDocument(user, await this.vehicle(user, id, 'vehicles.documents'), dto);
  }

  @Post('vehicles/:id/documents/:documentId/replace')
  @RequirePermission('vehicles.documents')
  @ApiOperation({ summary: 'Record the renewal of a document' })
  @ApiConflictResponse({ description: 'DOCUMENT_ALREADY_REPLACED' })
  async replaceDocument(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Body() dto: ReplaceDocumentDto,
  ) {
    return this.maintenance.replaceDocument(user, await this.vehicle(user, id, 'vehicles.documents'), documentId, dto);
  }

  // ------------------------------------------------------------- maintenance

  @Get('vehicles/:id/service-schedules')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Service schedules with next due date and km' })
  async schedules(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.maintenance.listSchedules(await this.vehicle(user, id, VIEW));
  }

  @Post('vehicles/:id/service-schedules')
  @RequirePermission('vehicles.maintenance')
  @ApiOperation({ summary: 'Add a service schedule, e.g. Oil change every 90 days or 5,000 km' })
  @ApiBadRequestResponse({ description: 'SERVICE_INTERVAL_REQUIRED' })
  async createSchedule(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateScheduleDto) {
    return this.maintenance.createSchedule(user, await this.vehicle(user, id, 'vehicles.maintenance'), dto);
  }

  @Patch('vehicles/:id/service-schedules/:scheduleId')
  @RequirePermission('vehicles.maintenance')
  @ApiOperation({ summary: 'Edit a service schedule' })
  async updateSchedule(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('scheduleId', ParseUUIDPipe) scheduleId: string,
    @Body() dto: UpdateScheduleDto,
  ) {
    return this.maintenance.updateSchedule(user, await this.vehicle(user, id, 'vehicles.maintenance'), scheduleId, dto);
  }

  @Get('vehicles/:id/service-records')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Services done, newest first' })
  async records(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.maintenance.listRecords(await this.vehicle(user, id, VIEW));
  }

  @Post('vehicles/:id/service-records')
  @RequirePermission('vehicles.maintenance')
  @ApiOperation({ summary: 'Record a service (moves its schedule on and the odometer up)' })
  async recordService(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateServiceRecordDto) {
    return this.maintenance.recordService(user, await this.vehicle(user, id, 'vehicles.maintenance'), dto);
  }

  // ---------------------------------------------------------- document types

  @Get('vehicle-document-types')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Document types for this business (Insurance, Roadworthiness, Vehicle licence to start)' })
  types(@CurrentUser() user: AuthUser) {
    return this.maintenance.listTypes(user.tenantId);
  }

  @Post('vehicle-document-types')
  @RequirePermission('settings.lists')
  @ApiOperation({ summary: 'Add a document type' })
  @ApiConflictResponse({ description: 'DOCUMENT_TYPE_NAME_TAKEN' })
  createType(@CurrentUser() user: AuthUser, @Body() dto: CreateDocumentTypeDto) {
    return this.maintenance.createType(user, dto);
  }

  @Patch('vehicle-document-types/:id')
  @RequirePermission('settings.lists')
  @ApiOperation({ summary: 'Rename a document type, or make it required or optional' })
  updateType(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDocumentTypeDto) {
    return this.maintenance.updateType(user, id, dto);
  }
}
