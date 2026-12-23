/**
 * Delivery cost routes (signed in, under /api/v1). Every route needs the "Delivery costs" module on.
 *
 *   GET  /shipments/:id/costs                          costs.view    entries, total, cost per unit
 *   POST /shipments/:id/costs                          costs.record
 *   POST /shipments/:id/costs/:costId/reverse          costs.reverse { reason }
 *   GET  /cost-types                                   costs.view
 *   POST /cost-types                                   costs.record
 *   GET  /delivery-costs/report?groupBy=&from=&to=     costs.view    (your branches only)
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { CostReportQuery, CreateCostDto, CreateCostTypeDto, ReverseCostDto } from './dto/cost.dto';
import { CostsService } from './costs.service';

@ApiTags('Delivery costs')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@RequireModule('costs')
@Controller()
export class CostsController {
  constructor(
    private readonly costs: CostsService,
    private readonly access: AccessService,
  ) {}

  @Get('cost-types')
  @RequirePermission('costs.view')
  @ApiOperation({ summary: 'Cost types (defaults created the first time)' })
  types(@CurrentUser() user: AuthUser) {
    return this.costs.listTypes(user.tenantId);
  }

  @Post('cost-types')
  @RequirePermission('costs.record')
  @ApiOperation({ summary: 'Add a cost type' })
  addType(@CurrentUser() user: AuthUser, @Body() dto: CreateCostTypeDto) {
    return this.costs.createType(user, dto.name);
  }

  @Get('delivery-costs/report')
  @RequirePermission('costs.view')
  @ApiOperation({ summary: 'Totals and cost per unit delivered, by branch, vehicle, driver, provider, type or month' })
  async report(@CurrentUser() user: AuthUser, @Query() q: CostReportQuery) {
    return this.costs.report(user.tenantId, q, await this.access.requireScope(user, 'costs.view'));
  }

  @Get('shipments/:id/costs')
  @RequirePermission('costs.view')
  @ApiOperation({ summary: "A shipment's costs, total and cost per unit delivered" })
  async list(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.costs.list(user.tenantId, id, await this.access.requireScope(user, 'costs.view'));
  }

  @Post('shipments/:id/costs')
  @RequirePermission('costs.record')
  @ApiOperation({ summary: 'Add a cost to a shipment' })
  async add(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateCostDto) {
    return this.costs.add(user, id, dto, await this.access.requireScope(user, 'costs.record'));
  }

  @Post('shipments/:id/costs/:costId/reverse')
  @RequirePermission('costs.reverse')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reverse a cost (adds an opposite entry; both stay visible)' })
  async reverse(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('costId', ParseUUIDPipe) costId: string, @Body() dto: ReverseCostDto) {
    return this.costs.reverse(user, id, costId, dto.reason, await this.access.requireScope(user, 'costs.reverse'));
  }
}
