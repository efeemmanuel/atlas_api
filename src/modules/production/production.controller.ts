/**
 * Production routes (signed in, under /api/v1). Every route needs the "Production" module on.
 *
 *   GET  /production-receipts?locationId=&productId=&status=&from=&to=   production.view
 *   POST /production-receipts                                           production.record (adds stock at once)
 *   GET  /production-receipts/:id                                       production.view
 *   POST /production-receipts/:id/void                                  production.record { reason }
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOperation, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { JobsService } from '../../common/jobs/jobs.service';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { SettingsService } from '../settings/settings.service';
import { CreateProductionDto, ListProductionQuery, VoidProductionDto } from './dto/production.dto';
import { ProductionService } from './production.service';

const VIEW = 'production.view';
const RECORD = 'production.record';

@ApiTags('Production')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@RequireModule('production')
@Controller('production-receipts')
export class ProductionController {
  constructor(
    private readonly production: ProductionService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly jobs: JobsService,
  ) {}

  private scope(user: AuthUser, permission: string) {
    return this.access.requireScope(user, permission);
  }

  @Get()
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Production records, newest first' })
  async list(@CurrentUser() user: AuthUser, @Query() q: ListProductionQuery) {
    return this.production.list(user.tenantId, q, await this.scope(user, VIEW));
  }

  @Post()
  @RequirePermission(RECORD)
  @ApiOperation({ summary: 'Record finished goods (adds stock at once)' })
  @ApiUnprocessableEntityResponse({ description: 'BATCH_DETAILS_MISMATCH, BATCH_RECALLED, LOCATION_INACTIVE' })
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateProductionDto) {
    await this.settings.assertNoCheckRequired(user.tenantId, 'checkProduction');
    return this.production.create(user, dto, await this.scope(user, RECORD));
  }

  @Get(':id')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'One production record' })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.production.view(user.tenantId, id, await this.scope(user, VIEW));
  }

  @Post(':id/void')
  @RequirePermission('production.void')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Void: writes a reversal (refused if the stock has already left)' })
  @ApiUnprocessableEntityResponse({ description: 'VOID_WOULD_GO_NEGATIVE' })
  async void(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidProductionDto) {
    const scope = await this.scope(user, 'production.void');
    await this.settings.assertSomebodyElseVoids(user, [(await this.production.get(user.tenantId, id, scope)).createdBy]);
    const voided = await this.production.void(user, id, dto.reason, scope);
    await this.jobs.add('protection.voided', { tenantId: user.tenantId, by: user.userId, number: voided.number, reason: dto.reason ?? '', href: `/production/${id}` }, { tenantId: user.tenantId });
    return this.production.view(user.tenantId, id, scope);
  }
}
