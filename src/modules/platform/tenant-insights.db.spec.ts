/** How one business is doing, against a real Postgres: every figure matches what is stored, and only for that business. */
import { HttpException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditLog } from '../../common/audit/audit-log.entity';
import { openTestDb } from '../../common/testing/test-db';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { Branch } from '../branches/entities/branch.entity';
import { DashboardService } from '../dashboard/dashboard.service';
import { Driver } from '../drivers/entities/driver.entity';
import { Invitation } from '../employees/entities/invitation.entity';
import { Partner } from '../partners/entities/partner.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { Shipment } from '../shipments/shipment.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { health, TenantInsightsService } from './tenant-insights.service';

const ID = '00000000-0000-4000-8000-000000000101';
const ago = (n: number) => new Date(Date.now() - n * 86_400_000);
const date = (n: number) => ago(n).toISOString().slice(0, 10);

describe('One business, from the outside', () => {
  let db: DataSource, insights: TenantInsightsService;
  let chi: Tenant, eze: Tenant, lagos: Branch;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_insights', [Tenant, User, RefreshToken, Invitation, OrganisationSettings, Branch, Shipment, Driver, Vehicle, Partner, AuditLog]);
    insights = new TenantInsightsService(db, new DashboardService(db));
    const save = (e: any, rows: any): Promise<any> => db.getRepository(e).save(rows);
    [chi, eze] = await save(Tenant, [{ name: 'Chi Riders', slug: 'chi', country: 'NG' }, { name: 'Eze Riders', slug: 'eze', country: 'NG' }]);
    const tenantId = chi.id;
    lagos = await save(Branch, { tenantId, code: 'LAG', name: 'Lagos', address: {} });
    await save(Branch, { tenantId, code: 'ABJ', name: 'Abuja', address: {} });
    const [ada, musa, bola] = await save(User, ['Ada Okafor', 'Musa Bello', 'Bola Ojo'].map((fullName, i) => ({ tenantId, fullName, email: `p${i}@chi.example.com`, passwordHash: 'x', ...(i === 2 && { status: 'deactivated' }) })));
    const seen = async (u: User, days: number) => db.query(`INSERT INTO refresh_tokens (tenant_id, user_id, token_hash, expires_at, created_at) VALUES ($1, $2, $3, now(), $4)`, [tenantId, u.id, `${u.id}${days}`, ago(days)]);
    await seen(ada, 1);
    await seen(ada, 2);
    await seen(musa, 40);
    await seen(bola, 1); // has left, so doesn't count
    const ship = (n: number, days: number, onTime: boolean) => ({ tenantId, number: `SHP-${n}`, branchId: lagos.id, status: 'delivered', deliveredAt: ago(days), onTime });
    await save(Shipment, [ship(1, 1, true), ship(2, 2, false), ship(3, 3, true), ship(5, 35, true), { ...ship(6, 1, true), tenantId: eze.id }, { ...ship(4, 1, true), status: 'in_transit', deliveredAt: null, onTime: null }]);
    await save(AuditLog, [{ tenantId, actorUserId: ada.id, action: 'shipment.dispatched' }, { tenantId, actorUserId: ada.id, action: 'shipment.created' }, { tenantId, actorUserId: musa.id, action: 'shipment.created' }, { tenantId, actorUserId: ID, action: 'platform.entered' }]);
  });
  afterAll(() => db?.destroy());

  it('counts this business only, against the same length of time before', async () => {
    const r = await insights.get(chi.id, { from: date(29), to: date(0) });
    expect(r.now).toMatchObject({ delivered: 3, onTime: 2, late: 1 });
    expect(r.before).toMatchObject({ delivered: 1, onTime: 1, late: 0 });
    expect(r.trend).toHaveLength(30);
    expect(r.interval).toBe('day');
    expect(r.branches).toEqual([expect.objectContaining({ name: 'Lagos', delivered: 3, onTime: 2, late: 1 }), expect.objectContaining({ name: 'Abuja', delivered: 0 })]);
    expect(r.shipmentStatus).toEqual([{ status: 'delivered', count: 4 }, { status: 'in_transit', count: 1 }]);
    expect(r.fleet).toEqual({ vehicles: 0, drivers: 0, onTheRoad: 1 });
  });

  it('knows who is there and who does the most', async () => {
    const r = await insights.get(chi.id, { from: date(29), to: date(0) });
    expect(r.people).toEqual({ joined: 2, invited: 0, activeWeek: 1, active: 1, activeBefore: 1 });
    expect(r.busiest.map((p: any) => [p.fullName, p.actions])).toEqual([['Ada Okafor', 2], ['Musa Bello', 1]]); // not the platform admin
  });

  it('draws a long period by week, and refuses what makes no sense', async () => {
    expect((await insights.get(chi.id, { from: date(89), to: date(0) })).interval).toBe('week');
    const code = (p: Promise<unknown>) => p.then(() => 'none', (e: HttpException) => (e.getResponse() as any).code);
    expect(await code(insights.get(chi.id, { from: date(0), to: date(5) }))).toBe('PERIOD_BACKWARDS');
    expect(await code(insights.get(chi.id, { from: '2000-01-01' }))).toBe('PERIOD_TOO_LONG');
    expect(await code(insights.get(ID, {}))).toBe('TENANT_NOT_FOUND');
  });

  it('health: each check says why, and one with nothing to judge by is left out', () => {
    const base = { joined: 10, activeWeek: 7, quietDays: 0, delivered: 20, deliveredBefore: 10, onTime: 9, late: 1 };
    expect(health(base)).toMatchObject({ score: 100 });
    const poor = health({ ...base, activeWeek: 1, quietDays: 45, delivered: 2, onTime: 3, late: 1 });
    expect(poor.checks.map((c) => [c.key, c.mark])).toEqual([['people', 'bad'], ['work', 'bad'], ['growth', 'bad'], ['onTime', 'watch']]);
    expect(poor.score).toBe(13);
    expect(poor.checks[2].text).toBe('80% fewer than the period before');
    expect(health({ ...base, joined: 0, quietDays: null, delivered: 0, deliveredBefore: 0, onTime: 0, late: 0 })).toEqual({ score: null, checks: [] });
  });
});
