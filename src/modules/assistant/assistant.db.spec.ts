/** Ask Atlas against a real Postgres database (atlas_test_assistant), with an AI that answers what the test tells it to. */
import { WAYBILL_ENTITIES } from '../waybills/waybill.entity';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { AnalyticsService } from '../analytics/analytics.service';
import { InsightsService } from '../analytics/insights.service';
import { Tenant } from '../auth/entities/tenant.entity';
import { addDays } from '../billing/days';
import { Branch } from '../branches/entities/branch.entity';
import { CASH_ENTITIES, CashCollection } from '../cash/cash.entity';
import { CashService } from '../cash/cash.service';
import { HIRE_ENTITIES, HireCharge, VehicleHire } from '../hires/hire.entity';
import { HiresService } from '../hires/hires.service';
import { Driver } from '../drivers/entities/driver.entity';
import { DayTotal, RoadSpeed, TripFact } from '../facts/facts.entity';
import { StockBalance } from '../inventory/entities/stock.entity';
import { SalesInvoice } from '../invoices/invoice.entity';
import { Location } from '../locations/entities/location.entity';
import { Partner } from '../partners/entities/partner.entity';
import { Product } from '../products/entities/product.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { Shipment } from '../shipments/shipment.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { AssistantService } from './assistant.service';
import { LookupsService } from './lookups.service';
import { AssistantQuestion } from './question.entity';

jest.setTimeout(60_000);
const [LAGOS, KANO, AMAKA, TUNDE] = Array.from({ length: 4 }, () => randomUUID());
const ALL = ['analytics.view', 'analytics.sales', 'analytics.deliveries', 'analytics.costs', 'analytics.stock', 'private.prices', 'private.costs', 'products.view', 'partners.view', 'locations.view', 'drivers.view', 'vehicles.view', 'inventory.view', 'invoices.view', 'shipments.view', 'chain.view'];

describe('Ask Atlas (real database)', () => {
  let db: DataSource, s: AssistantService, lookups: LookupsService, T: string, rice: string, today: string, rights: Map<string, any>, modules: Set<string>;
  let seen: any;
  let connected = true, replies: unknown[] = [], asked: { prompt: string; system: string }[] = [];
  const repo = (e: any) => db.getRepository<any>(e);
  const user = (userId = AMAKA) => ({ userId, tenantId: T, email: 'a@b.ng' }) as any;
  const sold = (back: number, amount: number, more: object = {}) => repo(DayTotal).save({ tenantId: T, source: 'test', day: addDays(today, -back), kind: 'sales', branchId: LAGOS, productId: rice, count: 1, quantity: 5, amount, ...more });
  const run = async (name: string, args: object = {}, branchId?: string) => lookups.run(await lookups.asker(user(), branchId), name, args as any);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_assistant', [...WAYBILL_ENTITIES, Tenant, OrganisationSettings, Branch, DayTotal, TripFact, RoadSpeed, StockBalance, Location, Partner, Product, Driver, Vehicle, Shipment, SalesInvoice, AssistantQuestion, ...CASH_ENTITIES, ...HIRE_ENTITIES]);
    const t = await repo(Tenant).save({ name: 'Eze Foods', slug: 'eze-foods', country: 'NG' });
    T = t.id;
    await repo(OrganisationSettings).save({ tenantId: T, tradingName: 'Eze Foods', country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', language: 'en', settings: {} });
    await repo(Branch).save([{ id: LAGOS, tenantId: T, code: 'LAG', name: 'Lagos' }, { id: KANO, tenantId: T, code: 'KAN', name: 'Kano' }]);
    [rice] = (await repo(Product).save([{ tenantId: T, sku: 'RICE50', name: 'Rice 50 kg', unitCode: 'bag', createdBy: AMAKA }, { tenantId: T, sku: 'RICE25', name: 'Rice 25 kg', unitCode: 'bag', createdBy: AMAKA }])).map((p: any) => p.id);
    const analytics = new AnalyticsService(db);
    today = (await analytics.context(T, 'all', {})).today;
    lookups = new LookupsService(db, { getAccess: async () => rights } as any, { enabledModules: async () => modules } as any, analytics, new InsightsService(analytics), {} as any, {} as any, { summary: async (c: any, amounts: boolean) => { seen = { branches: c.branches, amounts }; return { amounts, now: { closed: 4, days: 6 }, templates: [{ name: 'Rice', closed: 4, days: 6.04, came: 400, missing: 5, share: 0.0125 }], steps: [], places: null }; } } as any,
      new CashService(db, {} as any, {} as any, {} as any, {} as any), new HiresService(db, {} as any, {} as any, {} as any, {} as any, {} as any), {} as any);
    const ai = { ask: async (_t: string, prompt: string, o: any) => { asked.push({ prompt, system: o.system }); if (!connected) throw new Error('NOT_CONNECTED'); const r = replies.shift(); if (r instanceof Error) throw r; return { text: typeof r === 'string' ? r : JSON.stringify(r) }; } };
    s = new AssistantService(repo(AssistantQuestion), lookups, ai as any, { resolve: async () => (connected ? { provider: 'anthropic' } : null) } as any, { record: jest.fn() } as any);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    for (const e of [DayTotal, AssistantQuestion, Shipment, SalesInvoice, StockBalance, ...CASH_ENTITIES, ...HIRE_ENTITIES]) await repo(e).createQueryBuilder().delete().execute();
    rights = new Map(ALL.map((k) => [k, 'all'] as [string, any]));
    modules = new Set(['reports', 'analytics', 'warnings', 'assistant', 'products', 'customers', 'orders', 'inventory', 'invoices', 'shipments', 'fleet', 'costs', 'locations']);
    connected = true; replies = []; asked = [];
    await sold(1, 1_250_000); await sold(400, 1);
  });

  it('looks up processes, only with the module, the right and the branches for it', async () => {
    expect(lookups.names(await lookups.asker(user()))).not.toContain('processes');
    modules.add('plans');
    rights.set('processes.view', [KANO]);
    const r = await run('processes');
    expect(seen).toEqual({ branches: [KANO], amounts: true });
    expect(r.rows).toEqual([['Rice', '4', '6 days', '400', '5', '1.3%']]);
    rights.delete('analytics.stock');
    expect((await run('processes')).headers).toEqual(['Template', 'Closed', 'Usually takes']);
    rights.delete('processes.view');
    expect(lookups.names(await lookups.asker(user()))).not.toContain('processes');
  });

  it('chooses, looks up, and puts into words; the AI never sees a figure before it chose', async () => {
    replies = [{ look: [{ name: 'figures', measures: ['orderValue', 'units'], product: 'Rice 50 kg' }] }, { answer: 'You sold ₦1.25 million of rice, 5 bags.' }];
    const r = await s.ask(user(), { question: 'How much rice did I sell?' });
    expect(r).toMatchObject({ answer: 'You sold ₦1.25 million of rice, 5 bags.', note: null, provider: expect.any(String), found: [{ title: 'Figures for Rice 50 kg', href: '/analytics' }] });
    expect(r.found[0].rows).toEqual(expect.arrayContaining([['Order value', '₦1,250,000', '₦0', 'new'], ['Units sold', '5', '0', 'new']]));
    expect(asked[0].system + asked[0].prompt).not.toMatch(/1,250,000|₦/);
    expect(asked[1].prompt).toContain('₦1,250,000');
  });

  it('a figure that is in no record: one more try, then only the tables', async () => {
    replies = [{ look: [{ name: 'figures' }] }, { answer: 'You sold ₦3 million.' }, { answer: 'You sold ₦1,250,000.' }];
    expect((await s.ask(user(), { question: 'Sales?' })).answer).toBe('You sold ₦1,250,000.');
    expect(asked[2].prompt).toContain('3 million');
    replies = [{ look: [{ name: 'figures' }] }, { answer: 'You sold ₦3 million.' }, { answer: 'You sold ₦4 million.' }];
    expect(await s.ask(user(), { question: 'Sales?' })).toMatchObject({ answer: null, provider: null, note: expect.stringContaining('left out'), found: [expect.objectContaining({ name: 'figures' })] });
  });

  it('only what the asker may see, whatever the AI asks for', async () => {
    rights = new Map([['analytics.view', 'all'], ['analytics.sales', 'all'], ['shipments.view', 'all']]);
    replies = [{ look: [{ name: 'owed' }, { name: 'constructor' }, { name: 'figures', measures: ['orderValue', 'orders', 'units'] }] }, { answer: 'I can only see units.' }];
    const r = await s.ask(user(), { question: 'Who owes us?' });
    expect(asked[0].system).not.toMatch(/"owed"|orderValue|unknownCost|"stock"/);
    expect(r.found.map((f) => f.title)).toEqual(['Not available', 'Not available', 'Figures']);
    expect(JSON.stringify(r.found)).not.toMatch(/1,250,000|Order value/);
    rights = new Map(ALL.map((k) => [k, 'all']));
    modules.delete('invoices');
    expect(lookups.names(await lookups.asker(user()))).not.toContain('owed');
    rights.set('analytics.view', [KANO]);
    expect((await run('figures', { measures: ['units'] })).rows).toEqual([['Units sold', '0', '0', 'same']]);
    expect((await run('figures', { measures: ['units'], branch: 'Lagos' })).rows[0][1]).toBe('0');
  });

  it('a name that could be two things is not guessed; dates that make no sense are the last 30 days', async () => {
    expect((await run('figures', { product: 'Rice' })).note).toMatch(/No single product.*Rice (50|25) kg/);
    expect((await run('figures', { customer: 'Nobody Ltd' })).note).toMatch(/There is no customer/);
    const usual = (await run('figures')).period;
    for (const x of [{ from: '2026-02-31' }, { from: 'yesterday', to: 5 }, { from: '1990-01-01' }, { from: today, to: addDays(today, -5) }]) expect((await run('figures', x)).period).toBe(usual);
  });

  it('every lookup that needs no other service answers, also with nothing in it', async () => {
    for (const name of ['figures', 'rank', 'stands_out', 'stock', 'runs_out', 'ahead', 'trips', 'on_the_road', 'owed']) {
      const f = await run(name);
      expect([name, f.name, f.rows.length > 0 || !!f.note]).toEqual([name, name, true]);
    }
    expect((await run('ahead')).note).toMatch(/Not enough data yet/);
    expect((await run('figures', { by: 'week' })).headers[0]).toBe('From');
    await repo(Shipment).save({ tenantId: T, number: 'SHP-1', branchId: LAGOS, sourceType: 'direct', receiverName: 'Mama Put', receiverPhone: '+2348031234567', destinationAddress: { line1: '1 Allen', city: 'Ikeja' }, expectedDeliveryTo: addDays(today, -2) });
    const road = await run('on_the_road');
    expect([road.rows[0].slice(0, 3), road.rows[0][4], road.note]).toEqual([['SHP-1', 'Mama Put', 'Ikeja'], 'yes', '1 in all, 1 late.']);
    expect(JSON.stringify(road)).not.toMatch(/803123|Allen/);
    expect((await run('on_the_road', {}, KANO)).rows).toEqual([]);
  });

  it('cash with drivers and vehicles given out: who, how much, how late, and only with the right to see it', async () => {
    expect(lookups.names(await lookups.asker(user()))).not.toEqual(expect.arrayContaining(['cash_held']));
    modules.add('cash').add('hires');
    rights.set('cash.view', 'all').set('hires.view', 'all');
    expect((await run('cash_held')).note).toMatch(/No driver holds cash/);
    expect((await run('given_out')).note).toBe('No vehicle is given out.');
    const musa = await repo(Driver).save({ tenantId: T, branchId: LAGOS, code: 'D-9', fullName: 'Musa Bello', licenceNumber: 'LAG-000009', licenceExpiresAt: '2030-01-01', phone: '+2348030000009' });
    const bike = await repo(Vehicle).save({ tenantId: T, branchId: LAGOS, code: 'V-9', registrationNumber: 'LSR-9-XA', type: 'motorbike' });
    await repo(CashCollection).save({ tenantId: T, shipmentId: LAGOS, branchId: LAGOS, driverId: musa.id, currency: 'NGN', expected: 9000, collected: 9000, method: 'cash', feeFrom: 'goods', feeKept: 1500, forClient: 7500 });
    expect((await run('cash_held')).rows).toEqual([['Musa Bello', 'holds it', '₦9,000', '', expect.any(String)]]);
    const h = await repo(VehicleHire).save({ tenantId: T, number: 'HIR-00001', branchId: LAGOS, vehicleId: bike.id, driverId: musa.id, every: 'week', amount: 15000, currency: 'NGN', startsOn: addDays(today, -7), firstDueOn: addDays(today, -3), createdBy: AMAKA });
    await repo(HireCharge).save({ tenantId: T, hireId: h.id, n: 0, dueOn: addDays(today, -3), amount: 15000, paid: 5000 });
    const out = await run('given_out');
    expect([out.rows[0].slice(0, 5), out.note]).toEqual([['Musa Bello', 'LSR-9-XA', '₦15,000 a week', '₦10,000', '₦10,000'], '1 out now. ₦10,000 owed in all, ₦10,000 of it late.']);
    expect(JSON.stringify([await run('cash_held'), out])).not.toMatch(/80300/);
    expect((await run('given_out', {}, KANO)).rows).toEqual([]);
    rights.delete('private.prices');
    expect(lookups.names(await lookups.asker(user())).filter((n) => ['cash_held', 'given_out'].includes(n))).toEqual([]);
  });

  it('"How was today?" and what was earned, also for a business that makes no invoices', async () => {
    modules.delete('invoices');
    await repo(Product).update(rice, { costPrice: 200000 });
    await sold(0, 1250000);
    expect((await s.start(user())).ready[0]).toEqual({ key: 'day', text: 'How was today?' });
    replies = [{ answer: 'You sold ₦1,250,000 and kept ₦250,000.' }];
    const r = await s.ask(user(), { ready: 'day' });
    expect(r).toMatchObject({ answer: 'You sold ₦1,250,000 and kept ₦250,000.', found: [{ name: 'figures' }, { name: 'on_the_road' }, { name: 'stands_out' }] });
    replies = [{ answer: 'You kept ₦250,000.' }];
    expect(JSON.stringify((await s.ask(user(), { ready: 'earned' })).found)).toContain('Profit on orders');
    expect((await run('rank', { of: 'products', sort: 'profit' })).headers[1]).toBe('Profit on orders');
    modules.add('invoices');
    expect(JSON.stringify(await run('figures'))).not.toContain('Profit on orders');
    await repo(Product).update(rice, { costPrice: null });
  });

  it('without an AI: ready questions give the tables, others are refused; an AI that fails costs only the words', async () => {
    connected = false;
    expect(await s.start(user())).toMatchObject({ ai: null, ready: expect.arrayContaining([{ key: 'today', text: expect.any(String) }]) });
    expect(await s.ask(user(), { ready: 'late' })).toMatchObject({ question: 'What is late right now?', answer: null, provider: null, found: [{ name: 'on_the_road' }] });
    await expect(s.ask(user(), { question: 'Sales?' })).rejects.toThrow('NOT_CONNECTED');
    connected = true; replies = [new Error('busy')];
    expect(await s.ask(user(), { ready: 'late' })).toMatchObject({ answer: null, note: expect.stringContaining('did not answer'), found: [{ name: 'on_the_road' }] });
    rights = new Map([['analytics.view', 'all']]);
    await expect(s.ask(user(), { ready: 'owed' })).rejects.toMatchObject({ response: { code: 'QUESTION_NOT_FOUND' } });
  });

  it('answers that are not JSON, nothing to look up, and orders written in the question', async () => {
    replies = ['I would rather chat.'];
    expect(await s.ask(user(), { question: 'Hello' })).toMatchObject({ answer: null, found: [], note: expect.stringContaining('could not match') });
    replies = [{ say: 'I can answer questions about your business.' }];
    expect((await s.ask(user(), { question: 'Tell me a joke' })).answer).toBe('I can answer questions about your business.');
    replies = [{ say: 'You sold 900 bags.' }];
    expect((await s.ask(user(), { question: 'How many bags?' })).answer).toBeNull(); // a figure without a lookup
    replies = [{ look: [null, 5, { name: 7 }, ...Array(9).fill({ name: 'figures' })] }, 'x', { answer: '' }];
    expect(await s.ask(user(), { question: 'Everything' })).toMatchObject({ answer: null, found: { length: 4 } });
  });

  it('follows on from what was said, for the same person only, and hides answers once a right is gone', async () => {
    replies = [{ look: [{ name: 'figures' }] }, { answer: 'It was ₦1,250,000.' }];
    const first = await s.ask(user(), { question: 'Sales last month?' });
    replies = [{ say: 'Yes.' }];
    const second = await s.ask(user(), { question: 'And before?', chatId: first.chatId });
    expect([second.chatId === first.chatId, asked[2].prompt]).toEqual([true, expect.stringContaining('It was ₦1,250,000.')]);
    replies = [{ say: 'Yes.' }];
    const other = await s.ask(user(TUNDE), { question: 'And?', chatId: first.chatId });
    expect([other.chatId === first.chatId, asked[3].prompt]).toEqual([false, expect.not.stringContaining('1,250,000')]);
    expect([(await s.mine(user())).length, (await s.mine(user(TUNDE))).length]).toEqual([2, 1]);
    await expect(s.helpful(user(TUNDE), first.id, true)).rejects.toMatchObject({ response: { code: 'QUESTION_NOT_FOUND' } });
    await s.helpful(user(), first.id, false);
    expect((await s.mine(user(), first.chatId)).at(-1)).toMatchObject({ id: first.id, helpful: false });
    rights.delete('private.prices');
    expect(await s.mine(user())).toEqual([]);
    await s.forget(user());
    expect(await repo(AssistantQuestion).count()).toBe(1);
  });

  it('a limit for one day per business; old questions go', async () => {
    await db.query(`INSERT INTO assistant_questions (tenant_id, user_id, chat_id, question) SELECT $1, $2, $2, 'x' FROM generate_series(1, 300)`, [T, AMAKA]);
    await expect(s.ask(user(), { question: 'One more' })).rejects.toMatchObject({ status: 429 });
    expect((await s.ask(user(), { ready: 'late' })).provider).toBeNull();
    expect(asked).toEqual([]);
    await db.query(`UPDATE assistant_questions SET created_at = now() - interval '91 days'`);
    await s.tidy();
    expect(await repo(AssistantQuestion).count()).toBe(0);
  });
});
