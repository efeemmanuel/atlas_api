/**
 * Dashboard and reports tests against a real Postgres database (separate atlas_test_dashboard).
 * Records are inserted directly; the point is that every figure matches what is stored, and only
 * for the branches the user may see.
 */
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { PlatformRole } from '../platform/entities/platform-role.entity';
import { DataSource } from 'typeorm';
import { parseXlsx } from '../../common/bulk/spreadsheet';
import { openTestDb } from '../../common/testing/test-db';
import { Tenant } from '../auth/entities/tenant.entity';
import { Invitation } from '../employees/entities/invitation.entity';
import { AuditLog } from '../../common/audit/audit-log.entity';
import { Alert } from '../alerts/alert.entity';
import { User } from '../auth/entities/user.entity';
import { Branch } from '../branches/entities/branch.entity';
import { Partner } from '../partners/entities/partner.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { Shipment } from '../shipments/shipment.entity';
import { ServiceSchedule, Vehicle, VehicleDocument, VehicleDocumentType } from '../vehicles/entities/vehicle.entity';
import { CASH_ENTITIES, CashHandover } from '../cash/cash.entity';
import { ROAD_ENTITIES, RoadEvent } from '../road/road.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { DashboardService } from './dashboard.service';
import { ReportName, ReportsService } from './reports.service';

const T = '00000000-0000-4000-8000-0000000000aa';
const LAG = '00000000-0000-4000-8000-0000000000b1';
const ABJ = '00000000-0000-4000-8000-0000000000b2';
const ADA = '00000000-0000-4000-8000-000000000101';
const NGOZI = '00000000-0000-4000-8000-000000000102';
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

describe('Dashboard and reports (real database)', () => {
  let db: DataSource, dashboard: DashboardService, reports: ReportsService;
  let musa: Driver;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_dashboard', [Branch, Partner, Shipment, Driver, Vehicle, VehicleDocument, VehicleDocumentType, ServiceSchedule, Alert, AuditLog, Tenant, User, Invitation, PlatformAdmin, PlatformRole, OrganisationSettings, ...CASH_ENTITIES, ...ROAD_ENTITIES]);
    dashboard = new DashboardService(db);
    reports = new ReportsService(db, dashboard);

    await db.getRepository(Branch).save([
      { id: LAG, tenantId: T, code: 'LAG', name: 'Lagos', address: {} as any },
      { id: ABJ, tenantId: T, code: 'ABJ', name: 'Abuja', address: {} as any },
    ]);
    await db.getRepository(User).save([
      { id: ADA, tenantId: T, email: 'ada@horizondispatch.com', passwordHash: 'x', fullName: 'Ada Okafor' },
      { id: NGOZI, tenantId: T, email: 'ngozi@horizondispatch.com', passwordHash: 'x', fullName: 'Ngozi Eze' },
    ] as any);

    musa = await db.getRepository(Driver).save({ tenantId: T, branchId: LAG, code: 'DRV-00001', fullName: 'Musa Bello', phone: '+2348030000001', licenceNumber: 'LAG-1', licenceExpiresAt: daysAgo(-10).toISOString().slice(0, 10) } as any);
    const ship = (n: number, branchId: string, status: string, extra: object = {}) =>
      ({ tenantId: T, number: `SHP-0000${n}`, branchId, status, ...extra }) as any;
    await db.getRepository(Shipment).save([
      ship(1, LAG, 'delivered', { deliveredAt: daysAgo(1), onTime: true, provision: 'internal', driverId: musa.id }),
      ship(2, LAG, 'delivered', { deliveredAt: daysAgo(2), onTime: false, provision: 'internal', driverId: musa.id }),
      ship(3, LAG, 'delivered', { deliveredAt: daysAgo(3), onTime: true, provision: 'external', providerName: 'GIG Logistics' }),
      ship(4, ABJ, 'delivered', { deliveredAt: daysAgo(1), onTime: true, provision: 'external', providerName: 'GIG Logistics' }),
      ship(5, LAG, 'in_transit'),
      ship(6, ABJ, 'assigned'),
      ship(7, LAG, 'delivery_failed', { deliveredAt: null }),
    ]);
    await db.getRepository(Alert).save([
      { tenantId: T, rule: 'licence_due', title: 'Licence', entityType: 'driver', entityId: ADA, branchId: LAG, dedupeKey: 'a', message: 'x' },
      { tenantId: T, rule: 'shipment_late', title: 'Late', entityType: 'shipment', entityId: ADA, branchId: ABJ, dedupeKey: 'b', message: 'x' },
    ] as any);
    await db.getRepository(AuditLog).save([
      { tenantId: T, actorUserId: ADA, action: 'route.planned', entityType: 'route' },
      { tenantId: T, actorUserId: NGOZI, action: 'shipment.dispatched', entityType: 'shipment' },
    ]);
  });

  afterAll(async () => db?.destroy());

  it('an administrator sees every branch', async () => {
    const d: any = await dashboard.get(T, ADA, 'all', {});
    expect(d.shipments).toMatchObject({ active: 2, onTheRoad: 1, pending: 1, failed: 1, deliveredInPeriod: 4 });
    expect(d.alerts).toMatchObject({ open: 2 });
    expect(d.activity).toHaveLength(2);
    expect(d.activity.map((a: any) => `${a.actor} ${a.did}`).sort()).toEqual(['Ada Okafor planned the route', 'Ngozi Eze dispatched the delivery']);
    expect(JSON.stringify(d.activity)).not.toContain('details');
    expect(d.shipments.link).toBe('/shipments');
  });

  it('a Lagos-only manager’s totals match only Lagos records', async () => {
    const d: any = await dashboard.get(T, NGOZI, [LAG], {});
    expect(d.shipments).toMatchObject({ active: 1, pending: 0, deliveredInPeriod: 3 });
    expect(d.alerts).toMatchObject({ open: 1, byRule: { licence_due: 1 } });
    expect(d.activity.map((a: any) => a.action)).toEqual(['shipment.dispatched']); // only their own actions
    // Asking for a branch outside their scope gives zeros, not Abuja's figures.
    expect((await dashboard.get(T, NGOZI, [LAG], { branchId: ABJ }) as any).shipments.active).toBe(0);
  });

  it('tells a new business what to do first, and stays quiet once it is going', async () => {
    const start = async (t: string, ...may: string[]) => (await dashboard.get(t, ADA, 'all', {}, (k) => may.includes(k)) as any).start;
    const N = '00000000-0000-4000-8000-0000000000a9', all = ['settings.manage', 'fleet.manage', 'partners.manage', 'shipments.manage'];
    await db.getRepository(Partner).save({ tenantId: N, code: 'CUS-1', name: 'Ngozi Shoes' } as any);
    expect(await start(N, ...all)).toEqual(['vehicle', 'driver', 'client', 'delivery'].map((key) => ({ key, done: key === 'client' })));
    expect((await start(N, 'shipments.manage')).map((x: any) => x.key)).toEqual(['delivery']); // only what they may do
    expect(await start(N, 'partners.manage')).toBeNull();
    // A shop has no clients; it says where its goods leave from.
    await db.query(`INSERT INTO organisation_settings (tenant_id, trading_name, country, currency, timezone, date_format, settings) VALUES ($1, 'Zuri Fashion', 'NG', 'NGN', 'Africa/Lagos', 'DD/MM/YYYY', '{"delivers":"own"}') ON CONFLICT (tenant_id) DO UPDATE SET settings = EXCLUDED.settings`, [N]);
    expect((await start(N, ...all)).map((x: any) => [x.key, x.done])).toEqual([['place', false], ['vehicle', false], ['driver', false], ['delivery', false]]);
    expect(await start(T, ...all)).toBeNull(); // has deliveries
  });

  it('says what needs somebody this minute: late, on the road and missing cash, only for whoever may see it', async () => {
    const N = '00000000-0000-4000-8000-0000000000aa', C = '00000000-0000-4000-8000-0000000000c1';
    const at = (branches: 'all' | string[], cash: 'all' | string[] | null, extra = {}) => dashboard.get(N, ADA, branches, extra, () => false, cash).then((d: any) => d.needs);
    expect(await at('all', 'all')).toEqual({ late: 0, sos: 0, road: 0, missing: 0 });
    await db.getRepository(Shipment).update({ number: 'SHP-00005' }, { expectedDeliveryTo: daysAgo(2).toISOString().slice(0, 10), createdAt: daysAgo(3) } as any);
    const late = await db.getRepository(Shipment).findOneByOrFail({ number: 'SHP-00005' });
    const road = (kind: string, extra = {}) => db.getRepository(RoadEvent).save({ tenantId: N, shipmentId: late.id, kind, startedAt: new Date(), ...extra } as any);
    await road('sos'); await road('no_code'); await road('stopped', { handledAt: new Date() }); await road('visit', { place: 'Shop' });
    await db.getRepository(CashHandover).save({ tenantId: N, number: 'CSH-1', branchId: LAG, currency: 'NGN', status: 'confirmed', expected: 5000, counted: 3000, countedBy: ADA, short: 2000 } as any);
    expect(await at('all', 'all')).toEqual({ late: 1, sos: 1, road: 1, missing: 2000 });
    expect(await at('all', null)).toEqual({ late: 1, sos: 1, road: 1, missing: null });
    expect(await at([ABJ], 'all', { branchId: ABJ })).toEqual({ late: 0, sos: 0, road: 0, missing: 0 });
    expect((await dashboard.get(C, ADA, 'all', {}, () => false, 'all') as any).needs).toEqual({ late: 0, sos: 0, road: 0, missing: 0 }); // another business
  });

  it('a delivery just after midnight counts for the day it is in the business', async () => {
    const Z = '00000000-0000-4000-8000-0000000000c2', b = await db.getRepository(Branch).save({ tenantId: Z, code: 'LAG', name: 'Lagos', address: {} as any });
    await db.getRepository(OrganisationSettings).save({ tenantId: Z, country: 'NG', currency: 'NGN', dateFormat: 'DD/MM/YYYY', tradingName: 'Eko Riders', timezone: 'Africa/Lagos' } as any);
    await db.getRepository(Shipment).save({ tenantId: Z, number: 'SHP-1', branchId: b.id, status: 'delivered', deliveredAt: new Date('2026-12-10T23:30:00Z'), onTime: true } as any);
    const d = async (day: string) => (await dashboard.get(Z, ADA, 'all', { from: day, to: day }) as any).shipments.deliveredInPeriod;
    expect([await d('2026-12-10'), await d('2026-12-11')]).toEqual([0, 1]);
    expect((await dashboard.trends(Z, 'all', { from: '2026-12-10', to: '2026-12-11' })).rows.map((r) => r.delivered)).toEqual([0, 1]);
    expect((await reports.build(Z, 'all', ReportName.DELIVERIES, { from: '2026-12-11', to: '2026-12-11' })).rows).toHaveLength(1);
  });

  it('on-time rate and the fleet card', async () => {
    const d: any = await dashboard.get(T, ADA, 'all', {});
    expect(d.onTime).toMatchObject({ delivered: 4, onTime: 3, late: 1, rate: 75 });
    expect(d.onTime.perDriver).toEqual([expect.objectContaining({ name: 'Musa Bello', delivered: 2, rate: 50 })]);
    expect(d.onTime.perProvider).toEqual([expect.objectContaining({ name: 'GIG Logistics', delivered: 2, rate: 100 })]);
    expect(d.fleet.drivers.active).toBe(1);
    expect(d.fleet.licencesExpiring).toEqual([expect.objectContaining({ driver: 'Musa Bello' })]);
  });

  it('trends: one row per day (empty days are zeros), totals match, branch scope applies', async () => {
    const from = daysAgo(6).toISOString().slice(0, 10);
    const t: any = await dashboard.trends(T, 'all', { from, to: today });
    expect(t.rows).toHaveLength(7);
    const sum = (k: string, rows = t.rows) => rows.reduce((n: number, r: any) => n + r[k], 0);
    expect([sum('delivered'), sum('onTime'), sum('late')]).toEqual([4, 3, 1]);
    expect(t.rows.some((r: any) => r.delivered === 0)).toBe(true);
    const lagos: any = await dashboard.trends(T, [LAG], { from, to: today });
    expect(sum('delivered', lagos.rows)).toBe(3);
    const weeks: any = await dashboard.trends(T, 'all', { from, to: today, interval: 'week' });
    expect(weeks.interval).toBe('week');
    expect(sum('delivered', weeks.rows)).toBe(4);
  });

  it('a period with nothing in it gives zeros', async () => {
    const d: any = await dashboard.get(T, ADA, 'all', { from: '2025-01-01', to: '2025-01-31' });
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
