import { AccessMap, withFeatures } from '../analytics/rights';
import { findPermission } from '../access/permissions.catalog';
/**
 * ExportsService: any list, saved as an Excel or CSV file.
 *
 * Rows come from the same service as the screen, with the same filters and branches, so a file never holds more than
 * the screen shows; private details are hidden the same way. Every download is written to the audit log.
 */
import { BadRequestException, Injectable, ValidationPipe } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { FileFormatParam } from '../../common/bulk/bulk-routes';
import { writeCsv, writeXlsx } from '../../common/bulk/spreadsheet';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService, BranchScope } from '../access/access.service';
import { hidePrivate } from '../access/private-details';
import { CostsService } from '../costs/costs.service';
import { AnalyticsService } from '../analytics/analytics.service';
import { DriversService } from '../drivers/drivers.service';
import { EmployeesService } from '../employees/employees.service';
import { ReceiptsService } from '../inventory/receipts.service';
import { StockQueriesService } from '../inventory/stock-queries.service';
import { RunsService } from '../processes/runs.service';
import { WatchService } from '../processes/watch.service';
import { RoutesService } from '../routes/routes.service';
import { CashService } from '../cash/cash.service';
import { HiresService } from '../hires/hires.service';
import { InvoicesService } from '../invoices/invoices.service';
import { LocationsService } from '../locations/locations.service';
import { OrdersService } from '../orders/orders.service';
import { PartnersService } from '../partners/partners.service';
import { ProductsService } from '../products/products.service';
import { SettingsService } from '../settings/settings.service';
import { SettingsErrors } from '../settings/settings.errors';
import { findModule } from '../settings/catalog';
import { ShipmentsService } from '../shipments/shipments.service';
import { TransfersService } from '../transfers/transfers.service';
import { VehiclesService } from '../vehicles/vehicles.service';
import { Column, ExportName, KINDS, NameOf, NameTable } from './export-kinds';

const MAX_ROWS = 50_000;
/** A name is only written for someone who may open that record. */
const NAMES: Record<NameTable, { column: string; permission: string }> = {
  partners: { column: 'name', permission: 'partners.view' },
  branches: { column: 'name', permission: 'branches.view' },
  locations: { column: 'name', permission: 'locations.view' },
  drivers: { column: 'full_name', permission: 'drivers.view' },
  vehicles: { column: 'registration_number', permission: 'vehicles.view' },
  product_categories: { column: 'name', permission: 'products.view' },
  orders: { column: 'number', permission: 'orders.view' },
};

@Injectable()
export class ExportsService {
  private readonly pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly products: ProductsService,
    private readonly partners: PartnersService,
    private readonly locations: LocationsService,
    private readonly orders: OrdersService,
    private readonly shipments: ShipmentsService,
    private readonly transfers: TransfersService,
    private readonly stock: StockQueriesService,
    private readonly receipts: ReceiptsService,
    private readonly drivers: DriversService,
    private readonly vehicles: VehiclesService,
    private readonly employees: EmployeesService,
    private readonly costs: CostsService,
    private readonly analytics: AnalyticsService,
    private readonly watch: WatchService,
    private readonly invoices: InvoicesService,
    private readonly hires: HiresService,
    private readonly cash: CashService,
    private readonly routes: RoutesService,
    private readonly plans: RunsService,
  ) {}

  async file(user: AuthUser, name: ExportName, format: FileFormatParam, filters: Record<string, unknown>) {
    const kind = KINDS[name];
    if (kind.module && !(await this.settings.isModuleEnabled(user.tenantId, kind.module))) throw SettingsErrors.moduleDisabled(findModule(kind.module)?.name ?? kind.module);
    const viewScope = await this.access.requireScope(user, `${kind.area}.view`);
    const scope = both(viewScope, await this.access.requireScope(user, `${kind.area}.export`));
    const access = await this.access.getAccess(user.tenantId, user.userId);
    // Figures of a switched-off feature are not in any file either.
    const seen = withFeatures(access, new Set(await this.settings.enabledModules(user.tenantId)), (k) => findPermission(k)?.module);

    const q = await this.pipe.transform({ ...filters, ...kind.fixed }, { type: 'query', metatype: kind.query });
    const { data, total } = await this.rows(name, user, Object.assign(q, { page: 1, limit: MAX_ROWS }), scope, access, seen);
    if (total > MAX_ROWS) throw new BadRequestException({ code: 'EXPORT_TOO_BIG', message: `That is ${total.toLocaleString('en-NG')} lines. One file holds ${MAX_ROWS.toLocaleString('en-NG')}: use the filters to take fewer.` });

    const sees = await this.access.sees(user);
    const shown = hidePrivate(data, ROUTES[name] ?? name, sees, user.userId) as Record<string, unknown>[];
    // A column somebody may not see is left out, rather than being an empty one they wonder about.
    const columns = kind.columns.filter((c) => !c.hideable || !data.length || shown.some((r) => r[c.hideable!] != null));
    const names = await this.names(user.tenantId, kind.names ?? {}, data, access);
    const rows = shown.map((r) => Object.fromEntries(columns.map((c) => [c.heading, cell(c, r, names)])));

    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'export.downloaded', entityType: 'export', details: { name: kind.title, rows: rows.length, format, ...(Object.keys(filters).length && { filters }) } });
    const headings = columns.map((c) => c.heading);
    const fileName = `${name}-${new Date().toISOString().slice(0, 10)}.${format}`;
    return format === FileFormatParam.CSV
      ? { buffer: writeCsv(headings, rows), type: 'text/csv; charset=utf-8', name: fileName }
      : { buffer: await writeXlsx(headings, rows, kind.title, columns.filter((c) => c.number).map((c) => c.heading)), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: fileName };
  }

  private async rows(name: ExportName, user: AuthUser, q: any, scope: BranchScope, access: Map<string, BranchScope>, seen: AccessMap): Promise<{ data: any[]; total: number }> {
    const t = user.tenantId;
    const hidden = user.hidden ?? [];
    switch (name) {
      case 'products': return this.products.list(t, q);
      case 'customers':
      case 'suppliers': return this.partners.list(t, q, hidden);
      case 'employees': return this.employees.list(t, q, hidden);
      case 'locations': return this.locations.list(t, q, scope);
      case 'orders': return this.orders.list(t, hidden.includes('prices') ? { ...q, minTotal: undefined, maxTotal: undefined, sort: q.sort?.startsWith('total') ? 'newest' : q.sort } : q, scope);
      case 'shipments': return this.shipments.list(t, q, scope);
      case 'transfers': return this.transfers.list(t, q, scope);
      case 'stock': return this.stock.stock(t, q, scope);
      case 'goods-receipts': return this.receipts.list(t, q, scope);
      case 'drivers': return this.drivers.list(t, q, scope, hidden);
      case 'vehicles': return this.vehicles.list(t, q, scope);
      case 'delivery-costs': return all((await this.costs.report(t, q, scope)).data);
      case 'plans': return this.plans.list(user, q, scope);
      case 'process-counts': return this.plans.counts(user, q, scope);
      case 'routes': return this.routes.list(t, q, scope, { drivers: access.has('drivers.view'), vehicles: access.has('vehicles.view'), costs: false });
      case 'invoices':
        await this.access.requireScope(user, 'private.prices');
        return this.invoices.list(t, q, scope);
      case 'cash':
        await this.access.requireScope(user, 'private.prices');
        return this.cash.collections(t, q, scope);
      case 'hires':
        await this.access.requireScope(user, 'private.prices');
        return this.hires.list(t, q, scope);
      case 'analytics': return all((await this.analytics.figures(seen, await this.analytics.context(t, scope, q))).rows);
      case 'analytics-list': return this.analytics.rank(seen, await this.analytics.context(t, scope, q), q);
      case 'analytics-processes': return all((await this.watch.figures(user, q, scope)).templates);
      case 'analytics-trips': return all(await this.analytics.trips(seen, await this.analytics.context(t, scope, q), q.of));
    }
  }

  private async names(tenantId: string, wanted: Partial<Record<NameTable, string[]>>, rows: any[], access: Map<string, BranchScope>): Promise<NameOf> {
    const found = new Map<string, string>();
    for (const [table, fields] of Object.entries(wanted) as [NameTable, string[]][]) {
      const { column, permission } = NAMES[table];
      const ids = [...new Set(rows.flatMap((r) => fields.map((f) => r[f])).filter(Boolean))];
      if (!ids.length || !access.has(permission)) continue;
      const got: { id: string; name: string }[] = await this.db.query(`SELECT id, ${column} AS name FROM ${table} WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenantId, ids]);
      got.forEach((g) => found.set(g.id, g.name));
    }
    return (_table, id) => (id && found.get(id)) || '';
  }
}

/** Which list route each one stands for, so its phones count as staff's or customers'. */
const ROUTES: Partial<Record<ExportName, string>> = { customers: 'partners', suppliers: 'partners' };

const all = <T>(data: T[]) => ({ data, total: data.length });
const both = (a: BranchScope, b: BranchScope): BranchScope => (a === 'all' ? b : b === 'all' ? a : a.filter((x) => b.includes(x)));
const cell = (c: Column, row: Record<string, unknown>, name: NameOf) => {
  const v = c.value(row, name);
  return v == null ? '' : String(v);
};
