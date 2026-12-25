/** Analytics against a real Postgres database (atlas_test_analytics), with figures small enough to add up by hand. */
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { Tenant } from '../auth/entities/tenant.entity';
import { addDays } from '../billing/days';
import { Branch } from '../branches/entities/branch.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { DayTotal, RoadSpeed, TripFact } from '../facts/facts.entity';
import { StockBalance } from '../inventory/entities/stock.entity';
import { Location } from '../locations/entities/location.entity';
import { Partner } from '../partners/entities/partner.entity';
import { Product } from '../products/entities/product.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { AnalyticsService } from './analytics.service';
import { InsightsService } from './insights.service';
import { MEASURE_KEYS, MEASURES } from './measures';

jest.setTimeout(60_000);
const [LAGOS, KANO, YETUNDE, BUS] = Array.from({ length: 4 }, () => randomUUID());
const ALL = ['analytics.view', 'analytics.sales', 'analytics.deliveries', 'analytics.costs', 'analytics.stock', 'private.prices', 'private.costs', 'products.view', 'partners.view', 'locations.view', 'drivers.view', 'vehicles.view', 'inventory.view'];
/** Every feature on, as in a business with all packs. */
const FEATURES = [...new Set(Object.values(MEASURES).map((m) => `feature:${m.feature}`))];
const may = (...not: string[]) => new Set([...ALL, ...FEATURES].filter((k) => !not.includes(k)));

describe('Analytics (real database)', () => {
  let db: DataSource, a: AnalyticsService, insights: InsightsService, T: string, OTHER: string, rice: string, salt: string, ngozi: string, bola: string, ikeja: string, today: string;
  const repo = (e: any) => db.getRepository<any>(e);
  const total = (kind: string, back: number, more: object = {}, tenantId = T) => repo(DayTotal).save({ tenantId, source: 'test', day: addDays(today, -back), kind, branchId: LAGOS, count: 1, quantity: 0, amount: 0, ...more });
  const trip = (back: number, minutes: number, hour: number, more: object = {}) => repo(TripFact).save({ shipmentId: randomUUID(), tenantId: T, branchId: LAGOS, sourceType: 'order', outcome: 'delivered', day: addDays(today, -back), weekday: 1, hour, leftAt: new Date(), endedAt: new Date(), minutes, onTime: true, area: 'Lekki', driverId: YETUNDE, vehicleId: BUS, units: 1, workedOutAt: new Date(), ...more });
  const ask = (q: object = {}, scope: any = 'all', tenantId = T) => a.context(tenantId, scope, q as any);
  /** Nothing is compared with a time before the first record. */
  const began = () => total('stock.receipt', 400);
  const overview = async (q: object = {}, rights = may()) => { const c = await ask(q); const f = await a.figures(rights, c); return { ...f, insights: await insights.of(rights, c, f.now, f.before) }; };

  beforeAll(async () => {
    db = await openTestDb('atlas_test_analytics', [Tenant, OrganisationSettings, Branch, DayTotal, TripFact, RoadSpeed, StockBalance, Location, Partner, Product, Driver, Vehicle]);
    a = new AnalyticsService(db);
    insights = new InsightsService(a);
    for (const name of ['Eze Foods', 'Okoro Foods']) {
      const t = await repo(Tenant).save({ name, slug: name.toLowerCase().replace(' ', '-'), country: 'NG' });
      await repo(OrganisationSettings).save({ tenantId: t.id, tradingName: name, country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', language: 'en', settings: {} });
      if (T) OTHER = t.id; else T = t.id;
    }
    today = (await ask()).today;
    const by = randomUUID();
    [rice, salt] = (await repo(Product).save([{ tenantId: T, sku: 'RICE', name: 'Rice', unitCode: 'bag', costPrice: 100, createdBy: by }, { tenantId: T, sku: 'SALT', name: 'Salt', unitCode: 'bag', createdBy: by }])).map((p: any) => p.id);
    [ngozi, bola] = (await repo(Partner).save([{ tenantId: T, code: 'C1', name: 'Mama Ngozi', isCustomer: true, createdBy: by }, { tenantId: T, code: 'C2', name: 'Bola Ade', isCustomer: true, createdBy: by }])).map((p: any) => p.id);
    ikeja = (await repo(Location).save({ tenantId: T, branchId: LAGOS, code: 'IKJ', name: 'Ikeja Store', type: 'warehouse', address: {} })).id;
    await repo(Driver).save({ id: YETUNDE, tenantId: T, branchId: LAGOS, code: 'D1', fullName: 'Yetunde Ojo', phone: '0803', licenceNumber: 'L1', licenceClass: 'E', licenceExpiresAt: '2030-01-01', employmentType: 'employee' });
  });
  beforeEach(async () => { for (const e of [DayTotal, TripFact, RoadSpeed, StockBalance]) await repo(e).createQueryBuilder().delete().execute(); });
  afterAll(() => db?.destroy());

  it('adds up now and before, fills empty days, and keeps businesses and branches apart', async () => {
    await total('orders', 1, { amount: 500 });
    await total('sales', 1, { amount: 500, quantity: 5, productId: rice });
    await total('orders', 3, { branchId: KANO });
    await total('orders', 10);
    await total('orders', 1, { count: 99 }, OTHER);
    const f = await overview({ from: addDays(today, -6) });
    expect([f.by, f.rows.length, f.now.orders, f.now.orderValue, f.now.units, f.before.orders]).toEqual(['day', 7, 2, 500, 5, 1]);
    expect(f.rows.map((r) => r.orders)).toEqual([0, 0, 0, 1, 0, 1, 0]);
    expect((await a.figures(may(), await ask({}, [KANO]))).now.orders).toBe(1);
    expect((await a.figures(may(), await ask({ branchId: LAGOS }, [KANO]))).now.orders).toBe(0); // not their branch
    await expect(ask({ from: today, to: addDays(today, -1) })).rejects.toMatchObject({ response: { code: 'BAD_PERIOD' } });
  });

  it('months, quarters, and the same days last year', async () => {
    await total('orders', 0, { day: '2025-02-10', count: 4 });
    await total('orders', 0, { day: '2026-01-31' });
    await total('orders', 0, { day: '2026-02-28', count: 2 });
    const q = { from: '2026-01-01', to: '2026-06-30', against: 'year' };
    const f = await overview({ ...q, by: 'month' });
    expect(f.rows.map((r) => [r.date, r.orders])).toEqual([['2026-01-01', 1], ['2026-02-01', 2], ['2026-03-01', 0], ['2026-04-01', 0], ['2026-05-01', 0], ['2026-06-01', 0]]);
    expect([f.against, f.before.orders, f.was[1].orders]).toEqual([{ from: '2025-01-01', to: '2025-06-30' }, 4, 4]);
    expect((await overview({ ...q, by: 'quarter' })).rows.map((r) => r.orders)).toEqual([3, 0]);
  });

  it('profit counts only goods whose cost is known, and services', async () => {
    await total('invoiced', 1, { amount: 1000, productId: rice });
    await total('invoiced.known', 1, { amount: 1000, productId: rice });
    await total('invoiced.cost', 1, { amount: 600, productId: rice });
    await total('invoiced', 1, { amount: 300, productId: salt }); // nobody knows what it cost
    await total('invoiced', 1, { amount: 50 }); // a service
    expect((await overview()).now).toMatchObject({ invoiced: 1350, goodsCost: 600, unknownCost: 300, profit: 450 });
  });

  it('missing goods are worth what they cost; every reason is there', async () => {
    await total('flow.missing', 1, { quantity: 3, productId: rice, locationId: ikeja, reason: 'Theft or loss' });
    await total('goods.short', 1, { quantity: 1, productId: rice, driverId: YETUNDE });
    await total('flow.missing', 1, { quantity: 2, productId: salt, locationId: ikeja, reason: 'Stock count' });
    await total('flow.missing', 40, { quantity: 1, productId: rice, locationId: ikeja, reason: 'Stock count' });
    expect((await overview()).insights.find((i) => i.key === 'missing')).toMatchObject({ tone: 'warn', why: expect.not.stringContaining('It was') });
    await began();
    const f = await overview();
    expect([f.now.missing, f.now.missingValue, f.before.missingValue]).toEqual([6, 400, 100]);
    expect((await a.rank(may(), await ask(), { of: 'reasons' })).data.map((r) => [r.name, r.missingValue, r.before])).toEqual([['Theft or loss', 300, 0], ['Short at the customer', 100, 0], ['Stock count', 0, 100]]);
    // Salt has no cost price: in money it would look smaller than it is, so it is said in units.
    expect([f.now.unvalued, f.insights.find((i) => i.key === 'missing')?.text]).toEqual([2, '6 units are missing.']);
    await repo(DayTotal).delete({ productId: salt });
    expect((await overview()).insights.find((i) => i.key === 'missing')).toMatchObject({ tone: 'bad', text: expect.stringContaining('400'), why: expect.stringMatching(/75% of it at Ikeja Store.*Theft or loss/) });
  });

  it('side by side: the biggest first, with before, and nothing somebody may not see', async () => {
    await total('sales', 1, { amount: 100, quantity: 1, productId: rice, partnerId: ngozi });
    await total('sales', 1, { amount: 900, quantity: 9, productId: salt, partnerId: bola });
    await total('sales', 35, { amount: 400, quantity: 4, productId: rice, partnerId: ngozi });
    const c = await ask();
    const r = await a.rank(may(), c, { of: 'products' });
    expect([r.by, r.total, r.data.map((x) => [x.name, x.orderValue, x.before])]).toEqual(['orderValue', 2, [['Salt', 900, 0], ['Rice', 100, 400]]]); // nothing invoiced, so by orders
    expect((await a.rank(may(), c, { of: 'products', limit: 1 })).data).toHaveLength(1);
    const less = await a.rank(may('private.prices'), c, { of: 'products' });
    expect([less.by, Object.keys(less.data[0])]).toEqual(['units', expect.not.arrayContaining(['orderValue', 'profit', 'invoiced'])]);
    expect((await a.rank(may('partners.view'), c, { of: 'customers' })).data).toEqual([]);
    expect((await a.rank(may('private.prices'), c, { of: 'products', sort: 'orderValue' })).by).toBe('units'); // can't be sorted by it either
    expect(Object.keys((await overview({}, may('analytics.sales', 'private.costs'))).now).sort()).toEqual(MEASURE_KEYS.filter((k) => MEASURES[k].part !== 'sales' && !(MEASURES[k] as { needs?: string[] }).needs?.includes('private.costs')).sort());
    expect((await overview({}, new Set(['analytics.view'])))).toMatchObject({ now: {}, rows: [], insights: [] });
  });

  it('what stands out: a fall, who explains it, and who went quiet', async () => {
    for (let i = 0; i < 6; i++) { await total('orders', 35 + i, { partnerId: ngozi }); await total('sales', 35 + i, { amount: 100, quantity: 1, productId: rice, partnerId: ngozi }); }
    for (let i = 0; i < 3; i++) { await total('orders', 1 + i, { partnerId: bola }); await total('sales', 1 + i, { amount: 50, quantity: 1, productId: salt, partnerId: bola }); }
    expect(await overview()).toMatchObject({ comparable: false, since: addDays(today, -40), insights: [] }); // the first record is in the middle of the period before
    await began();
    const f = await overview();
    expect(f.insights.map((i) => i.key)).toEqual(['sales', 'quiet']);
    expect(f.insights[0]).toMatchObject({ tone: 'bad', text: expect.stringContaining('down 75%'), why: expect.stringMatching(/Rice went from.*Mama Ngozi went from/) });
    expect(f.insights[1].text).toBe('Mama Ngozi stopped ordering.');
    expect((await overview({}, may('partners.view'))).insights.map((i) => JSON.stringify(i)).join()).not.toMatch(/Ngozi/);
    await repo(DayTotal).createQueryBuilder().delete().execute();
    await began(); await total('orders', 1); await total('orders', 35); await total('orders', 36);
    expect((await overview()).insights).toEqual([]); // three orders say nothing
  });

  it('trips: usual minutes, speed while moving, and the best hour to leave', async () => {
    for (let i = 0; i < 3; i++) await trip(i, 40, 6, { km: 20, stillMinutes: 0 });
    for (let i = 0; i < 4; i++) await trip(i, 100, 16, { km: 20, stillMinutes: 40, onTime: false });
    await trip(1, 500, 9, { outcome: 'failed', onTime: null });
    await total('cost', 1, { amount: 7000, driverId: YETUNDE });
    const c = await ask();
    const [lekki] = await a.trips(may(), c, 'areas');
    expect(lekki).toMatchObject({ name: 'Lekki', trips: 8, delivered: 7, failed: 1, late: 4, minutes: 100, km: 140, bestHour: 6, bestMinutes: 40, worstHour: 16, worstMinutes: 100 });
    expect(lekki.kmh).toBeCloseTo((140 / (3 * 40 + 4 * 60)) * 60, 1);
    expect((await a.trips(may(), c, 'drivers'))[0]).toMatchObject({ name: 'Yetunde Ojo', deliveryCosts: 7000 });
    expect((await a.trips(may('analytics.costs'), c, 'drivers'))[0]).not.toHaveProperty('deliveryCosts');
    expect(await a.trips(may('drivers.view'), c, 'drivers')).toEqual([]);
    expect((await overview()).insights.find((i) => i.key === 'hour')?.text).toBe('Leave for Lekki at about 6:00, not 16:00.');
  });

  it('a slow road is one that is slower than itself at another hour', async () => {
    const month = `${today.slice(0, 7)}-01`;
    const road = (lat: number, hour: number, km: number, minutes: number, passes = 5) => repo(RoadSpeed).save({ tenantId: T, lat, lng: 335, month, weekday: 1, hour, passes, km, minutes });
    await road(650, 6, 60, 60); await road(650, 17, 10, 60); // 60 km/h early, 10 in the evening
    await road(651, 6, 15, 60); await road(651, 17, 15, 60); // always slow: a small street
    await road(652, 6, 50, 60, 2); // too few
    await trip(1, 30, 6, { toLat: 6.505, toLng: 3.355, area: 'Yaba' });
    const r = await a.roads(may(), await ask());
    expect(r.places.map((p) => [p.lat, Math.round(p.slow! * 100), p.slowHour, p.area])).toEqual([[650, 42, 17, 'Yaba'], [651, 0, 6, 'Yaba']]);
    expect(r.hours.map((h) => [h.hour, Math.round(h.kmh)])).toEqual([[6, 42], [17, 13]]);
    expect(r.hours[0].passes).toBe(12);
  });

  it('ahead: a forecast only with enough whole weeks, seasons, and what runs out', async () => {
    const access = may();
    for (let i = 1; i <= 30; i++) await total('orders', i, { count: 5 });
    expect((await a.ahead(access, await ask(), { of: 'orders' }))!.forecast).toMatchObject({ enough: false });
    for (let i = 31; i <= 120; i++) await total('orders', i, { count: 5 });
    const f = (await a.ahead(access, await ask(), { of: 'orders', weeks: 3 }))!;
    expect(f.forecast).toMatchObject({ enough: true, offBy: 0 });
    expect(f.forecast.enough && f.forecast.next.map((n) => n.value)).toEqual([35, 35, 35]);
    const s = (await a.seasons(access, await ask(), 'orders'))!;
    expect([s.wholeYear, s.weekdays.map((d) => d.value)]).toEqual([false, Array(7).fill(5)]);
    expect(await a.ahead(may('private.prices'), await ask(), { of: 'invoiced' })).toBeNull();
    for (const back of [2, 9, 16, 23]) await total('stock.issue', back, { quantity: -70, productId: rice, locationId: ikeja });
    await repo(StockBalance).save({ tenantId: T, branchId: LAGOS, locationId: ikeja, productId: rice, onHand: 50, reserved: 20 });
    expect(await a.runsOut(access, await ask())).toMatchObject([{ name: 'Rice', free: 30, perWeek: 70, days: 3, runsOutOn: addDays(today, 3) }]);
    expect(await a.runsOut(may('inventory.view'), await ask())).toBeNull();
  });
});
