/**
 * Dashboard and reports tests against a real Postgres database (separate atlas_test_dashboard).
 * Records are inserted directly; the point is that every figure matches what is stored, and only
 * for the branches the user may see.
 */
import { BUS_ENTITIES } from '../passengers/bus.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { PlatformRole } from '../platform/entities/platform-role.entity';
import { DataSource } from 'typeorm';
import { parseXlsx } from '../../common/bulk/spreadsheet';
import { EntitySchema } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { Tenant } from '../auth/entities/tenant.entity';
import { Invitation } from '../employees/entities/invitation.entity';
import { AuditLog } from '../../common/audit/audit-log.entity';
import { Alert } from '../alerts/alert.entity';
import { User } from '../auth/entities/user.entity';
import { Branch } from '../branches/entities/branch.entity';
import { DeliveryCost } from '../costs/cost.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { Order } from '../orders/order.entity';
import { TenantModule } from '../settings/entities/tenant-module.entity';
import { Shipment } from '../shipments/shipment.entity';
import { ServiceSchedule, Vehicle, VehicleDocument, VehicleDocumentType } from '../vehicles/entities/vehicle.entity';
import { DashboardService } from './dashboard.service';
import { ReportName, ReportsService } from './reports.service';

const T = '00000000-0000-4000-8000-0000000000aa';
const LAG = '00000000-0000-4000-8000-0000000000b1';
const ABJ = '00000000-0000-4000-8000-0000000000b2';
const ADA = '00000000-0000-4000-8000-000000000101';
const NGOZI = '00000000-0000-4000-8000-000000000102';
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

/** Tables of which only the business matters here. */
const stub = (name: string) => new EntitySchema<any>({ name, tableName: name, columns: { id: { type: 'uuid', primary: true, generated: 'uuid' }, tenant_id: { type: 'uuid' } } });

describe('Dashboard and reports (real database)', () => {
  let db: DataSource, dashboard: DashboardService, reports: ReportsService;
  let musa: Driver;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_dashboard', [...BUS_ENTITIES, TenantModule, Branch, Order, Shipment, Driver, Vehicle, VehicleDocument, VehicleDocumentType, ServiceSchedule, DeliveryCost, Alert, AuditLog, Tenant, User, Invitation, stub('locations'), stub('products'), stub('process_runs'), PlatformAdmin, PlatformRole]);
    dashboard = new DashboardService(db);
    reports = new ReportsService(db, dashboard);

    for (const key of ['orders', 'shipments', 'fleet', 'costs', 'alerts', 'reports']) await db.query(`INSERT INTO tenant_modules (tenant_id, module_key, enabled) VALUES ($1, $2, true)`, [T, key]);
    await db.getRepository(Branch).save([
      { id: LAG, tenantId: T, code: 'LAG', name: 'Lagos', address: {} as any },
      { id: ABJ, tenantId: T, code: 'ABJ', name: 'Abuja', address: {} as any },
    ]);
    await db.getRepository(User).save([
      { id: ADA, tenantId: T, email: 'ada@chifoods.com', passwordHash: 'x', fullName: 'Ada Okafor' },
      { id: NGOZI, tenantId: T, email: 'ngozi@chifoods.com', passwordHash: 'x', fullName: 'Ngozi Eze' },
    ] as any);

    const order = (n: number, branchId: string, status: string, total: number) =>
      ({ tenantId: T, number: `ORD-0000${n}`, branchId, customerPartnerId: ADA, deliveryAddress: {}, orderDate: today, status, currency: 'NGN', subtotal: total, total }) as any;
    await db.getRepository(Order).save([order(1, LAG, 'confirmed', 50000), order(2, LAG, 'fulfilled', 30000), order(3, ABJ, 'confirmed', 20000), order(4, LAG, 'cancelled', 9000)]);

    musa = await db.getRepository(Driver).save({ tenantId: T, branchId: LAG, code: 'DRV-00001', fullName: 'Musa Bello', phone: '+2348030000001', licenceNumber: 'LAG-1', licenceExpiresAt: daysAgo(-10).toISOString().slice(0, 10) } as any);
    const ship = (n: number, branchId: string, status: string, extra: object = {}) =>
      ({ tenantId: T, number: `SHP-0000${n}`, branchId, sourceType: 'order', status, ...extra }) as any;
    const shipments = await db.getRepository(Shipment).save([
      ship(1, LAG, 'delivered', { deliveredAt: daysAgo(1), onTime: true, provision: 'internal', driverId: musa.id }),
      ship(2, LAG, 'delivered', { deliveredAt: daysAgo(2), onTime: false, provision: 'internal', driverId: musa.id }),
      ship(3, LAG, 'delivered', { deliveredAt: daysAgo(3), onTime: true, provision: 'external', providerName: 'GIG Logistics' }),
      ship(4, ABJ, 'delivered', { deliveredAt: daysAgo(1), onTime: true, provision: 'external', providerName: 'GIG Logistics' }),
      ship(5, LAG, 'in_transit'),
      ship(6, ABJ, 'assigned'),
      ship(7, LAG, 'delivery_failed', { deliveredAt: null }),
    ]);
    const cost = (s: Shipment, amount: number) => ({ tenantId: T, shipmentId: s.id, costTypeId: ADA, amount, currency: 'NGN', costDate: today }) as any;
    await db.getRepository(DeliveryCost).save([cost(shipments[0], 10000), cost(shipments[1], 5000), cost(shipments[3], 8000)]);
    await db.getRepository(Alert).save([
      { tenantId: T, rule: 'low_stock', title: 'Low', entityType: 'product', entityId: ADA, branchId: LAG, dedupeKey: 'a', message: 'x' },
      { tenantId: T, rule: 'shipment_late', title: 'Late', entityType: 'shipment', entityId: ADA, branchId: ABJ, dedupeKey: 'b', message: 'x' },
    ] as any);
    await db.getRepository(AuditLog).save([
      { tenantId: T, actorUserId: ADA, action: 'order.confirmed', entityType: 'order' },
      { tenantId: T, actorUserId: NGOZI, action: 'shipment.dispatched', entityType: 'shipment' },
    ]);
  });

  afterAll(async () => db?.destroy());

  it('an administrator sees every branch; modules that are off have no card', async () => {
    const d: any = await dashboard.get(T, ADA, 'all', {});
    expect(d.orders).toMatchObject({ total: 4, byStatus: { confirmed: 2, fulfilled: 1, cancelled: 1 } });
    expect(d.orders.perBranch).toEqual(expect.arrayContaining([expect.objectContaining({ branch: 'Lagos', orders: 2, value: 80000 }), expect.objectContaining({ branch: 'Abuja', orders: 1, value: 20000 })]));
    expect(d.shipments).toMatchObject({ active: 2, onTheRoad: 1, pending: 1, failed: 1, deliveredInPeriod: 4 });
    expect(d.stock).toBeNull(); // inventory off
    expect(d.alerts).toMatchObject({ open: 2 });
    expect(d.activity).toHaveLength(2);
    expect(d.activity.map((a: any) => `${a.actor} ${a.did}`).sort()).toEqual(['Ada Okafor confirmed the order', 'Ngozi Eze dispatched the shipment']);
    expect(JSON.stringify(d.activity)).not.toContain('details');
    expect(d.shipments.link).toBe('/shipments?');
  });

  it('a Lagos-only manager’s totals match only Lagos records', async () => {
    const d: any = await dashboard.get(T, NGOZI, [LAG], {});
    expect(d.orders.total).toBe(3);
    expect(d.shipments).toMatchObject({ active: 1, pending: 0, deliveredInPeriod: 3 });
    expect(d.alerts).toMatchObject({ open: 1, byRule: { low_stock: 1 } });
    expect(d.activity.map((a: any) => a.action)).toEqual(['shipment.dispatched']); // only their own actions
    // Asking for a branch outside their scope gives zeros, not Abuja's figures.
    expect((await dashboard.get(T, NGOZI, [LAG], { branchId: ABJ }) as any).orders.total).toBe(0);
  });

  it('tells a new business what to do first, and stays quiet once it is going', async () => {
    const start = async (t: string, ...may: string[]) => (await dashboard.get(t, ADA, 'all', {}, {}, (k) => may.includes(k)) as any).start;
    const N = '00000000-0000-4000-8000-0000000000a9', all = ['locations.manage', 'products.create', 'employees.invite', 'processes.start', 'shipments.manage'];
    for (const key of ['reports', 'plans', 'shipments']) await db.query(`INSERT INTO tenant_modules (tenant_id, module_key, enabled) VALUES ($1, $2, true)`, [N, key]);
    await db.query(`INSERT INTO locations (tenant_id) VALUES ($1)`, [N]);
    expect(await start(N, ...all)).toEqual([{ key: 'warehouse', done: true }, ...['product', 'people', 'process', 'delivery'].map((key) => ({ key, done: false }))]);
    expect((await start(N, 'processes.start')).map((x: any) => x.key)).toEqual(['process']); // only what they may do
    expect(await start(N, 'employees.invite')).toBeNull();
    expect(await start(T, ...all)).toBeNull(); // has deliveries, and no processes
    await db.query(`INSERT INTO process_runs (tenant_id) VALUES ($1)`, [N]);
    expect(await start(N, 'processes.start', 'products.create')).toBeNull();
    expect(await start(N, ...all)).toContainEqual({ key: 'delivery', done: false });
  });

  it('on-time rate, cost per delivery, and the fleet card', async () => {
    const d: any = await dashboard.get(T, ADA, 'all', {});
    expect(d.onTime).toMatchObject({ delivered: 4, onTime: 3, late: 1, rate: 75 });
    expect(d.onTime.perDriver).toEqual([expect.objectContaining({ name: 'Musa Bello', delivered: 2, rate: 50 })]);
    expect(d.onTime.perProvider).toEqual([expect.objectContaining({ name: 'GIG Logistics', delivered: 2, rate: 100 })]);
    expect(d.costs).toMatchObject({ total: 23000, deliveries: 3, averagePerDelivery: 7666.67 });
    expect(d.fleet.drivers.active).toBe(1);
    expect(d.fleet.licencesExpiring).toEqual([expect.objectContaining({ driver: 'Musa Bello' })]);
  });

  it('trends: one row per day (empty days are zeros), totals match, branch scope applies', async () => {
    const from = daysAgo(6).toISOString().slice(0, 10);
    const t: any = await dashboard.trends(T, 'all', { from, to: today });
    expect(t.rows).toHaveLength(7);
    const sum = (k: string, rows = t.rows) => rows.reduce((n: number, r: any) => n + r[k], 0);
    expect([sum('orders'), sum('orderValue'), sum('delivered'), sum('onTime'), sum('late'), sum('costs')]).toEqual([3, 100000, 4, 3, 1, 23000]); // cancelled order left out
    expect(t.rows.some((r: any) => r.orders === 0 && r.delivered === 0)).toBe(true);
    const lagos: any = await dashboard.trends(T, [LAG], { from, to: today });
    expect(sum('delivered', lagos.rows)).toBe(3);
    const weeks: any = await dashboard.trends(T, 'all', { from, to: today, interval: 'week' });
    expect(weeks.interval).toBe('week');
    expect(sum('delivered', weeks.rows)).toBe(4);
  });

  it('a period with nothing in it gives zeros', async () => {
    const d: any = await dashboard.get(T, ADA, 'all', { from: '2025-01-01', to: '2025-01-31' });
    expect(d.orders.total).toBe(0);
    expect(d.onTime).toMatchObject({ delivered: 0, rate: null });
    expect(d.shipments.active).toBe(2); // "now" figures don't depend on the period
  });

  it('reports: the CSV and Excel downloads hold the same rows as the JSON', async () => {
    const table = await reports.build(T, 'all', ReportName.ON_TIME, {});
    expect(table.rows).toEqual(expect.arrayContaining([{ group: 'branch', name: 'Lagos', delivered: 3, on_time: 2, late: 1, rate_percent: 66.7 }]));
    const csv = (await reports.file(table, 'csv')).buffer.toString('utf8');
    expect(csv).toContain('group,name,delivered,on_time,late,rate_percent');
    expect(csv).toContain('branch,Lagos,3,2,1,66.7');
    const xlsx = await parseXlsx((await reports.file(table, 'xlsx')).buffer);
    expect(xlsx.rows).toHaveLength(table.rows.length);
    expect(xlsx.rows[0]).toMatchObject({ group: String(table.rows[0].group), name: String(table.rows[0].name) });

    const deliveries = await reports.build(T, [ABJ], ReportName.DELIVERIES, {});
    expect(deliveries.rows).toEqual([expect.objectContaining({ branch: 'Abuja', delivered: 1, failed: 0 })]);
  });
});
