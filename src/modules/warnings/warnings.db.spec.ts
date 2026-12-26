/** Early warnings against a real Postgres database (atlas_test_warnings): what the rules find, who sees it, and how it ends. */
import { BUS_ENTITIES, BusLine, BusTicket, BusTrip, Terminal } from '../passengers/bus.entity';
import { Shipment, ShipmentLine } from '../shipments/shipment.entity';
import { ROAD_ENTITIES } from '../road/road.entity';
import { TRIP_ENTITIES } from '../trips/trip.entity';
import { Recipe } from '../production/recipe.entity';
import { EveningService, EveningSummary } from './evening.service';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { AnalyticsService } from '../analytics/analytics.service';
import { InsightsService } from '../analytics/insights.service';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { addDays } from '../billing/days';
import { Branch } from '../branches/entities/branch.entity';
import { CostType, DeliveryCost } from '../costs/cost.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { DayTotal, RoadSpeed, TripFact } from '../facts/facts.entity';
import { StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { SalesInvoice, SalesInvoiceLine, SalesPayment } from '../invoices/invoice.entity';
import { Location } from '../locations/entities/location.entity';
import { Order, OrderLine } from '../orders/order.entity';
import { Partner } from '../partners/entities/partner.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { Product } from '../products/entities/product.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { TenantModule } from '../settings/entities/tenant-module.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { ProcessCount, ProcessGoods } from '../processes/goods.entity';
import { MessageTemplate } from '../templates/template.entity';
import { ProcessRun, ProcessRunStep, ProcessVersion } from '../processes/process.entity';
import { EarlyWarning, WarningLook } from './warning.entity';
import { WarningsService } from './warnings.service';

jest.setTimeout(60_000);
const [LAGOS, KANO, KEEPER, OWNER, YETUNDE] = Array.from({ length: 5 }, () => randomUUID());

describe('Early warnings (real database)', () => {
  let db: DataSource, analytics: AnalyticsService, w: WarningsService, T: string, OTHER: string, ikeja: string, kano: string, rice: string, today: string, told: any[];
  let rights = new Map<string, any>();
  const repo = (e: any) => db.getRepository<any>(e);
  const user = (userId = OWNER) => ({ userId, tenantId: T, email: 'a@b.ng' }) as any;
  const total = (kind: string, back: number, more: object = {}, tenantId = T) => repo(DayTotal).save({ tenantId, source: 'test', day: addDays(today, -back), kind, branchId: LAGOS, locationId: ikeja, productId: rice, count: 1, quantity: 0, amount: 0, ...more });
  const taken = (hour: number, back = 1, more: object = {}) => {
    const at = new Date(`${addDays(today, -back)}T${String(hour).padStart(2, '0')}:30:00+01:00`);
    return repo(StockMovement).save({ tenantId: T, branchId: LAGOS, locationId: ikeja, productId: rice, type: 'adjustment', quantity: -2, balanceAfter: 0, sourceType: 'stock_adjustment', sourceId: randomUUID(), reasonCode: 'Damaged', createdBy: KEEPER, occurredAt: at, ...more });
  };
  const keys = async () => (await w.list(user(), {})).data.map((x: any) => x.title);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_warnings', [...BUS_ENTITIES, ProcessRun, ProcessRunStep, ProcessCount, ProcessGoods, Tenant, User, Role, RoleAssignment, Branch, PlatformAdmin, OrganisationSettings, TenantModule, DayTotal, TripFact, RoadSpeed, StockBalance, StockMovement, Location, Partner, Product, Driver, Vehicle, Order, OrderLine, SalesInvoice, SalesInvoiceLine, SalesPayment, DeliveryCost, CostType, EarlyWarning, WarningLook, EveningSummary, Shipment, ShipmentLine, ProcessVersion, Recipe, MessageTemplate, ...ROAD_ENTITIES, ...TRIP_ENTITIES]);
    for (const name of ['Eze Foods', 'Okoro Foods']) {
      const t = await repo(Tenant).save({ name, slug: name.toLowerCase().replace(' ', '-'), country: 'NG' });
      await repo(OrganisationSettings).save({ tenantId: t.id, tradingName: name, country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', language: 'en', settings: {} });
      for (const moduleKey of ['warnings', 'analytics', 'reports', 'inventory', 'shipments', 'invoices', 'costs']) await repo(TenantModule).save({ tenantId: t.id, moduleKey, enabled: true });
      if (T) OTHER = t.id; else T = t.id;
    }
    analytics = new AnalyticsService(db);
    today = (await analytics.context(T, 'all', {})).today;
    await repo(User).save([{ id: OWNER, tenantId: T, fullName: 'Amaka Eze', email: 'amaka@x.ng', passwordHash: 'x' }, { id: KEEPER, tenantId: T, fullName: 'Ngozi Ade', email: 'ngozi@x.ng', passwordHash: 'x' }]);
    const role = await repo(Role).save({ tenantId: T, name: 'Administrator', isSystem: true, permissions: [] });
    await repo(RoleAssignment).save({ tenantId: T, userId: OWNER, roleId: role.id, scopeType: 'tenant' });
    [ikeja, kano] = (await repo(Location).save([['IKJ', 'Ikeja Store', LAGOS], ['KAN', 'Kano Store', KANO]].map(([code, name, branchId]) => ({ tenantId: T, branchId, code, name, type: 'warehouse', address: {} })))).map((l: any) => l.id);
    rice = (await repo(Product).save({ tenantId: T, sku: 'RICE', name: 'Rice', unitCode: 'bag', createdBy: OWNER })).id;
    await repo(Driver).save({ id: YETUNDE, tenantId: T, branchId: LAGOS, code: 'D1', fullName: 'Yetunde Ojo', phone: '0803', licenceNumber: 'L1', licenceExpiresAt: '2032-01-01', employmentType: 'employee' });
    w = new WarningsService(db, { getAccess: async () => rights } as any, analytics, new InsightsService(analytics), { tell: async (...x: any[]) => { told.push(x); } } as any, { record: jest.fn() } as any);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    told = [];
    rights = new Map([...['warnings.view', 'warnings.manage', 'chain.view', 'drivers.view', 'shipments.view', 'invoices.view', 'private.prices', 'analytics.view', 'inventory.view'].map((k) => [k, 'all'] as [string, any])]);
    for (const e of [DayTotal, TripFact, StockMovement, EarlyWarning, WarningLook, SalesInvoiceLine, SalesInvoice, SalesPayment, OrderLine, Order]) await repo(e).createQueryBuilder().delete().execute();
  });

  it('nothing in the records, nothing to say', async () => {
    expect(await w.look(T)).toEqual({ found: 0, fresh: 0 });
    expect([told, (await w.list(user(), {})).lookedAt]).toEqual([[], expect.any(Date)]);
  });

  it('the same warehouse again and again: found once, told once, over by itself', async () => {
    for (const d of [1, 1, 8]) await total('flow.missing', d, { quantity: 5 });
    await w.look(T);
    expect(await keys()).toEqual([]); // two days can be chance
    await total('flow.missing', 15, { quantity: 5 });
    await total('flow.missing', 3, { quantity: 5 }, OTHER);
    await w.look(T); await w.look(T);
    expect(await keys()).toEqual(['Goods keep going missing at Ikeja Store.']);
    expect(told).toEqual([[T, [OWNER], expect.objectContaining({ href: '/warnings', detail: expect.stringContaining('On 3 different days in the last 30: 20 units of one product.') })]]);
    await repo(DayTotal).createQueryBuilder().delete().execute();
    await w.look(T);
    expect([await keys(), (await w.list(user(), { status: 'closed' })).data[0].status]).toEqual([[], 'gone']);
  });

  it('goods taken out at night, whatever reason was written; approved ones and daytime are left alone', async () => {
    await taken(14);
    const approved = randomUUID();
    await repo(ProcessCount).save({ tenantId: T, runId: randomUUID(), stepId: randomUUID(), kind: 'count', status: 'approved', locationId: ikeja, branchId: LAGOS, lines: [], recordType: 'stock_adjustment', recordId: approved });
    await taken(23, 1, { sourceId: approved });
    await w.look(T);
    expect(await keys()).toEqual([]);
    await taken(23, 2, { reasonCode: 'Data entry correction' }); await taken(4);
    await w.look(T);
    expect((await w.list(user(), {})).data).toEqual([expect.objectContaining({ tone: 'bad', title: 'Goods were taken out of stock at night at Ikeja Store.', why: expect.stringContaining('Twice between 22:00 and 05:00') })]);
  });

  it('one person writes down every loss: they do not see it, and cannot close it', async () => {
    for (const d of [1, 2, 3, 4]) await taken(12, d);
    await w.look(T);
    expect(await keys()).toEqual(['All 4 losses at Ikeja Store were written down by one person.']);
    const [{ id }] = (await w.list(user(), {})).data;
    expect((await w.list(user(KEEPER), {})).data).toEqual([]);
    expect((await w.list(user(KEEPER), {})).counts.open).toBe(0);
    await expect(w.handle(user(KEEPER), id, 'It was me, all fine')).rejects.toMatchObject({ response: { code: 'WARNING_NOT_FOUND' } });
    await repo(EarlyWarning).update(id, { aboutUserId: OWNER });
    await expect(w.handle(user(), id, 'All fine')).rejects.toMatchObject({ response: { code: 'WARNING_ABOUT_YOU' } });
  });

  it('closed with what was found: quiet for two weeks, then it may come back', async () => {
    for (const d of [1, 5, 9]) await total('flow.missing', d, { quantity: 5 });
    await w.look(T);
    const [{ id }] = (await w.list(user(), {})).data;
    await w.handle(user(), id, 'The scale was broken');
    await expect(w.handle(user(), id, 'Again')).rejects.toMatchObject({ response: { code: 'WARNING_CLOSED' } });
    expect((await w.look(T)).fresh).toBe(0);
    expect((await w.list(user(), { status: 'closed' })).data[0]).toMatchObject({ status: 'handled', handledBy: 'Amaka Eze', note: 'The scale was broken' });
    await db.query(`UPDATE early_warnings SET closed_at = now() - interval '15 days'`);
    expect((await w.look(T)).fresh).toBe(1);
  });

  it('short with the same driver, delivered and never charged, payments taken back', async () => {
    for (const d of [1, 4, 7]) await total('goods.short', d, { quantity: 2, driverId: YETUNDE });
    const customer = (await repo(Partner).save({ tenantId: T, code: 'C1', name: 'Mama Put', isCustomer: true, createdBy: OWNER })).id;
    const order = async (number: string, back: number) => {
      const o = await repo(Order).save({ tenantId: T, number, branchId: LAGOS, customerPartnerId: customer, status: 'fulfilled', orderDate: addDays(today, -back), currency: 'NGN', subtotal: 0, total: 0, deliveryAddress: {}, createdBy: OWNER });
      return (await repo(OrderLine).save({ tenantId: T, orderId: o.id, lineNumber: 1, productId: rice, quantity: 10, quantityDelivered: 10, unitPrice: 500, lineTotal: 5000 })).id;
    };
    await order('ORD-1', 6); await order('ORD-2', 1);
    await w.look(T);
    expect(await keys()).toEqual(['Goods were short on arrival on 3 days with Yetunde Ojo.']); // a business that never made an invoice isn't told
    await repo(SalesInvoice).save({ tenantId: T, number: 'INV-1', branchId: LAGOS, customerPartnerId: customer, status: 'open', issuedOn: today, dueOn: today, currency: 'NGN', subtotal: 1, tax: 0, total: 1, createdBy: OWNER, billTo: {} });
    await w.look(T);
    expect(await keys()).toEqual(expect.arrayContaining([expect.stringMatching(/₦5,000 was delivered and never charged for/)]));
    rights.delete('private.prices');
    expect(await keys()).toEqual(['Goods were short on arrival on 3 days with Yetunde Ojo.']);
    rights.delete('drivers.view');
    expect(await keys()).toEqual([]);
  });

  it('processes: short again and again, a count nobody approves, a step that takes too long, goods left behind', async () => {
    await repo(TenantModule).save({ tenantId: T, moduleKey: 'plans', enabled: true });
    rights.set('processes.view', 'all');
    const run = (title: string, more: object = {}) => repo(ProcessRun).save({ tenantId: T, processId: randomUUID(), versionId: randomUUID(), number: title, title, branchId: LAGOS, status: 'running', hasGoods: true, ...more });
    const [week, old] = [await run('Rice week'), await run('Last month', { status: 'done', finishedAt: new Date(Date.now() - 9 * 86_400_000) })];
    const step = await repo(ProcessRunStep).save({ tenantId: T, runId: week.id, position: 0, name: 'Count', minutes: 60, status: 'active', goods: 'count', startedAt: new Date(Date.now() - 3 * 86_400_000) });
    const count = (counted: number, status = 'approved') => repo(ProcessCount).save({ tenantId: T, runId: week.id, stepId: step.id, kind: 'count', status, locationId: ikeja, branchId: LAGOS, lines: [{ productId: rice, name: 'Rice', unit: 'bag', batched: false, expires: false, expected: 10, counted }], countedAt: new Date(Date.now() - 2 * 86_400_000), approvedAt: status === 'approved' ? new Date() : null });
    await count(9); await count(8); await count(10);
    await w.look(T);
    expect(await keys()).toEqual(['Rice week is stuck at "Count".']);
    await count(7); await count(10, 'counted');
    await repo(ProcessGoods).save({ tenantId: T, runId: old.id, originRunId: old.id, productId: rice, locationId: ikeja, kind: 'in', quantity: 4 });
    await w.look(T);
    expect((await keys()).sort()).toEqual(['A count of Rice week waits for approval.', 'Counts keep coming up short at Ikeja Store.', 'Goods of Last month are still in the warehouse.', 'Rice week is stuck at "Count".']);
    await repo(TenantModule).delete({ tenantId: T, moduleKey: 'plans' });
  });

  it('buses: one that never arrived, passengers without their money back, a way that leaves empty', async () => {
    rights.set('passengers.view', 'all').set('passengers.refund', 'all');
    await repo(TenantModule).save({ tenantId: T, moduleKey: 'passengers', enabled: true });
    const [a, b] = await repo(Terminal).save([{ tenantId: T, branchId: LAGOS, name: 'Jibowu', city: 'Lagos' }, { tenantId: T, branchId: KANO, name: 'Sabon Gari', city: 'Kano' }]);
    const line = await repo(BusLine).save({ tenantId: T, fromId: a.id, toId: b.id, fare: 15000, minutes: 600 });
    const ago = (h: number) => new Date(Date.now() - h * 3_600_000);
    const bus = (n: number, more: object) => repo(BusTrip).save({ tenantId: T, number: `TRP-${n}`, lineId: line.id, branchId: LAGOS, toBranchId: KANO, departsAt: ago(30), minutes: 600, fare: 15000, seats: 10, ...more });
    await bus(1, { status: 'departed', departedAt: ago(30) });
    const off = await bus(2, { status: 'cancelled' });
    await repo(BusTicket).save({ tenantId: T, tripId: off.id, number: 'TKT-1', seat: 1, name: 'Ngozi Eze', fare: 15000, paidBy: 'cash', paidAt: ago(40), token: 'x1' });
    await w.look(T);
    expect((await keys()).sort()).toEqual(['One passenger of a cancelled trip still has no money back.', 'TRP-1 should have arrived 20 hours ago.']);
    for (let n = 3; n < 7; n++) await bus(n, { status: 'arrived', departedAt: ago(30), arrivedAt: ago(20) });
    await w.look(T);
    expect(await keys()).toContain('Buses from Jibowu to Sabon Gari leave with most seats empty.');
    for (const e of [BusTicket, BusTrip, BusLine, Terminal]) await repo(e).createQueryBuilder().delete().execute();
    await repo(TenantModule).delete({ tenantId: T, moduleKey: 'passengers' });
  });

  it('each branch its own; what is about the whole business only for who sees all of it', async () => {
    for (const d of [1, 5, 9]) { await total('flow.missing', d, { quantity: 5 }); await total('flow.missing', d, { quantity: 5, branchId: KANO, locationId: kano }); }
    await repo(EarlyWarning).save({ tenantId: T, key: 'forgotten', tone: 'bad', title: 'Money', why: '', href: '/', needs: ['chain.view'], lastSeenAt: new Date() });
    await repo(DayTotal).count();
    rights = new Map([['warnings.view', [KANO]], ['chain.view', [KANO]]]);
    await w.look(T);
    expect(await keys()).toEqual(['Goods keep going missing at Kano Store.']);
    rights = new Map([['warnings.view', 'all'], ['chain.view', 'all']]);
    expect((await w.list(user(), { branchId: LAGOS })).data.map((x: any) => x.title)).toEqual(['Goods keep going missing at Ikeja Store.']);
  });

  it('looks at every business once a day, in its own morning, and only where the feature is on', async () => {
    const hour = Number(new Date().toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Africa/Lagos' }));
    await repo(TenantModule).update({ tenantId: OTHER, moduleKey: 'warnings' }, { enabled: false });
    const look = jest.spyOn(w, 'look');
    await w.lookAtAll(); await w.lookAtAll();
    expect(look.mock.calls).toEqual(hour % 24 >= 5 ? [[T]] : []);
    look.mockRestore();
  });

  it('the evening summary: once a day from the chosen hour, only to owners, and silent on an empty day', async () => {
    const mails: any[][] = [], hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Africa/Lagos' }).format(new Date())) % 24;
    const evening = new EveningService(db, analytics, { tell: async (...x: any[]) => { told.push(x); } } as any, { emailLater: async (...x: any[]) => void mails.push(x) } as any, { get: () => 'https://atlas.example.com' } as any);
    const set = (s: object) => repo(OrganisationSettings).update({ tenantId: T }, { settings: s as any });
    for (const e of [Shipment, EveningSummary]) await repo(e).createQueryBuilder().delete().execute();
    expect(await evening.tellAll()).toBe(0); // switched off
    await set({ eveningSummary: true, eveningAt: 24 });
    expect(await evening.tellAll()).toBe(0); // not yet
    await set({ eveningSummary: true, eveningAt: hour });
    expect(await evening.tellAll()).toBe(0); // nothing happened
    expect(told).toEqual([]);
    await repo(EveningSummary).createQueryBuilder().delete().execute();

    const load = (n: number, x: object) => repo(Shipment).save({ tenantId: T, number: `SHP-${n}`, branchId: ikeja, sourceType: 'direct', ...x });
    await load(1, { status: 'delivered', dispatchedAt: new Date(), deliveredAt: new Date() });
    await load(2, { status: 'in_transit', dispatchedAt: new Date(), expectedDeliveryTo: today });
    await load(3, { status: 'delivery_failed', dispatchedAt: new Date(Date.now() - 3 * 86_400_000) });
    await load(4, { status: 'cancelled', dispatchedAt: new Date() });
    await load(5, { status: 'in_transit', dispatchedAt: new Date(), tenantId: OTHER });
    await total('flow.missing', 0, { quantity: 7 });
    const lines = (await evening.lines(T)).map((l) => l.text);
    expect(lines).toEqual(expect.arrayContaining(['2 loads left', '1 delivery done', '1 load is still on the road', '1 delivery due by today and not done', '1 failed delivery with the goods still on the vehicle', '7 units written down as missing']));
    expect(await evening.tellAll()).toBe(1);
    expect(await evening.tellAll()).toBe(0);
    expect(told).toEqual([[T, [OWNER], expect.objectContaining({ title: 'Your day in short' })]]);
    expect(mails).toHaveLength(1);
    expect(mails[0][3]).toContain('<a href="https://atlas.example.com/shipments">2 loads left</a>');
    await set({});
  });
});
