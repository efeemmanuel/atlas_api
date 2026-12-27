/**
 * Dashboard and report routes (signed in, under /api/v1). 
 *
 *   GET /dashboard?branchId=&from=&to=                          dashboard.view
 *   GET /dashboard/trends?interval=day|week                     dashboard.view
 *   GET /reports/:name?branchId=&from=&to=&format=json|csv|xlsx dashboard.view   on-time, deliveries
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
import { DashboardService } from './dashboard.service';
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

/** The dashboard page in one answer: also the period before, today, and the trend, so a page asks once instead of four times. */
export class DashboardPageQueryDto extends DashboardQueryDto {
  @ApiPropertyOptional({ example: '2026-11-01' }) @IsOptional() @IsDateString()
  beforeFrom?: string;

  @ApiPropertyOptional({ example: '2026-11-30' }) @IsOptional() @IsDateString()
  beforeTo?: string;

  @ApiPropertyOptional({ example: '2026-12-27', description: "The business's today" }) @IsOptional() @IsDateString()
  today?: string;

  @ApiPropertyOptional({ enum: ['day', 'week'] }) @IsOptional() @IsIn(['day', 'week'])
  trend?: 'day' | 'week';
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
@Controller()
export class DashboardController {
  constructor(
    private readonly dashboard: DashboardService,
    private readonly reports: ReportsService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  @Get('dashboard')
  @RequirePermission('dashboard.view')
  @ApiOperation({ summary: 'Every card for your branches' })
  async get(@CurrentUser() user: AuthUser, @Query() { beforeFrom, beforeTo, today, trend, ...q }: DashboardPageQueryDto) {
    const scope = await this.access.requireScope(user, 'dashboard.view');
    const has = await this.access.getAccess(user.tenantId, user.userId);
    const one = (range: DashboardQueryDto) => this.dashboard.get(user.tenantId, user.userId, scope, range, (key) => has.has(key), has.has('private.prices') ? (has.get('cash.view') ?? null) : null);
    const [main, before, now, trends] = await Promise.all([
      one(q),
      beforeFrom && beforeTo ? one({ branchId: q.branchId, from: beforeFrom, to: beforeTo }) : undefined,
      today ? one({ branchId: q.branchId, from: today, to: today }) : undefined,
      trend ? this.dashboard.trends(user.tenantId, scope, { ...q, interval: trend }) : undefined,
    ]);
    // Asked for nothing more: the same answer as before.
    return before || now || trends ? { ...main, page: { before: before ?? null, today: now ?? null, trend: trends ?? null } } : main;
  }

  @Get('dashboard/trends')
  @RequirePermission('dashboard.view')
  @ApiOperation({ summary: 'Deliveries, on time and late, per day or week, for charts' })
  async trends(@CurrentUser() user: AuthUser, @Query() q: TrendsQueryDto) {
    return this.dashboard.trends(user.tenantId, await this.access.requireScope(user, 'dashboard.view'), q);
  }

  @Get('reports/:name')
  @RequirePermission('dashboard.view')
  @ApiOperation({ summary: 'A report table as JSON, or a CSV / Excel download' })
  async report(
    @CurrentUser() user: AuthUser,
    @Param('name', new ParseEnumPipe(ReportName)) name: ReportName,
    @Query() q: ReportQueryDto,
  ) {
    const format = q.format ?? ReportFormat.JSON;
    if (format !== ReportFormat.JSON) await this.access.requireScope(user, 'lists.export');
    const table = await this.reports.build(user.tenantId, await this.access.requireScope(user, 'dashboard.view'), name, q);
    if (format === ReportFormat.JSON) return table;
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'export.downloaded', entityType: 'export', details: { name: `${name} report`, rows: table.rows.length, format } });
    return download(await this.reports.file(table, format));
  }
}
