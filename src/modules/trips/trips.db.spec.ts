/** Safety check, seal, trip money, fuel, waiting, profit, score and loads for the way back, against a real Postgres database (atlas_test_trips, emptied on every run). */
import { SalesInvoice, SalesInvoiceLine } from '../invoices/invoice.entity';
import { createHash } from 'crypto';
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { CostType, DeliveryCost } from '../costs/cost.entity';
import { CostsService } from '../costs/costs.service';
import { FACT_SOURCES } from '../facts/facts.sources';
import { DeliveryLink } from '../pod/pod.entity';
import { ROAD_ENTITIES } from '../road/road.entity';
import { Route } from '../routes/route.entity';
import { DEFAULT_OPERATIONAL_SETTINGS } from '../settings/entities/organisation-settings.entity';
import { Shipment, ShipmentLine } from '../shipments/shipment.entity';
import { TripFact } from '../facts/facts.entity';
import { ServiceRecord, Vehicle } from '../vehicles/entities/vehicle.entity';
import { RULES } from '../warnings/rules';
import { judgeFuel } from './fuel';
import { assertMayLeave, openSeal, openTheSeal } from './leave';
import { scoreOf, TripInsightsService } from './trip-insights.service';
import { HIRE_ENTITIES, VehicleHire } from '../hires/hire.entity';
import { TRIP_ENTITIES, TripMoney } from './trip.entity';
import { TripsService } from './trips.service';

jest.setTimeout(60_000);
const id = (n: number) => `00000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, '0')}`;
const T = id(0xaa), OTHER = id(0xab), LAG = id(0xb1), ABJ = id(0xb2), D = id(0xe2);
const ada: any = { userId: id(0xa1), tenantId: T }, bola: any = { userId: id(0xa4), tenantId: T }, kemi: any = { userId: id(0xa5), tenantId: T }, owner = id(0xa3);
const ago = (m: number) => new Date(Date.now() - m * 60_000);
const refused = async (p: Promise<unknown>, code: string) => expect(await p.then(() => null, (e) => e.getResponse())).toMatchObject({ code });
let shots = 0;
const picture = (x: string = `photo ${++shots}`) => { const buffer = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(x)]); return { buffer, size: buffer.length }; };

describe('Trips (real database)', () => {
  let db: DataSource, trips: TripsService, insights: TripInsightsService, truck: Vehicle, n = 0, fuelType = '', toll = '';
  let ops = { ...DEFAULT_OPERATIONAL_SETTINGS }, held: Record<string, Record<string, any>> = {}, on = new Set<string>();
  const told: { to: string[]; title: string; detail: string }[] = [];

  beforeAll(async () => {
    db = await openTestDb('atlas_test_trips', [SalesInvoice, SalesInvoiceLine, ...TRIP_ENTITIES, ...ROAD_ENTITIES, ...HIRE_ENTITIES, Shipment, ShipmentLine, Route, DeliveryLink, DeliveryCost, CostType, TripFact, Vehicle, ServiceRecord]);
    await db.query(`DROP TABLE IF EXISTS users, roles, role_assignments, locations, drivers, products, orders, organisation_settings CASCADE`);
    await db.query(`CREATE TABLE users (id uuid, tenant_id uuid, full_name text, status text)`);
    await db.query(`CREATE TABLE roles (id uuid, is_system boolean, permissions jsonb)`);
    await db.query(`CREATE TABLE role_assignments (user_id uuid, tenant_id uuid, role_id uuid, scope_type text, branch_ids uuid[])`);
    await db.query(`CREATE TABLE locations (id uuid, tenant_id uuid, name text, latitude numeric, longitude numeric)`);
    await db.query(`CREATE TABLE drivers (id uuid, tenant_id uuid, branch_id uuid, full_name text)`);
    await db.query(`CREATE TABLE products (id uuid, tenant_id uuid, weight_kg numeric)`);
    await db.query(`CREATE TABLE orders (id uuid, customer_partner_id uuid)`);
    await db.query(`CREATE TABLE organisation_settings (tenant_id uuid, settings jsonb, timezone text)`);
    await db.query(`INSERT INTO organisation_settings VALUES ($1, '{"approvals":"all"}', 'Africa/Lagos')`, [T]);
    await db.query(`INSERT INTO users VALUES ($1,$5,'Ada Eze','active'), ($2,$5,'Bola Ade','active'), ($3,$5,'Ngozi Obi','active'), ($4,$5,'Kemi Ojo','active')`, [ada.userId, bola.userId, owner, kemi.userId, T]);
    await db.query(`INSERT INTO roles VALUES ($1,true,'[]'), ($2,false,'["trips.money"]')`, [id(0xc1), id(0xc2)]);
    await db.query(`INSERT INTO role_assignments VALUES ($1,$4,$5,'tenant',NULL), ($2,$4,$6,'branches',$7), ($3,$4,$6,'branches',$7)`, [owner, ada.userId, bola.userId, T, id(0xc1), id(0xc2), [LAG]]);
    await db.query(`INSERT INTO drivers VALUES ($1,$2,$3,'Musa Bello')`, [D, T, LAG]);
    const settings: any = { getOperational: async () => ops, getOrganisation: async () => ({ currency: 'NGN', tradingName: 'Eze Foods' }), isModuleEnabled: async (_: string, m: string) => on.has(m) };
    const access: any = { getAccess: async (_: string, u: string) => new Map(Object.entries(held[u] ?? {})) };
    const audit: any = { record: async () => undefined };
    const costs = new CostsService(db, db.getRepository(DeliveryCost), db.getRepository(CostType), null as any, settings, audit);
    trips = new TripsService(db, access, settings, costs, { tell: async (_: string, to: string[], w: any) => void told.push({ to: [...new Set(to)].sort(), ...w }) } as any, audit);
    insights = new TripInsightsService(db, { get: async () => ({}) } as any, { get: async (_: string, i: string) => db.getRepository(Vehicle).findOneByOrFail({ id: i }) } as any, settings);
    const types = await costs.listTypes(T);
    fuelType = types.find((t) => t.name === 'Fuel')!.id;
    toll = types.find((t) => t.name === 'Tolls and levies')!.id;
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    told.length = 0;
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS };
    on = new Set(['costs', 'shipments']);
    const all = Object.fromEntries(['shipments.view', 'shipments.dispatch', 'shipments.manage', 'costs.view', 'trips.money', 'trips.release', 'private.prices'].map((k) => [k, 'all']));
    held = { [ada.userId]: all, [bola.userId]: all, [kemi.userId]: { 'shipments.view': [LAG] } };
    await db.query('TRUNCATE shipments, shipment_lines, routes, delivery_links, delivery_costs, trip_checks, trip_seals, trip_readings, trip_money, trip_photos, trip_facts, road_events, vehicles, vehicle_service_records');
    truck = await db.getRepository(Vehicle).save({ tenantId: T, branchId: LAG, code: 'VEH-1', registrationNumber: 'KJA-1', type: 'truck', odometerKm: 1000, kmPerLitre: 4 } as any);
  });

  const load = (extra: object = {}): Promise<Shipment> => db.getRepository(Shipment).save({ tenantId: T, number: `SHP-${++n}`, branchId: LAG, sourceType: 'direct', status: 'assigned', provision: 'internal', vehicleId: truck.id, driverId: D, receiverName: 'Kemi Stores', ...extra } as any);
  const answers = (bad: string[] = []) => ops.safetyItems.map((i) => ({ name: i.name, ok: !bad.includes(i.name) }));
  const photo = async (s: Shipment, by: string | null, what?: string) => (await trips.addPhoto(s, picture(what), by)).id;
  const link = async (s: Shipment, token: string, extra: object = {}) => db.getRepository(DeliveryLink).save({ tenantId: T, shipmentId: s.id, role: 'driver', tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt: ago(-600), ...extra } as any);
  const view = (s: Shipment, who = ada) => trips.view(who, s.id, 'all');
  const leaves = (s: Shipment) => assertMayLeave(db.manager, s, ops);
  const costsOf = async (s: Shipment) => (await db.query('SELECT coalesce(sum(amount), 0)::float8 AS n FROM delivery_costs WHERE shipment_id = $1', [s.id]))[0].n;

  describe('the safety check', () => {
    beforeEach(() => { ops.safetyCheck = true; });

    it('holds the vehicle until it is done, and says what is wrong when it failed', async () => {
      const s = await load();
      await refused(leaves(s), 'SAFETY_CHECK_FIRST');
      await refused(trips.check(s, { items: answers().slice(1) }, null), 'CHECK_INCOMPLETE');
      expect(await trips.check(s, { items: answers(['Brakes', 'Goods tied and covered']), note: 'Pedal is soft' }, null)).toEqual({ passed: false, failed: 'brakes' });
      await refused(leaves(s), 'SAFETY_CHECK_FAILED');
      expect(await db.query(`SELECT note FROM road_events WHERE kind = 'check_failed' AND ended_at IS NULL`)).toEqual([{ note: 'Not right: brakes. Pedal is soft' }]);
      // Repaired and checked again.
      await trips.check(s, { items: answers(), km: 1200 }, null);
      await leaves(s);
      expect(await db.query(`SELECT 1 FROM road_events WHERE ended_at IS NULL`)).toEqual([]);
      expect((await db.getRepository(Vehicle).findOneByOrFail({ id: truck.id })).odometerKm).toBe(1200);
    });

    it('something that need not be right does not hold it, and a check counts for all this vehicle carries today, not for days', async () => {
      const a = await load(), b = await load(), other = await load({ vehicleId: null, provision: 'external', truckPlate: 'ABC-1' });
      await trips.check(a, { items: answers(['Spare tyre, jack and triangle']) }, ada.userId);
      await leaves(a);
      await leaves(b);
      await refused(leaves(other), 'SAFETY_CHECK_FIRST');
      await db.query(`UPDATE trip_checks SET created_at = now() - interval '13 hours'`);
      await refused(leaves(a), 'SAFETY_CHECK_FIRST');
      // A courier that collects parcels looks after its own van.
      await leaves(await load({ vehicleId: null, provision: 'external', providerName: 'GIG Logistics' }));
      ops.safetyCheck = false;
      await leaves(a);
    });

    it('lets somebody with the right let it go with a reason, and tells the owners', async () => {
      const s = await load();
      await refused(trips.release(ada, s, 'Safe enough'), 'NOTHING_FAILED');
      await trips.check(s, { items: answers(['Tyres']) }, null);
      expect((await view(s)).you).toMatchObject({ check: true, release: true });
      expect((await view(s, kemi)).you).toMatchObject({ check: false, release: false, money: false, price: false });
      await trips.release(ada, s, 'The mechanic looked at it');
      await leaves(s);
      expect(told).toEqual([expect.objectContaining({ to: [owner], detail: expect.stringContaining('Not right: tyres. Ada Eze let it go') })]);
      await refused(trips.check({ ...s, status: 'dispatched' } as any, { items: answers() }, null), 'ALREADY_LEFT');
    });
  });

  it('a seal: needed before it leaves, read by the receiver, and a different or broken one is told without stopping the delivery', async () => {
    ops.sealTrucks = true;
    const s = await load();
    await refused(leaves(s), 'SEAL_FIRST');
    await refused(trips.seal(s, { number: 'NG 448812', photoId: await photo(s, ada.userId) }, null), 'PHOTO_NOT_FOUND');
    await trips.seal(s, { number: 'NG 448812', photoId: await photo(s, null) }, null);
    await leaves(s);
    await refused(trips.seal(s, { number: 'NG 1', photoId: await photo(s, null) }, null), 'SEAL_ON_ALREADY');
    await refused(db.transaction((m) => openTheSeal(m, s, {})), 'SEAL_CHECK_FIRST');
    await db.transaction((m) => openTheSeal(m, s, { sealNumber: 'ng-448812' }));
    expect(await openSeal(db.manager, s)).toBeNull();
    expect(await db.query(`SELECT 1 FROM road_events`)).toEqual([]);
    // Sealed again for the next stop, and that one was changed on the way.
    await trips.seal(s, { number: 'NG 2', photoId: await photo(s, null) }, null);
    await db.transaction((m) => openTheSeal(m, s, { sealNumber: 'NG 3' }));
    expect(await db.query(`SELECT kind, note FROM road_events`)).toEqual([{ kind: 'seal_broken', note: 'It left with seal NG 2 and arrived with NG 3.' }]);
    expect((await view(s)).seals!.list.map((x: any) => x.whole)).toEqual([true, false]);
    await db.transaction((m) => openTheSeal(m, s, {})); // nothing sealed: nothing to ask
  });

  describe('trip money', () => {
    const receipt = async (s: Shipment, by: string | null, amount: number, extra: object = {}, what?: string) => {
      await trips.spent(s, { amount, costTypeId: toll, photoId: await photo(s, by, what), ...extra } as any, by);
      return (await db.getRepository(TripMoney).find({ where: { kind: 'spent' }, order: { createdAt: 'DESC' } }))[0].id;
    };

    it('given, received, spent with a receipt somebody checks, and the rest back', async () => {
      const s = await load({ status: 'in_transit', dispatchedAt: ago(100) });
      await trips.give(ada, s, { kind: 'given', amount: 50_000 });
      const [g] = await db.getRepository(TripMoney).find();
      await trips.received(s, g.id);
      await refused(trips.received(s, g.id), 'TRIP_MONEY_NOT_FOUND');
      const a = await receipt(s, null, 12_000);
      expect(told.at(-1)).toMatchObject({ to: [ada.userId], title: expect.stringContaining('12,000') });
      expect((await view(s)).money).toMatchObject({ given: 50_000, waiting: 12_000, spent: 0, left: 38_000 });
      expect(await costsOf(s)).toBe(0);
      await trips.decide(bola, s, a, { ok: true });
      await refused(trips.decide(ada, s, a, { ok: true }), 'ALREADY_DECIDED');
      expect(await costsOf(s)).toBe(12_000);
      const b = await receipt(s, null, 9_000);
      await refused(trips.decide(ada, s, b, { ok: false }), 'NOTE_NEEDED');
      await trips.decide(ada, s, b, { ok: false, note: 'The picture is of another day' });
      await refused(trips.give(ada, s, { kind: 'back', amount: 40_000 }), 'MORE_THAN_LEFT');
      await trips.give(ada, s, { kind: 'back', amount: 38_000 });
      expect((await view(s)).money).toMatchObject({ given: 50_000, spent: 12_000, back: 38_000, waiting: 0, left: 0 });
      expect((await view(s, kemi)).money).toBeNull();
      on.delete('costs');
      expect((await view(s)).money).toBeNull();
    });

    it('nobody checks their own receipt while somebody else could, the same picture never pays twice, and fuel needs litres', async () => {
      const s = await load(), other = await load();
      const a = await receipt(s, ada.userId, 5_000, {}, 'the same receipt');
      await refused(trips.decide(ada, s, a, { ok: true }), 'NOT_YOUR_OWN');
      await refused(photo(other, null, 'the same receipt'), 'PHOTO_USED');
      await trips.decide(bola, s, a, { ok: false, note: 'Not readable' });
      await receipt(other, null, 5_000, {}, 'the same receipt'); // refused before, so it may come again
      await refused(trips.spent(s, { amount: 100, costTypeId: toll } as any, null), 'PHOTO_NEEDED');
      await refused(trips.spent(s, { amount: 100, costTypeId: fuelType, photoId: await photo(s, null) } as any, null), 'LITRES_NEEDED');
      await refused(trips.spent(s, { amount: 100, costTypeId: id(1), photoId: await photo(s, null) } as any, null), 'COST_TYPE_NOT_FOUND');
      await refused(trips.addPhoto(s, { buffer: Buffer.from('<svg/>'), size: 6 }, null), 'PHOTO_INVALID');
      // Two phones at once with one picture.
      const twice = [await photo(s, null, 'raced'), await photo(other, null, 'raced')];
      const done = await Promise.allSettled([trips.spent(s, { amount: 1, costTypeId: toll, photoId: twice[0] } as any, null), trips.spent(other, { amount: 1, costTypeId: toll, photoId: twice[1] } as any, null)]);
      expect(done.map((d) => d.status).sort()).toEqual(['fulfilled', 'rejected']);
    });

    it('in a small team what the office writes down counts at once; what a driver sends is still looked at', async () => {
      await db.query(`UPDATE organisation_settings SET settings = '{"approvals":"important"}'`);
      const s = await load();
      await receipt(s, bola.userId, 5_000);
      expect(await costsOf(s)).toBe(5_000);
      await receipt(s, null, 3_000, {}, 'from the road');
      expect(await costsOf(s)).toBe(5_000);
      await db.query(`UPDATE organisation_settings SET settings = '{"approvals":"all"}'`);
    });

    it('a mistake is undone with its costs, and only here', async () => {
      const s = await load(), a = await receipt(s, null, 7_000);
      await trips.decide(ada, s, a, { ok: true });
      const costs = new CostsService(db, db.getRepository(DeliveryCost), db.getRepository(CostType), { get: async () => s } as any, null as any, { record: async () => undefined } as any);
      const [c] = await db.getRepository(DeliveryCost).find();
      await refused(costs.reverse(ada, s.id, c.id, 'Wrong', 'all'), 'UNDO_ON_TRIP');
      await trips.undo(ada, s, a, 'Counted twice');
      expect(await costsOf(s)).toBe(0);
      await refused(trips.undo(ada, s, a, 'Again'), 'ALREADY_DECIDED');
      expect((await view(s)).money).toMatchObject({ spent: 0, left: 0 });
    });

    it('one route is one trip: its money shows on each delivery and the costs are shared to the kobo', async () => {
      const route = id(0x71), extra = { routeId: route };
      const before = await load();
      await trips.give(ada, before, { kind: 'given', amount: 1_000 });
      await db.getRepository(Shipment).update(before.id, { routeId: route, routeStop: 1 } as any);
      const [b, c, gone] = [await load({ ...extra, routeStop: 2 }), await load({ ...extra, routeStop: 3 }), await load({ ...extra, status: 'cancelled' })];
      expect((await view(b)).money).toMatchObject({ given: 1_000 });
      const a = await receipt(b, null, 100);
      await trips.decide(ada, c, a, { ok: true });
      const first = await trips.find(T, before.id);
      expect([await costsOf(first), await costsOf(b), await costsOf(c), await costsOf(gone)]).toEqual([33.34, 33.33, 33.33, 0]);
      expect((await view(first)).money).toMatchObject({ given: 1_000, spent: 100, left: 900 });
      expect((await view(await load())).money).toMatchObject({ given: 0, entries: [] });
    });
  });

  it("the driver's link: their part only, open for receipts after the delivery, and closed when it was replaced", async () => {
    ops.safetyCheck = ops.sealTrucks = true;
    const s = await load({ charge: 90_000 });
    await link(s, 'musa-link');
    await trips.give(ada, s, { kind: 'given', amount: 20_000 });
    const seen = await trips.forDriver('musa-link');
    expect(seen).toMatchObject({ before: true, check: { done: false }, seal: { number: null }, money: { given: 20_000 } });
    expect(JSON.stringify(seen)).not.toMatch(/90000|charge|profit/);
    await refused(trips.forDriver('another'), 'LINK_INVALID');
    await db.getRepository(Shipment).update(s.id, { status: 'delivered', deliveredAt: ago(60) } as any);
    await db.query(`UPDATE delivery_links SET used_at = now() - interval '1 hour'`);
    expect(await trips.forDriver('musa-link')).toMatchObject({ ended: true, check: null, seal: null });
    await db.query(`UPDATE delivery_links SET used_at = now() - interval '5 hours'`); // a newer link took its place before the delivery
    await refused(trips.forDriver('musa-link'), 'LINK_INVALID');
    await db.getRepository(Shipment).update(s.id, { deliveredAt: ago(4 * 1440) } as any);
    await db.query(`UPDATE delivery_links SET used_at = now() - interval '4 days'`);
    await refused(trips.forDriver('musa-link'), 'LINK_INVALID');
  });

  /** A finished trip with a distance and fuel. */
  const fuelled = async (km: number, litres: number, extra: object = {}) => {
    const s = await load({ status: 'delivered', dispatchedAt: ago(600), deliveredAt: ago(300), ...extra });
    const [v] = await db.query('SELECT odometer_km AS km FROM vehicles WHERE id = $1', [truck.id]);
    await trips.reading(s, { kind: 'start', km: v.km }, null);
    await trips.reading(s, { kind: 'end', km: v.km + km }, null);
    await trips.spent(s, { amount: litres * 1000, litres, costTypeId: fuelType, photoId: await photo(s, null) } as any, null);
    const [m] = await db.getRepository(TripMoney).find({ where: { shipmentId: s.id, kind: 'spent' } });
    await trips.decide(ada, s, m.id, { ok: true });
    return s;
  };

  it('fuel against the distance: by the figure of the vehicle, or what it did before, or it says what is missing', async () => {
    const fine = await fuelled(400, 105), high = await fuelled(400, 180);
    expect((await view(fine)).fuel).toMatchObject({ km: 400, kmFrom: 'odometer', expected: 100, litres: 105, verdict: 'fine' });
    expect((await view(high)).fuel).toMatchObject({ expected: 100, litres: 180, verdict: 'high' });
    await db.query('UPDATE vehicles SET km_per_litre = NULL');
    expect((await view(high)).fuel).toMatchObject({ perLitre: null, verdict: 'unknown', missing: ['perLitre'] });
    await fuelled(400, 100);
    await fuelled(400, 95);
    expect((await view(high)).fuel).toMatchObject({ perLitre: 4, perLitreFrom: 'learned', verdict: 'high' });
    await refused(trips.reading(high, { kind: 'end', km: 5 }, null), 'ODOMETER_LESS');
    await refused(trips.reading(high, { kind: 'end', km: 99_999 }, null), 'ODOMETER_FAR');
    expect(judgeFuel({ litres: 12, km: 40, kmFrom: 'odometer', typed: 5, learned: null, extraPercent: 25 }).verdict).toBe('fine'); // only a few litres
  });

  it('waiting at the customer is free for a while, then has a price somebody accepts; profit needs a price', async () => {
    Object.assign(ops, { freeWaitMinutes: 60, waitPrice: 4_000 });
    const s = await load({ status: 'delivered', dispatchedAt: ago(500), deliveredAt: ago(10) });
    await db.query(`INSERT INTO road_events (tenant_id, shipment_id, kind, place_id, place_kind, place, started_at, ended_at) VALUES ($1,$2,'visit',$3,'customer','Kemi Stores',$4,$5), ($1,$2,'visit',$6,'warehouse','Ikeja',$4,$5)`, [T, s.id, id(9), ago(160), ago(10), id(8)]);
    expect((await view(s)).waiting).toMatchObject({ minutes: 150, over: 90, suggested: 6_000 });
    await db.getRepository(DeliveryCost).save({ tenantId: T, shipmentId: s.id, costTypeId: toll, amount: 30_000, currency: 'NGN', costDate: '2026-12-20' });
    expect((await view(s)).result).toMatchObject({ earned: null, profit: null, cost: 30_000, unpriced: 1 });
    await trips.price(ada, s, { charge: 100_000, waitingCharge: 6_000 });
    expect((await view(s)).result).toMatchObject({ earned: 106_000, profit: 76_000 });
    held[bola.userId] = { ...held[bola.userId], 'private.prices': undefined } as any;
    const blind = await view(s, bola);
    expect([blind.result, blind.charge, blind.waiting!.suggested, blind.waiting!.price]).toEqual([null, null, null, null]);
    await refused(trips.price(ada, { ...s, sourceType: 'transfer' } as any, { charge: 1 }), 'NO_CUSTOMER');

    const facts = async (key: string) => (await db.query(`SELECT kind, count, quantity::float8 AS quantity, amount::float8 AS amount FROM (${FACT_SOURCES.find((x) => x.key === key)!.rows}) x WHERE kind IS NOT NULL ORDER BY 1`));
    expect(await facts('charges')).toEqual([{ kind: 'delivery.charge', count: 1, quantity: 0, amount: 100_000 }, { kind: 'delivery.cost', count: 1, quantity: 0, amount: 30_000 }, { kind: 'delivery.waiting', count: 1, quantity: 0, amount: 6_000 }]);
    expect(await facts('waits')).toEqual([{ kind: 'wait', count: 1, quantity: expect.closeTo(150, 1), amount: 0 }]);
    const v = await insights.vehicle(ada, truck.id, 30, 'all', { prices: true, servicing: true });
    expect(v).toMatchObject({ trips: 1, earned: 106_000, cost: 30_000, servicing: 0, left: 76_000 });
    expect(await insights.vehicle(ada, truck.id, 30, 'all', { prices: false, servicing: true })).toMatchObject({ earned: null, left: null, cost: 30_000 });
    // Given out as well: what is owed for it counts, what was let off doesn't.
    on.add('hires');
    const h = await db.getRepository(VehicleHire).save({ tenantId: T, number: 'HIR-1', branchId: truck.branchId, vehicleId: truck.id, customerPartnerId: truck.id, every: 'week', amount: 25_000, currency: 'NGN', startsOn: '2020-01-01', firstDueOn: '2020-01-01', createdBy: ada.userId } as any);
    const day = (n: number, more: object = {}) => db.query(`INSERT INTO hire_charges (tenant_id, hire_id, n, due_on, amount, paid, status) VALUES ($1, $2, $3, current_date - $4::int, 25000, 5000, $5)`, [T, h.id, n, 40 - n * 7, (more as any).status ?? 'open']);
    for (const n of [0, 2, 3]) await day(n, n === 3 ? { status: 'let_off' } : {});
    expect(await insights.vehicle(ada, truck.id, 30, 'all', { prices: true, servicing: true })).toMatchObject({ earned: 106_000, given: 30_000, left: 106_000 });
    expect(await insights.vehicle(ada, truck.id, 30, 'all', { prices: false, servicing: true })).toMatchObject({ given: null, left: null });
    on.delete('hires');
  });

  it('early warnings: fuel that keeps being too much, and trip money still open days after the trip', async () => {
    const rule = (i: number) => RULES[RULES.length - i];
    const ask = async (i: number) => (await db.query(rule(i).sql, [T, new Date().toISOString().slice(0, 10), 'Africa/Lagos'])).map((r: any) => rule(i).hit(r, { cash: (x) => `₦${x}`, num: String }));
    await fuelled(400, 180);
    await fuelled(400, 170);
    expect(await ask(2)).toEqual([]);
    await fuelled(400, 175);
    expect(await ask(2)).toEqual([expect.objectContaining({ key: `fuel:${truck.id}`, why: expect.stringContaining('525 litres on 3 trips') })]);
    await db.query('TRUNCATE trip_money');
    const s = await load({ status: 'delivered', deliveredAt: ago(6 * 1440) });
    await trips.give(ada, s, { kind: 'given', amount: 10_000 });
    expect(await ask(1)).toEqual([expect.objectContaining({ title: `₦10000 of trip money for ${s.number} is still open.`, href: `/shipments/${s.id}` })]);
    await trips.give(ada, s, { kind: 'back', amount: 10_000 });
    expect(await ask(1)).toEqual([]);
  });

  it("a driver's score leaves out what it knows too little about, and says nothing after a few trips", async () => {
    expect(scoreOf([{ key: 'on_time', good: 4, of: 4 }], 4)).toMatchObject({ score: null });
    for (let i = 0; i < 6; i++) await load({ status: i ? 'delivered' : 'delivery_failed', dispatchedAt: ago(9000), deliveredAt: i ? ago(8000) : null, onTime: i ? i > 1 : null });
    const r = await insights.score(T, D, 'all');
    expect(r).toMatchObject({ trips: 6, parts: expect.arrayContaining([expect.objectContaining({ key: 'on_time', good: 4, of: 5, percent: 80 }), expect.objectContaining({ key: 'delivered', good: 5, of: 6, percent: 83 }), expect.objectContaining({ key: 'answers', of: 0, percent: null })]) });
    expect(r.score).toBe(Math.round((80 * 35 + 83 * 25) / 60));
  });

  it('loads for the way back: near, on the way home, light enough and in a branch this person may plan for', async () => {
    const at = (latitude: number, longitude: number, line1 = 'x') => ({ line1, latitude, longitude });
    // Lagos to Ibadan.
    const s = await load({ status: 'in_transit', pickupAddress: at(6.5, 3.35), destinationAddress: at(7.4, 3.9) });
    const waiting = (extra: object) => load({ status: 'draft', vehicleId: null, driverId: null, provision: null, ...extra });
    const good = await waiting({ pickupAddress: at(7.35, 3.95, 'Ibadan market'), destinationAddress: at(6.6, 3.35) });
    await waiting({ pickupAddress: at(7.35, 3.95), destinationAddress: at(9.0, 7.4) }); // on to Abuja
    await waiting({ pickupAddress: at(6.5, 3.3), destinationAddress: at(6.6, 3.35) }); // starts at home
    await waiting({ pickupAddress: at(7.35, 3.95), destinationAddress: at(6.6, 3.35), branchId: ABJ });
    await waiting({ destinationAddress: { line1: 'No pin' } });
    const heavy = await waiting({ pickupAddress: at(7.35, 3.95), destinationAddress: at(6.6, 3.35) });
    await db.query(`INSERT INTO products VALUES ($1,$2,1000)`, [id(0x51), T]);
    await db.getRepository(ShipmentLine).save({ tenantId: T, shipmentId: heavy.id, lineNumber: 1, productId: id(0x51), quantityPlanned: 20, batches: [] } as any);
    await db.query(`UPDATE vehicles SET capacity = 10, capacity_unit = 'tonnes'`);
    const r: any = await insights.back(s, [LAG]);
    expect(r.data.map((x: any) => x.id)).toEqual([good.id]);
    expect(r.data[0]).toMatchObject({ from: 'Ibadan market' });
    expect(r.data[0].savedKm).toBeGreaterThan(100);
    expect(await insights.back({ ...s, vehicleId: null } as any, 'all')).toMatchObject({ data: [], why: 'own_vehicle' });
  });

  it('keeps to its own business', async () => {
    const s = await load();
    await trips.give(ada, s, { kind: 'given', amount: 5 });
    await refused(trips.find(OTHER, s.id), 'SHIPMENT_NOT_FOUND');
    await refused(trips.find(T, s.id, [ABJ]), 'SHIPMENT_NOT_FOUND');
  });
});
