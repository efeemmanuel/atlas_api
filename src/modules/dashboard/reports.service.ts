/**
 * ReportsService: report tables, as JSON or as a CSV / Excel download (same rows either way).
 *
 *   on-time      delivered shipments with a promised window: rate per branch, driver, provider
 *   deliveries   delivered / failed per branch per day
 *
 * Same scope rules as the dashboard.
 */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { writeCsv, writeXlsx } from '../../common/bulk/spreadsheet';
import { BranchScope } from '../access/access.service';
import { DashboardQuery, DashboardService, ZONE } from './dashboard.service';

export enum ReportName {
  ON_TIME = 'on-time',
  DELIVERIES = 'deliveries',
}

export interface ReportTable {
  name: ReportName;
  period: { from: string; to: string };
  columns: string[];
  rows: Record<string, string | number | null>[];
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly dashboard: DashboardService,
  ) {}

  async build(tenantId: string, scope: BranchScope, name: ReportName, q: DashboardQuery): Promise<ReportTable> {
    const branches = this.dashboard.branchesFor(scope, q.branchId);
    const period = this.dashboard.period(q);
    const args = { tenantId, branches, ...period };

    if (name === ReportName.ON_TIME) {
      const r = await this.dashboard.onTime(args);
      const rows = [
        ...r.perBranch.map((g) => ({ group: 'branch', name: g.name, delivered: g.delivered, on_time: g.onTime, late: g.late, rate_percent: g.rate })),
        ...r.perDriver.map((g) => ({ group: 'driver', name: g.name, delivered: g.delivered, on_time: g.onTime, late: g.late, rate_percent: g.rate })),
        ...r.perProvider.map((g) => ({ group: 'provider', name: g.name, delivered: g.delivered, on_time: g.onTime, late: g.late, rate_percent: g.rate })),
      ];
      return { name, period, columns: ['group', 'name', 'delivered', 'on_time', 'late', 'rate_percent'], rows };
    }

    const rows = await this.dataSource.query(
        `SELECT to_char((coalesce(s.delivered_at, s.updated_at) AT TIME ZONE ${ZONE})::date, 'YYYY-MM-DD') AS day, b.name AS branch,
                count(*) FILTER (WHERE s.status = 'delivered')::int AS delivered,
                count(*) FILTER (WHERE s.status = 'delivery_failed')::int AS failed,
                count(*) FILTER (WHERE s.status = 'delivered' AND s.on_time = false)::int AS late
           FROM shipments s JOIN branches b ON b.id = s.branch_id
          WHERE s.tenant_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND s.status IN ('delivered','delivery_failed')
            AND (coalesce(s.delivered_at, s.updated_at) AT TIME ZONE ${ZONE})::date BETWEEN $3 AND $4
          GROUP BY 1, b.name ORDER BY 1, b.name`,
        [tenantId, branches, period.from, period.to],
      );
    return { name, period, columns: ['day', 'branch', 'delivered', 'failed', 'late'], rows };
  }

  async file(table: ReportTable, format: 'csv' | 'xlsx') {
    const rows = table.rows.map((r) => Object.fromEntries(table.columns.map((c) => [c, r[c] == null ? '' : String(r[c])])));
    const name = `${table.name}-report-${table.period.from}_to_${table.period.to}.${format}`;
    return format === 'csv'
      ? { buffer: writeCsv(table.columns, rows), type: 'text/csv; charset=utf-8', name }
      : { buffer: await writeXlsx(table.columns, rows, table.name), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name };
  }
}
