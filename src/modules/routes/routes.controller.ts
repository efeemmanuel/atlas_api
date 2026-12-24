/**
 * Routes (signed in, under /api/v1): one vehicle, many stops. Part of the "Shipments" module.
 *
 *   GET  /routes, /routes/:id                                    shipments.view
 *   GET  /routes/waiting      POST /routes/preview, /suggest, /routes   shipments.assign
 *   PUT  /routes/:id          POST /routes/:id/cancel            shipments.assign
 *   POST /routes/:id/dispatch                                    shipments.dispatch
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { ListRoutesQuery, PreviewRouteDto, SaveRouteDto, SuggestRoutesDto, WaitingQuery } from './routes.dto';
import { RoutesService, Sees } from './routes.service';

@ApiTags('Routes')
@ApiBearerAuth()
@RequireModule('shipments')
@Controller('routes')
export class RoutesController {
  constructor(private readonly routes: RoutesService, private readonly access: AccessService) {}
  private scope = (user: AuthUser, key = 'shipments.assign') => this.access.requireScope(user, key);
  private sees = async (user: AuthUser): Promise<Sees> => {
    const access = await this.access.getAccess(user.tenantId, user.userId);
    return { drivers: access.has('drivers.view'), vehicles: access.has('vehicles.view'), costs: access.has('costs.view') };
  };

  @Get() @RequirePermission('shipments.view') @ApiOperation({ summary: 'Routes, newest day first, with how far along each is' })
  async list(@CurrentUser() user: AuthUser, @Query() q: ListRoutesQuery) {
    return this.routes.list(user.tenantId, q, await this.scope(user, 'shipments.view'), await this.sees(user));
  }

  @Get('waiting') @RequirePermission('shipments.assign') @ApiOperation({ summary: 'Shipments that could go on a route' })
  async waiting(@CurrentUser() user: AuthUser, @Query() q: WaitingQuery) {
    return this.routes.waiting(user.tenantId, q, await this.scope(user));
  }

  @Post('preview') @RequirePermission('shipments.assign') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The best order, times, load and warnings. Saves nothing' })
  async preview(@CurrentUser() user: AuthUser, @Body() dto: PreviewRouteDto) {
    return this.routes.preview(user.tenantId, dto, await this.scope(user), await this.sees(user));
  }

  @Post('suggest') @RequirePermission('shipments.assign') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Which waiting deliveries to put together for a day, with which vehicle and driver, and why. Saves nothing' })
  async suggest(@CurrentUser() user: AuthUser, @Body() dto: SuggestRoutesDto) {
    return this.routes.suggest(user.tenantId, dto, await this.scope(user), await this.sees(user));
  }

  @Post() @RequirePermission('shipments.assign') @ApiOperation({ summary: 'Plan it: all the shipments go to this driver and vehicle' })
  async create(@CurrentUser() user: AuthUser, @Body() dto: SaveRouteDto) {
    return this.routes.create(user, dto, await this.scope(user));
  }

  @Get(':id') @RequirePermission('shipments.view') @ApiOperation({ summary: 'One route: stops, times, load, and what really happened' })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.routes.get(user.tenantId, id, await this.scope(user, 'shipments.view'), await this.sees(user));
  }

  @Put(':id') @RequirePermission('shipments.assign') @ApiOperation({ summary: 'Change it, until it leaves' })
  async change(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveRouteDto) {
    return this.routes.change(user, id, dto, await this.scope(user));
  }

  @Post(':id/dispatch') @RequirePermission('shipments.dispatch') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The vehicle leaves with everything on it, or nothing leaves' })
  async dispatch(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.routes.dispatch(user, id, await this.scope(user, 'shipments.dispatch'));
  }

  @Post(':id/cancel') @RequirePermission('shipments.assign') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Cancel it, until it leaves. The shipments wait for another route' })
  async cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.routes.cancel(user, id, await this.scope(user));
  }
}
