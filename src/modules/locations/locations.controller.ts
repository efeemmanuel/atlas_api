/**
 * Location routes (signed in, under /api/v1). Every route needs the Locations module switched on.
 *   GET   /locations?branchId=&type=&status=&q=   locations.view    only branches in your scope
 *   GET   /locations/map (same filters)           locations.view    pins for a map
 *   POST  /locations                              locations.manage  in a branch in your scope
 *   GET   /locations/:id                          locations.view
 *   PATCH /locations/:id                          locations.manage
 *   POST  /locations/:id/activate | deactivate    locations.manage
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { CreateLocationDto, ListLocationsQuery, UpdateLocationDto } from './dto/location.dto';
import { LocationsService } from './locations.service';

@ApiTags('Locations')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@RequireModule('locations')
@Controller('locations')
export class LocationsController {
  constructor(
    private readonly locations: LocationsService,
    private readonly access: AccessService,
  ) {}

  /** Which branches this permission covers for the caller ("all" or a list of IDs). */
  private scope(user: AuthUser, permission: string) {
    return this.access.requireScope(user, permission);
  }

  @Get()
  @RequirePermission('locations.view')
  @ApiOperation({ summary: 'List locations in your branches' })
  async list(@CurrentUser() user: AuthUser, @Query() query: ListLocationsQuery) {
    return this.locations.list(user.tenantId, query, await this.scope(user, 'locations.view'));
  }

  @Get('map')
  @RequirePermission('locations.view')
  @ApiOperation({ summary: 'The same list for a map: those with a pin, and how many have none' })
  async map(@CurrentUser() user: AuthUser, @Query() query: ListLocationsQuery) {
    return this.locations.map(user.tenantId, query, await this.scope(user, 'locations.view'));
  }

  @Post()
  @RequirePermission('locations.manage')
  @ApiOperation({ summary: 'Create a location' })
  @ApiConflictResponse({ description: 'LOCATION_CODE_TAKEN' })
  @ApiBadRequestResponse({ description: 'OPERATOR_REQUIRED, OPERATOR_NOT_ALLOWED or validation errors' })
  @ApiNotFoundResponse({ description: 'BRANCH_NOT_FOUND or PARTNER_NOT_FOUND' })
  @ApiUnprocessableEntityResponse({ description: 'BRANCH_INACTIVE' })
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateLocationDto) {
    return this.locations.create(user, dto, await this.scope(user, 'locations.manage'));
  }

  @Get(':id')
  @RequirePermission('locations.view')
  @ApiOperation({ summary: 'One location' })
  @ApiNotFoundResponse({ description: 'LOCATION_NOT_FOUND (also for locations outside your branches)' })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.locations.get(user.tenantId, id, await this.scope(user, 'locations.view'));
  }

  @Patch(':id')
  @RequirePermission('locations.manage')
  @ApiOperation({ summary: 'Edit a location. Send only the fields to change.' })
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLocationDto) {
    return this.locations.update(user, id, dto, await this.scope(user, 'locations.manage'));
  }

  @Post(':id/activate')
  @RequirePermission('locations.deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Activate a location' })
  async activate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.locations.activate(user, id, await this.scope(user, 'locations.deactivate'));
  }

  @Post(':id/deactivate')
  @RequirePermission('locations.deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Deactivate a location: it can't receive or send stock" })
  async deactivate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.locations.deactivate(user, id, await this.scope(user, 'locations.deactivate'));
  }
}
