/** Zones, long stops, detours, late arrivals and SOS, against a real Postgres database (atlas_test_road, emptied on every run). */
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { Shipment, ShipmentEvent, ShipmentLine } from '../shipments/shipment.entity';
import { ShipmentArrival, ShipmentWatch, VehiclePosition, VehicleTrail } from '../tracking/position.entity';
import { TrackingService } from '../tracking/tracking.service';
import { MESSAGE_ENTITIES } from '../messages/message.entity';
import { CustomerMessage } from '../delivery-updates/delivery-update.entity';
import { MapZone, ROAD_ENTITIES, RoadEvent } from './road.entity';
import { RoadService } from './road.service';
import { RoadViewsService, speeds } from './road-views.service';
import { metresToWay } from './visits';

jest.setTimeout(60_000);
const id = (n: number) => `00000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, '0')}`;
const T = id(0xaa), OTHER = id(0xab), LAG = id(0xb1), ABJ = id(0xb2), WH = id(0xd1), V = id(0xe1), D = id(0xe2);
const ada = { userId: id(0xa1), tenantId: T, email: 'ada@chifoods.com' }, owner = id(0xa3), bola = id(0xa4);
const ago = (m: number) => new Date(Date.now() - m * 60_000);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const refused = async (p: Promise<unknown>, code: string) => expect(await p.then(() => null, (e) => e.getResponse())).toMatchObject({ code });

describe('On the road (real database)', () => {
  let db: DataSource, tracking: TrackingService, road: RoadService, views: RoadViewsService, n = 0;
  const told: { to: string[]; title: string; detail: string; email?: boolean }[] = [];

  beforeAll(async () => {
    db = await openTestDb('atlas_test_road', [...ROAD_ENTITIES, ...MESSAGE_ENTITIES, CustomerMessage, Shipment, ShipmentLine, ShipmentEvent, ShipmentArrival, ShipmentWatch, VehiclePosition, VehicleTrail]);
    await db.query(`DROP TABLE IF EXISTS users, tenants, organisation_settings, vehicles, drivers, locations, roles, role_assignments, cost_types, delivery_costs, vehicle_documents, vehicle_document_types CASCADE`);
    await db.query(`CREATE TABLE users (id uuid, tenant_id uuid, full_name text, status text)`);
    await db.query(`CREATE TABLE tenants (id uuid, status text)`);
    await db.query(`CREATE TABLE organisation_settings (tenant_id uuid, settings jsonb, timezone text)`);
    await db.query(`CREATE TABLE vehicles (id uuid, tenant_id uuid, branch_id uuid, registration_number text, type text, status text, availability text)`);
    await db.query(`CREATE TABLE drivers (id uuid, tenant_id uuid, branch_id uuid, full_name text, phone text, licence_expires_at date)`);
    await db.query(`CREATE TABLE locations (id uuid, tenant_id uuid, name text, latitude numeric, longitude numeric)`);
    await db.query(`CREATE TABLE roles (id uuid, is_system boolean, permissions jsonb)`);
    await db.query(`CREATE TABLE role_assignments (user_id uuid, tenant_id uuid, role_id uuid, scope_type text, branch_ids uuid[])`);
    await db.query(`CREATE TABLE cost_types (id uuid, name text)`);
    await db.query(`CREATE TABLE delivery_costs (tenant_id uuid, shipment_id uuid, cost_type_id uuid, amount numeric, currency text)`);
    await db.query(`CREATE TABLE vehicle_document_types (id uuid, name text)`);
    await db.query(`CREATE TABLE vehicle_documents (tenant_id uuid, vehicle_id uuid, document_type_id uuid, expires_at date, status text)`);
    await db.query(`INSERT INTO tenants VALUES ($1,'active'), ($2,'active')`, [T, OTHER]);
    await db.query(`INSERT INTO organisation_settings VALUES ($1,'{}','Africa/Lagos'), ($2,'{}','Africa/Lagos')`, [T, OTHER]);
    await db.query(`INSERT INTO users VALUES ($1,$4,'Ada Eze','active'), ($2,$4,'Ngozi Obi','active'), ($3,$4,'Bola Ade','active')`, [ada.userId, owner, bola, T]);
    await db.query(`INSERT INTO roles VALUES ($1,true,'[]'), ($2,false,'["road.handle"]')`, [id(0xc1), id(0xc2)]);
    await db.query(`INSERT INTO role_assignments VALUES ($1,$3,$4,'tenant',NULL), ($2,$3,$5,'branches',$6)`, [owner, bola, T, id(0xc1), id(0xc2), [LAG]]);
    await db.query(`INSERT INTO vehicles VALUES ($1,$2,$3,'KJA-1','truck','active','in_use')`, [V, T, LAG]);
    await db.query(`INSERT INTO drivers VALUES ($1,$2,$3,'Musa Bello','+2348031112222',$4)`, [D, T, LAG, day(20)]);
    await db.query(`INSERT INTO locations VALUES ($1,$2,'Ikeja depot',6.6,3.35)`, [WH, T]);
    const notices = { tell: async (_: string, to: string[], w: any) => void told.push({ to: [...new Set(to)].sort(), ...w }) } as any;
    tracking = new TrackingService(db);
    road = new RoadService(db, { isModuleEnabled: async () => true } as any, notices, { record: async () => undefined } as any);
    views = new RoadViewsService(db, tracking);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    told.length = 0;
    await db.query('TRUNCATE shipments, shipment_events, shipment_arrivals, vehicle_positions, vehicle_trail, road_events, map_zones, sent_messages, customer_messages');
    await db.query(`UPDATE organisation_settings SET settings = '{}'`);
  });

  const load = async (extra: object = {}): Promise<Shipment> => {
    const s: any = await db.getRepository(Shipment).save({ tenantId: T, number: `SHP-${++n}`, branchId: LAG, sourceType: 'direct', status: 'in_transit', vehicleId: V, driverId: D, dispatchedAt: ago(300), originLocationId: WH, receiverName: 'Kemi Stores', expectedDeliveryTo: day(2), destinationAddress: { line1: '12 Market Road', latitude: 6.9, longitude: 3.4 }, ...extra } as any);
    await db.getRepository(ShipmentEvent).save({ tenantId: T, shipmentId: s.id, toStatus: 'dispatched', actorType: 'user', actorId: ada.userId });
    return s;
  };
  const at = (s: Shipment, latitude: number, longitude = 3.4) => tracking.record(db.manager, s, { latitude, longitude });
  const rows = (kind: string) => db.getRepository(RoadEvent).find({ where: { kind: kind as any }, order: { startedAt: 'ASC' } });
  const zone = (extra: object = {}) => road.saveZone(ada as any, null, { name: 'Lokoja junction', danger: false, latitude: 6.7, longitude: 3.4, radiusM: 500, tell: 'both', ...extra } as any, 'all');
  const rest = (s: Shipment, minutes: number) => db.getRepository(VehiclePosition).update({ shipmentId: s.id }, { restSince: ago(minutes) });
  const older = (minutes: number) => db.query(`UPDATE road_events SET created_at = created_at - $1 * interval '1 minute', asked_at = asked_at - $1 * interval '1 minute', answered_at = answered_at - $1 * interval '1 minute'`, [minutes]);

  it('knows how close a road passes by a place', () => {
    const p = { lat: 6.7, lng: 3.4 };
    expect(metresToWay(p, { latitude: 6.69, longitude: 3.4 }, { latitude: 6.71, longitude: 3.4 })).toBeCloseTo(0, 0);
    expect(Math.round(metresToWay(p, { latitude: 6.69, longitude: 3.41 }, { latitude: 6.71, longitude: 3.41 }))).toBe(1106);
    expect(Math.round(metresToWay(p, { latitude: 6.71, longitude: 3.4 }, { latitude: 6.72, longitude: 3.4 }))).toBe(1113);
  });

  it('notes when a load gets to a zone and leaves it, tells the office once for each, and sees what was only passed', async () => {
    await zone();
    const s = await load();
    await at(s, 6.68);
    expect(await rows('visit')).toHaveLength(0);
    await at(s, 6.7);
    await at(s, 6.7048); // past the edge, not yet gone
    expect(await rows('visit')).toMatchObject([{ place: 'Lokoja junction', placeKind: 'zone', endedAt: null }]);
    await road.watch();
    await road.watch();
    expect(told.map((x) => x.title)).toEqual(['KJA-1 arrived at Lokoja junction']);
    expect(told[0].to).toEqual([ada.userId]);
    await at(s, 6.72);
    expect((await rows('visit'))[0].endedAt).not.toBeNull();
    await road.watch();
    await road.watch();
    expect(told.map((x) => x.title)).toEqual(['KJA-1 arrived at Lokoja junction', 'KJA-1 left Lokoja junction']);
    await at(s, 6.68); // straight through, between two positions
    const all = await rows('visit');
    expect(all).toHaveLength(2);
    expect(all[1].endedAt).not.toBeNull();
  });

  it('does not count what lies between two positions far apart in time, nor zones of other businesses or branches', async () => {
    await zone({ branchId: ABJ });
    await db.getRepository(MapZone).save({ tenantId: OTHER, name: 'Theirs', latitude: 6.7, longitude: 3.4, radiusM: 500, tell: 'both' });
    const s = await load();
    await at(s, 6.7);
    expect(await rows('visit')).toHaveLength(0);
    await zone();
    await at(s, 6.68);
    await db.query(`UPDATE vehicle_positions SET seen_at = now() - interval '20 minutes'`);
    await db.query(`DELETE FROM road_events`);
    await at(s, 6.72);
    expect(await rows('visit')).toHaveLength(0);
  });

  it('tells the office when it reaches the customer, unless that is switched off, and the visit ends with the delivery', async () => {
    const s = await load();
    await at(s, 6.9);
    await road.watch();
    expect(told).toMatchObject([{ title: 'KJA-1 arrived at Kemi Stores' }]);
    await db.query(`UPDATE road_events SET started_at = now() - interval '50 minutes'`);
    await db.getRepository(Shipment).update(s.id, { status: 'delivered' as any, deliveredAt: ago(10) });
    await road.watch();
    const [v] = await rows('visit');
    expect(Math.round((v.endedAt!.getTime() - v.startedAt.getTime()) / 60_000)).toBe(40);
    told.length = 0;
    await db.query(`UPDATE organisation_settings SET settings = '{"tellArrivals": false}'`);
    await at(await load(), 6.9);
    await road.watch();
    expect(told).toEqual([]);
  });

  it('asks the driver about a long stop first, and tells the office only without an answer', async () => {
    const s = await load();
    await at(s, 6.75);
    await rest(s, 45);
    await road.watch();
    await road.watch();
    expect(await rows('stopped')).toHaveLength(1);
    expect(told).toEqual([]);
    const q = await road.ask(T, s.id);
    expect(q).toMatchObject({ kind: 'stopped', minutes: 45 });
    await older(11);
    await road.watch();
    await road.watch();
    expect(told).toMatchObject([{ title: 'KJA-1 has been standing still for 45 min', detail: expect.stringContaining('got no answer') }]);
    // Moves on: closed, and the next stop is a new one.
    await rest(s, 0);
    await road.watch();
    expect((await rows('stopped'))[0].endedAt).not.toBeNull();
    await refused(road.answer(T, s.id, q!.id, { reason: 'rest' }), 'NOTHING_ASKED');
  });

  it('stays quiet after an answer, until it has lasted too long', async () => {
    const s = await load();
    await at(s, 6.75);
    await rest(s, 45);
    await road.watch();
    const q = (await road.ask(T, s.id))!;
    await refused(road.answer(T, (await load()).id, q.id, { reason: 'rest' }), 'NOTHING_ASKED');
    await road.answer(T, s.id, q.id, { reason: 'rest', note: 'Buka at Ore' });
    expect(await road.ask(T, s.id)).toBeNull();
    await older(30);
    await road.watch();
    expect(told).toEqual([]);
    await older(40);
    await road.watch();
    expect(told).toMatchObject([{ detail: expect.stringContaining('The driver said: resting or eating. It is still so.') }]);
  });

  it('says nothing about standing still at the customer or a warehouse, or when it is switched off', async () => {
    const [a, b] = [await load(), await load({ destinationAddress: null })];
    await at(a, 6.9);
    await rest(a, 90);
    await at(b, 6.6, 3.35);
    await rest(b, 90);
    await road.watch();
    expect(await rows('stopped')).toHaveLength(0);
    await at(b, 6.75);
    await rest(b, 90);
    await db.query(`UPDATE organisation_settings SET settings = '{"stopMinutes": 0}'`);
    await road.watch();
    expect(await rows('stopped')).toHaveLength(0);
  });

  it('notices when a load leaves its planned road, and takes the new one once the office says it is fine', async () => {
    const s = await load();
    const planned: [number, number][] = [[6.6, 3.4], [6.9, 3.4]], other: [number, number][] = [[6.7, 3.5], [6.9, 3.4]];
    await db.getRepository(ShipmentArrival).save({ shipmentId: s.id, tenantId: T, arrivesAt: ago(-60), kmLeft: 20, source: 'traffic', route: other, plannedRoute: planned, checkedAt: new Date() } as any);
    await at(s, 6.7, 3.41); // 1 km off: another lane, not another road
    await road.watch();
    await at(s, 6.7, 3.5); // 11 km
    await road.watch();
    expect(await rows('off_route')).toHaveLength(0); // may be a jump
    await db.query(`UPDATE shipment_arrivals SET off_since = now() - interval '6 minutes'`);
    await road.watch();
    const [e] = await rows('off_route');
    expect(e.endedAt).toBeNull();
    await refused(road.handle(ada as any, e.id, 'Bridge closed', [ABJ]), 'ROAD_EVENT_NOT_FOUND');
    await road.handle(ada as any, e.id, 'The bridge is closed', 'all');
    await refused(road.handle(ada as any, e.id, 'Again', 'all'), 'ALREADY_HANDLED');
    await db.query(`UPDATE shipment_arrivals SET off_since = now() - interval '6 minutes'`);
    await road.watch();
    expect(await rows('off_route')).toHaveLength(1);
    expect((await db.getRepository(ShipmentArrival).findOneByOrFail({ shipmentId: s.id })).offSince).toBeNull();
  });

  it('says beforehand that it will be late, once', async () => {
    const s = await load({ expectedDeliveryTo: day(1) });
    const arrival = (d: Date) => db.getRepository(ShipmentArrival).save({ shipmentId: s.id, tenantId: T, arrivesAt: d, kmLeft: 20, source: 'traffic', checkedAt: new Date() } as any);
    await arrival(new Date(`${day(1)}T16:00:00Z`)); // 17:00 in Lagos
    await road.watch();
    expect(told).toEqual([]);
    await arrival(new Date(`${day(1)}T18:00:00Z`)); // 19:00
    await road.watch();
    expect(told).toMatchObject([{ title: `${s.number} will arrive late`, detail: expect.stringContaining('about 19:00, and deliveries are taken until 18:00') }]);
    await arrival(new Date(`${day(1)}T16:00:00Z`));
    await road.watch();
    expect((await rows('late_ahead'))[0].endedAt).not.toBeNull();
    await arrival(new Date(`${day(1)}T18:00:00Z`));
    await road.watch();
    expect(told).toHaveLength(1);
  });

  it('SOS reaches the office, the owners and whoever handles problems, comes first everywhere, and stays until it is handled', async () => {
    const s = await load();
    await at(s, 6.75);
    await road.report(s, { kind: 'sos', latitude: 6.75, longitude: 3.4 });
    await road.report(s, { kind: 'sos', note: 'Robbers' });
    expect(told).toMatchObject([{ title: 'SOS from Musa Bello, KJA-1', email: true, to: [ada.userId, owner, bola].sort() }]);
    expect((await rows('sos'))).toMatchObject([{ note: 'Robbers', latitude: 6.75 }]);
    await road.report(s, { kind: 'bad_road', note: 'Flood' });
    const seen = { vehicles: 'all' as const, shipments: 'all' as const, drivers: null };
    expect((await tracking.map(T, seen)).items[0].state).toBe('sos');
    const list = await views.attention(T, seen);
    expect(list.map((x) => x.kind)).toEqual(['sos', 'bad_road']);
    expect(list[0]).toMatchObject({ tone: 'bad', title: 'KJA-1: SOS', why: 'Robbers', itemId: V });
    // Still there after the delivery ended.
    await db.getRepository(Shipment).update(s.id, { status: 'delivered' as any, deliveredAt: new Date() });
    await road.watch();
    expect((await views.attention(T, seen)).map((x) => x.kind)).toEqual(['sos', 'bad_road']);
    await road.handle(ada as any, list[0].eventId!, 'Police reached him. He is safe.', [LAG]);
    expect((await views.attention(T, seen)).map((x) => x.kind)).toEqual(['bad_road']);
    await refused(road.report({ ...s, status: 'delivered' } as any, { kind: 'sos' }), 'NOT_ON_THE_WAY');
  });

  it('shows nobody another branch, and nothing of shipments to who may not see them', async () => {
    const s = await load();
    await at(s, 6.75);
    await road.report(s, { kind: 'breakdown' });
    expect((await tracking.map(T, { vehicles: 'all', shipments: 'all', drivers: null })).items[0].state).toBe('problem');
    expect(await views.attention(T, { vehicles: [ABJ], shipments: [ABJ], drivers: null })).toEqual([]);
    expect(await views.attention(T, { vehicles: 'all', shipments: null, drivers: null })).toEqual([]);
    expect(await views.attention(OTHER, { vehicles: 'all', shipments: 'all', drivers: null })).toEqual([]);
    expect((await views.ahead(T, [ABJ])).data).toEqual([]);
    await refused(views.story(T, s.id, [ABJ], { costs: true, vehicles: true, drivers: true }), 'SHIPMENT_NOT_FOUND');
  });

  it('sorts what is due by whether it will make it, and says when it does not know', async () => {
    // The limit is the last minute of today in Lagos, whatever time the test runs.
    await db.query(`UPDATE organisation_settings SET settings = '{"deliveriesUntil": 24}'`);
    const lagos = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
    const base = { expectedDeliveryTo: lagos, status: 'draft', dispatchedAt: null, vehicleId: null, driverId: null };
    const far = await load({ ...base, destinationAddress: { line1: 'Kano', latitude: 12, longitude: 8.5 } }); // a day away
    const unknown = await load({ ...base, destinationAddress: { line1: 'No pin' } });
    const old = await load({ ...base, expectedDeliveryTo: day(-3) });
    await load({ expectedDeliveryTo: day(3) });
    const { data } = await views.ahead(T, 'all');
    expect(data.map((x) => [x.id, x.verdict])).toEqual([[far.id, 'will_be_late'], [old.id, 'late'], [unknown.id, 'unknown']]);
    expect(data[0]).toMatchObject({ rough: true, arrivesAt: null });
  });

  it("tells one trip's story, without the money for who may not see it", async () => {
    const s = await load();
    await at(s, 6.75);
    await rest(s, 45);
    await road.watch();
    await db.query(`INSERT INTO cost_types VALUES ($1,'Fuel')`, [id(0xf1)]);
    await db.query(`INSERT INTO delivery_costs VALUES ($1,$2,$3,50000,'NGN'), ($1,$2,$3,-20000,'NGN')`, [T, s.id, id(0xf1)]);
    await db.query(`INSERT INTO vehicle_document_types VALUES ($1,'Insurance')`, [id(0xf2)]);
    await db.query(`INSERT INTO vehicle_documents VALUES ($1,$2,$3,$4,'current')`, [T, V, id(0xf2), day(-1)]);
    const story = await views.story(T, s.id, 'all', { costs: true, vehicles: true, drivers: true });
    expect(story).toMatchObject({ stoppedMinutes: 45, waitedMinutes: 0, costs: [{ name: 'Fuel', total: 30000 }], papers: [{ name: 'Insurance' }, { name: "Driver's licence" }] });
    expect(story.timeline.map((x) => x.kind).sort()).toEqual(['step', 'stopped']);
    expect(await views.story(T, s.id, 'all', { costs: false, vehicles: false, drivers: false })).toMatchObject({ costs: null, papers: null });
  });

  it('works out speed from the places it was seen at, and leaves out jumps', () => {
    const now = 100_000;
    const p = (km: number, ago: number) => ({ lat: 6 + km / 111.195, lng: 3.4, at: now - ago });
    expect(speeds([p(0, 180), p(1, 120), p(1.5, 60)], false, now)).toEqual({ speedNow: 30, speedMost: 60 });
    expect(speeds([p(0, 180), p(50, 120)], false, now)).toEqual({ speedNow: null, speedMost: null });
    expect(speeds([p(0, 4000), p(1, 3940)], false, now)).toEqual({ speedNow: null, speedMost: 60 });
    expect(speeds([])).toEqual({ speedNow: null, speedMost: null });
  });
});
