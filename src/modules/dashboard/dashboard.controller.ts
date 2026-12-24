/**
 * Dashboard and report routes (signed in, under /api/v1). Needs the "Reports" module on.
 *
 *   GET /dashboard?branchId=&from=&to=                          reports.view
 *   GET /reports/:name?branchId=&from=&to=&format=json|csv|xlsx reports.view   on-time, deliveries, stock
 */
import { Controller, Get, Param, ParseEnumPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsIn, IsOptional, IsUUID } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { download } from '../../common/bulk/bulk-routes';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { analyticsParts, DashboardService } from './dashboard.service';
import { ReportName, ReportsService } from './reports.service';

export enum ReportFormat {
  JSON = 'json',
  CSV = 'csv',
  XLSX = 'xlsx',
}

export class DashboardQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Default: 29 days before "to"' }) @IsOptional() @IsDateString()
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Default: today' }) @IsOptional() @IsDateString()
  to?: string;
}

export class ReportQueryDto extends DashboardQueryDto {
  @ApiPropertyOptional({ enum: ReportFormat, default: ReportFormat.JSON }) @IsOptional() @IsEnum(ReportFormat)
  format?: ReportFormat;
}


export class TrendsQueryDto extends DashboardQueryDto {
  @ApiPropertyOptional({ enum: ['day', 'week'], default: 'day' }) @IsOptional() @IsIn(['day', 'week'])
  interval?: 'day' | 'week';
}

@ApiTags('Dashboard and reports')
@ApiBearerAuth()
@RequireModule('reports')
@Controller()
export class DashboardController {
  constructor(
    private readonly dashboard: DashboardService,
    private readonly reports: ReportsService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  @Get('dashboard')
  @ApiOperation({ summary: 'Every card for your branches; cards for modules that are off are null' })
  async get(@CurrentUser() user: AuthUser, @Query() q: DashboardQueryDto) {
    // The Analytics screen reads these totals too.
    const scope = this.access.requireScope(user, 'dashboard.view').catch(() => this.access.requireScope(user, 'analytics.view'));
    const has = await this.access.getAccess(user.tenantId, user.userId);
    const home = has.has('dashboard.view');
    return this.dashboard.get(user.tenantId, user.userId, await scope, q, {
      orders: home || has.has('analytics.sales'), onTime: home || has.has('analytics.deliveries'), costs: has.has('costs.view') || has.has('analytics.costs'),
    }, (key) => has.has(key));
  }

  @Get('analytics/trends')
  @RequirePermission('analytics.view')
  @ApiOperation({ summary: 'Orders, deliveries, on-time and costs per day or week, for charts' })
  async trends(@CurrentUser() user: AuthUser, @Query() q: TrendsQueryDto) {
    return this.dashboard.trends(user.tenantId, await this.access.requireScope(user, 'analytics.view'), q, analyticsParts(await this.access.getAccess(user.tenantId, user.userId)));
  }

  @Get('reports/:name')
  @RequirePermission('reports.view')
  @ApiOperation({ summary: 'A report table as JSON, or a CSV / Excel download' })
  async report(
    @CurrentUser() user: AuthUser,
    @Param('name', new ParseEnumPipe(ReportName)) name: ReportName,
    @Query() q: ReportQueryDto,
  ) {
    const format = q.format ?? ReportFormat.JSON;
    if (format !== ReportFormat.JSON) await this.access.requireScope(user, 'reports.export');
    const table = await this.reports.build(user.tenantId, await this.access.requireScope(user, 'reports.view'), name, q);
    if (format === ReportFormat.JSON) return table;
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'export.downloaded', entityType: 'export', details: { name: `${name} report`, rows: table.rows.length, format } });
    return download(await this.reports.file(table, format));
  }
}
