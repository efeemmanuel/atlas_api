/** Waybills, checkpoints, border papers and two people counting, against a real Postgres database (atlas_test_waybills, emptied on every run). */
import { createHash } from 'crypto';
import { DataSource } from 'typeorm';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { DeliveryLink } from '../pod/pod.entity';
import { ROAD_ENTITIES } from '../road/road.entity';
import { DEFAULT_OPERATIONAL_SETTINGS } from '../settings/entities/organisation-settings.entity';
import { TenantModule } from '../settings/entities/tenant-module.entity';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { VehiclePosition } from '../tracking/position.entity';
import { TRIP_ENTITIES } from '../trips/trip.entity';
import { TripsService } from '../trips/trips.service';
import { Checkpoint, WAYBILL_ENTITIES } from './waybill.entity';
import { WaybillsService } from './waybills.service';

jest.setTimeout(60_000);
const id = (n: number) => `00000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, '0')}`;
const T = id(0xaa), OTHER = id(0xab), KAN = id(0xb1), D = id(0xd1), V = id(0xe1);
const ada: any = { userId: id(0xa1), tenantId: T }, bola: any = { userId: id(0xa2), tenantId: T }, clerk: any = { userId: id(0xa3), tenantId: T };
const refused = async (p: Promise<unknown>, code: string, says?: RegExp) => {
  const e: any = await p.then(() => null, (x) => x);
  expect(e?.getResponse?.()).toMatchObject({ code });
  if (says) expect(e.getResponse().message).toMatch(says);
};

describe('Waybills (real database)', () => {
  let db: DataSource, shipments: ShipmentsService, waybills: WaybillsService, n = 0;
  let ops = { ...DEFAULT_OPERATIONAL_SETTINGS }, on = true;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_waybills', [...WAYBILL_ENTITIES, ...TRIP_ENTITIES, ...ROAD_ENTITIES, TenantSequence, TenantModule, DeliveryLink, VehiclePosition, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason]);
    await db.query(`DROP TABLE IF EXISTS users, products, partners, drivers, vehicles, orders, locations`);
    await db.query(`CREATE TABLE users (id uuid, tenant_id uuid, full_name text)`);
    await db.query(`CREATE TABLE products (id uuid, tenant_id uuid, name text, unit_code text)`);
    await db.query(`CREATE TABLE partners (id uuid, tenant_id uuid, name text)`);
    await db.query(`CREATE TABLE drivers (id uuid, tenant_id uuid, full_name text)`);
    await db.query(`CREATE TABLE vehicles (id uuid, tenant_id uuid, registration_number text, type text)`);
    await db.query(`CREATE TABLE orders (id uuid, tenant_id uuid, customer_partner_id uuid)`);
    await db.query(`CREATE TABLE locations (id uuid, tenant_id uuid, name text, address jsonb)`);
    await db.query(`INSERT INTO users VALUES ($1,$4,'Ada Eze'), ($2,$4,'Bola Ade'), ($3,$4,'Kemi Ojo')`, [ada.userId, bola.userId, clerk.userId, T]);
    await db.query(`INSERT INTO drivers VALUES ($1,$2,'Musa Bello')`, [D, T]);
    await db.query(`INSERT INTO vehicles VALUES ($1,$2,'KAN-482-XA','truck')`, [V, T]);
    const settings: any = { getOperational: async () => ops, isModuleEnabled: async () => on, getOrganisation: async () => ({ tradingName: 'Sahel Haulage', currency: 'NGN', country: 'NG', timezone: 'Africa/Lagos' }) };
    const all = new Map<string, any>(['shipments.view', 'shipments.manage', 'shipments.dispatch', 'shipments.deliver', 'private.prices'].map((k) => [k, 'all']));
    const access: any = { getAccess: async (_: string, u: string) => (u === clerk.userId ? new Map([['shipments.view', 'all']]) : all) };
    const audit: any = { record: async () => undefined }, sequences = new SequencesService(db);
    const crew: any = { assertAssignable: async () => undefined, markOnTrip: async () => undefined, markAvailable: async () => undefined };
    const r = (e: any) => db.getRepository(e) as any;
    shipments = new ShipmentsService(db, r(Shipment), r(ShipmentLine), r(ShipmentEvent), r(ShipmentReason), null as any, crew, crew, null as any, null as any, settings, sequences, audit, { tell: async () => undefined } as any);
    const trips = new TripsService(db, access, settings, null as any, null as any, audit);
    waybills = new WaybillsService(db, trips, access, settings, sequences, audit);
    await db.getRepository(TenantModule).save({ tenantId: T, moduleKey: 'waybills', enabled: true } as any);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, proofOfDeliveryRequired: false };
    on = true;
    await db.query('TRUNCATE shipments, shipment_lines, shipment_events, waybills, checkpoints, load_counts, road_events, delivery_links, vehicle_positions, tenant_sequences');
  });

  const load = async (extra: object = {}) => {
    const s: Shipment = await db.getRepository(Shipment).save({ tenantId: T, number: `SHP-${++n}`, branchId: KAN, sourceType: 'direct', status: 'assigned', provision: 'internal', vehicleId: V, driverId: D, receiverName: 'Aminu Stores', destinationAddress: { line1: '4 Bompai Road', city: 'Kano', state: 'Kano' }, ...extra } as any);
    const lines = await db.getRepository(ShipmentLine).save([['Bags of cement', 600], ['Pallets', 12]].map(([description, quantityPlanned], i) => ({ tenantId: s.tenantId, shipmentId: s.id, lineNumber: i + 1, productId: null, description, quantityPlanned, batches: [] })) as any);
    return Object.assign(s, { rows: lines as any as ShipmentLine[] });
  };
  type Load = Awaited<ReturnType<typeof load>>;
  const now = (s: Load) => db.getRepository(Shipment).findOneByOrFail({ id: s.id });
  const link = async (s: Load, token: string) => void (await db.getRepository(DeliveryLink).save({ tenantId: T, shipmentId: s.id, role: 'driver', tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 3600_000) } as any));
  const counted = (s: Load, at: 'loading' | 'unloading', cement: number, pallets = 12): any => ({ at, lines: [{ lineId: s.rows[0].id, quantity: cement }, { lineId: s.rows[1].id, quantity: pallets }] });
  const view = (s: Load, who = ada) => waybills.view(who, s.id, 'all');

  it('makes one waybill per load, also by itself when it leaves, and prints it', async () => {
    const s = await load();
    await waybills.save(ada, s, { weightKg: 28000, declaredValue: 12_000_000, note: 'Keep dry' });
    await waybills.save(ada, s, { weightKg: 28400 });
    expect((await view(s)).waybill).toMatchObject({ number: 'WAY-00001', weightKg: 28400, declaredValue: 12_000_000, note: 'Keep dry', papers: [] });
    expect((await view(s, clerk)).waybill).toMatchObject({ declaredValue: null });
    const paper = await waybills.officePaper(ada, s.id, 'all');
    expect(paper).toMatchObject({ number: 'WAY-00001', driver: 'Musa Bello', plate: 'KAN-482-XA', receiver: 'Aminu Stores', to: { address: { city: 'Kano' } }, lines: [{ name: 'Bags of cement', quantity: 600 }, { name: 'Pallets', quantity: 12 }] });
    expect((await waybills.officePaper(clerk, s.id, 'all')).declaredValue).toBeNull();
    const plain = await load();
    await shipments.dispatch(ada, plain.id, undefined);
    expect((await view(plain)).waybill).toMatchObject({ number: 'WAY-00002' });
    await refused(waybills.officePaper({ ...ada, tenantId: OTHER }, s.id, 'all'), 'SHIPMENT_NOT_FOUND');
  });

  it('keeps a load with border papers until every paper is on board', async () => {
    const s = await load();
    ops.borderPapers = ['Packing list', 'Certificate of origin'];
    await waybills.save(ada, s, { crossesBorder: true });
    const { papers } = (await view(s)).waybill!;
    expect(papers).toEqual([{ name: 'Packing list', onBoard: false, number: null }, { name: 'Certificate of origin', onBoard: false, number: null }]);
    await waybills.save(ada, s, { papers: [{ ...papers[0], onBoard: true, number: 'P-7' }, papers[1]] });
    await refused(shipments.dispatch(ada, s.id, undefined), 'PAPERS_MISSING', /Certificate of origin/);
    await waybills.save(ada, s, { papers: papers.map((p) => ({ ...p, onBoard: true })) });
    expect((await shipments.dispatch(ada, s.id, undefined)).status).toBe('dispatched');
    // Switched off, nothing holds it.
    const other = await load();
    await waybills.save(ada, other, { crossesBorder: true });
    on = false;
    expect((await shipments.dispatch(ada, other.id, undefined)).status).toBe('dispatched');
  });

  it('lets it leave with what two people agree on, and tells nobody the other number before that', async () => {
    ops.countTwice = true;
    const s = await load();
    await waybills.save(ada, s, {});
    await link(s, 'musa');
    await refused(shipments.dispatch(ada, s.id, undefined), 'COUNT_FIRST');
    await refused(waybills.count(s, { at: 'loading', lines: [{ lineId: s.rows[0].id, quantity: 598 }] }, ada.userId), 'COUNT_ALL');
    await waybills.count(s, counted(s, 'loading', 598), ada.userId);
    // The same person twice is still one person.
    await waybills.count(s, counted(s, 'loading', 598), ada.userId);
    await refused(shipments.dispatch(ada, s.id, undefined), 'COUNT_FIRST');
    const driver = await waybills.forDriver('musa');
    expect(driver).toMatchObject({ paper: false, count: { at: 'loading', state: 'open' } });
    expect(JSON.stringify(driver)).not.toMatch(/598|600/);
    expect(await waybills.countByLink('musa', counted(s, 'loading', 595))).toMatchObject({ count: { state: 'differ' } });
    await refused(shipments.dispatch(ada, s.id, undefined), 'COUNTS_DIFFER');
    const mine = (await view(s)).counting!.loading;
    expect(mine).toMatchObject({ state: 'differ', people: [{ mine: true, lines: [{ quantity: 598 }, {}] }, { driver: true, lines: null }] });
    expect(JSON.stringify(await view(s, bola))).not.toMatch(/598|595/);
    // The driver counts again. What was typed at dispatch doesn't count, only what they agreed on.
    expect(await waybills.countByLink('musa', counted(s, 'loading', 598))).toMatchObject({ count: { state: 'agreed' } });
    expect((await waybills.driverPaper('musa')).lines[0]).toMatchObject({ quantity: 598 });
    await refused(waybills.count(s, counted(s, 'loading', 1), bola.userId), 'NOT_NOW');
    const left = await shipments.dispatch(ada, s.id, [{ lineId: s.rows[0].id, quantity: 600 }]);
    expect(left.lines.map((l) => l.quantityLoaded)).toEqual([598, 12]);
  });

  it('asks for a second person at the other end, and says when the numbers differ', async () => {
    ops.countTwice = true;
    const go = async () => {
      const s = await load();
      await waybills.count(s, counted(s, 'loading', 600), ada.userId);
      await waybills.count(s, counted(s, 'loading', 600), bola.userId);
      await shipments.dispatch(ada, s.id, undefined);
      return s;
    };
    const s = await go();
    await refused(shipments.deliver(ada, s.id, {}), 'UNLOADING_COUNT_FIRST');
    await waybills.count(s, counted(s, 'unloading', 600), ada.userId);
    await refused(shipments.deliver(ada, s.id, {}), 'COUNTED_BY_YOU');
    expect((await shipments.deliver(bola, s.id, {})).status).toBe('delivered');
    expect(await db.query(`SELECT * FROM road_events WHERE kind = 'count_diff'`)).toHaveLength(0);

    const short = await go();
    await waybills.count(short, counted(short, 'unloading', 600), null);
    await shipments.deliver(bola, short.id, { lines: [{ lineId: short.rows[0].id, quantity: 590 }] });
    const [event] = await db.query(`SELECT note, shipment_id FROM road_events WHERE kind = 'count_diff'`);
    expect(event).toEqual({ shipment_id: short.id, note: 'Bags of cement: 600 came off the vehicle, 590 received.' });
    expect((await view(short, clerk)).counting!.items.map((i) => i.received)).toEqual([590, 12]);
    expect((await view(short, clerk)).counting!.unloading.people[0].lines).toMatchObject([{ quantity: 600 }, { quantity: 12 }]);
  });

  it('counts again when the items of the load change', async () => {
    ops.countTwice = true;
    const s = await load();
    await waybills.count(s, counted(s, 'loading', 600), ada.userId);
    await waybills.count(s, counted(s, 'loading', 600), bola.userId);
    await db.getRepository(ShipmentLine).save({ tenantId: T, shipmentId: s.id, lineNumber: 3, productId: null, description: 'Nails', quantityPlanned: 5, batches: [] } as any);
    await refused(shipments.dispatch(ada, s.id, undefined), 'COUNT_FIRST');
  });

  it('ticks checkpoints by hand, by the driver and by the position, and keeps what was passed', async () => {
    const s = await load();
    await waybills.setPoints(ada, s, { points: [{ name: 'Ibadan', kind: 'town' }, { name: 'Lokoja', kind: 'weighbridge', latitude: 7.8, longitude: 6.74 }, { name: 'Kaduna', kind: 'town', latitude: 10.5, longitude: 7.44 }] });
    const points = () => db.getRepository(Checkpoint).find({ where: { shipmentId: s.id }, order: { position: 'ASC' } });
    const [ibadan] = await points();
    await refused(waybills.pass(s, ibadan.id, {}, ada.userId), 'NOT_ON_THE_ROAD');
    await shipments.dispatch(ada, s.id, undefined);
    await link(s, 'musa');
    expect((await waybills.passByLink('musa', ibadan.id, { note: 'No queue' })).checkpoints[0]).toMatchObject({ name: 'Ibadan', passedAt: expect.any(Date), note: 'No queue' });
    // 2 km from Lokoja, far from Kaduna.
    await db.getRepository(VehiclePosition).save({ shipmentId: s.id, tenantId: T, vehicleId: V, latitude: 7.815, longitude: 6.745, seenAt: new Date(Date.now() + 1000), restSince: new Date() } as any);
    expect(await waybills.watch()).toBe(1);
    expect(await waybills.watch()).toBe(0);
    expect((await points()).map((p) => p.passedHow)).toEqual(['driver', 'phone', null]);
    const [a, b, c] = await points();
    const plain = (p: Checkpoint) => ({ id: p.id, name: p.name, kind: p.kind });
    await refused(waybills.setPoints(ada, s, { points: [plain(b), plain(c)] }), 'ALREADY_PASSED', /Ibadan/);
    await waybills.setPoints(ada, s, { points: [{ ...plain(a), name: 'Renamed' }, plain(b), { name: 'Zaria', kind: 'checkpoint' }] });
    expect((await points()).map((p) => p.name)).toEqual(['Ibadan', 'Lokoja', 'Zaria']);
    const other = await load();
    await refused(waybills.setPoints(ada, other, { points: [plain(a)] }), 'CHECKPOINT_NOT_FOUND');
    // The next load to the same town can take the same way.
    expect((await view(other)).before).toMatchObject({ number: s.number, points: [{ name: 'Ibadan' }, { name: 'Lokoja', latitude: 7.8 }, { name: 'Zaria' }] });
    expect((await view(await load({ destinationAddress: { line1: 'x', city: 'Jos', state: 'Plateau' } }))).before).toBeNull();
    expect((await now(s)).status).toBe('dispatched');
  });

  it("is quiet on a driver's link where the business doesn't use it", async () => {
    const s = await load();
    await link(s, 'musa');
    on = false;
    expect(await waybills.forDriver('musa')).toEqual({ paper: false, checkpoints: [], count: null });
    await refused(waybills.countByLink('musa', counted(s, 'loading', 1)), 'NO_WAYBILL');
    await refused(waybills.forDriver('nobody'), 'LINK_INVALID');
  });
});
