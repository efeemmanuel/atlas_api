/** Trips, seats and tickets against a real Postgres database (atlas_test_passengers, emptied on every run). */
import { DataSource } from 'typeorm';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { BUS_ENTITIES, BusLine, BusTicket, BusTrip, Terminal } from './bus.entity';
import { CONSENT_ENTITIES } from '../consent/consent.entity';
import { MESSAGE_ENTITIES } from '../messages/message.entity';
import { ROAD_ENTITIES } from '../road/road.entity';
import { RoadService } from '../road/road.service';
import { RoadViewsService } from '../road/road-views.service';
import { Shipment, ShipmentLine } from '../shipments/shipment.entity';
import { ArrivalsService } from '../tracking/arrivals.service';
import { ShipmentArrival, VehiclePosition, VehicleTrail } from '../tracking/position.entity';
import { TrackingService } from '../tracking/tracking.service';
import { DriverLinkService } from './driver-link.service';
import { PassengersService } from './passengers.service';

jest.setTimeout(60_000);
const id = (n: number) => `00000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, '0')}`;
const T = id(0xaa), OTHER = id(0xab), LAG = id(0xb1), ABJ = id(0xb2), PHC = id(0xb3), BUS = id(0xe1), BUS2 = id(0xe2), MUSA = id(0xd1), SANI = id(0xd2);
const ada: any = { userId: id(0xa1), tenantId: T }, kemi: any = { userId: id(0xa2), tenantId: T };
const H = 3_600_000, at = (h: number) => new Date(Date.now() + h * H).toISOString();
const refused = async (p: Promise<unknown>, code: string) => expect((await p.then(() => null, (e) => e))?.getResponse?.()).toMatchObject({ code });

describe('Passenger transport (real database)', () => {
  let db: DataSource, bus: PassengersService, links: DriverLinkService, tracking: TrackingService, arrivals: ArrivalsService, views: RoadViewsService, way: any = null, line: BusLine, told: any[] = [], out = new Set<string>(), on = true;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_passengers', [...BUS_ENTITIES, ...CONSENT_ENTITIES, ...ROAD_ENTITIES, ...MESSAGE_ENTITIES, Shipment, ShipmentLine, ShipmentArrival, VehiclePosition, VehicleTrail, TenantSequence]);
    await db.query('DROP TABLE IF EXISTS users, role_assignments, roles, branches, drivers, vehicles, tenants, locations, organisation_settings');
    await db.query('CREATE TABLE users (id uuid, tenant_id uuid, full_name text, status text)');
    await db.query('CREATE TABLE roles (id uuid, tenant_id uuid, is_system boolean, permissions jsonb)');
    await db.query('CREATE TABLE role_assignments (user_id uuid, role_id uuid, tenant_id uuid, scope_type text, branch_ids uuid[])');
    await db.query('CREATE TABLE branches (id uuid, tenant_id uuid)');
    await db.query('CREATE TABLE drivers (id uuid, tenant_id uuid, full_name text, phone text, branch_id uuid)');
    await db.query('CREATE TABLE vehicles (id uuid, tenant_id uuid, registration_number text, type text, branch_id uuid, status text, availability text)');
    await db.query('CREATE TABLE tenants (id uuid, status text)');
    await db.query('CREATE TABLE locations (id uuid, tenant_id uuid, name text, latitude numeric, longitude numeric)');
    await db.query('CREATE TABLE organisation_settings (tenant_id uuid, settings jsonb, timezone text)');
    await db.query(`INSERT INTO tenants VALUES ('${T}','active')`);
    await db.query(`INSERT INTO users VALUES ('${ada.userId}','${T}','Ada Eze','active'), ('${kemi.userId}','${T}','Kemi Ojo','active')`);
    await db.query(`INSERT INTO branches VALUES ('${LAG}','${T}'), ('${ABJ}','${T}'), ('${PHC}','${T}')`);
    await db.query(`INSERT INTO drivers VALUES ('${MUSA}','${T}','Musa Bello','+2348031112222','${LAG}'), ('${SANI}','${T}','Sani Umar','+2348031113333','${LAG}')`);
    await db.query(`INSERT INTO vehicles VALUES ('${BUS}','${T}','LAG-101-XA','bus','${LAG}','active','available'), ('${BUS2}','${T}','LAG-102-XA','bus','${LAG}','active','available')`);
    const all = ['view', 'plan', 'sell', 'run', 'refund'];
    const access: any = { getAccess: async (_: string, u: string) => new Map((u === ada.userId ? all : ['view', 'sell', 'run']).map((k) => [`passengers.${k}`, 'all'])) };
    const crew = (table: string, column: string, as: string): any => ({
      assertAssignable: async (_: string, x: string, __?: string, later = false) => {
        if (out.has(x) && !later) throw Object.assign(new Error(), { getResponse: () => ({ code: 'ON_TRIP' }) });
        return { [as]: (await db.query(`SELECT ${column} AS n FROM ${table} WHERE id = $1`, [x]))[0].n };
      },
      markOnTrip: async (_: any, __: string, x: string) => void out.add(x), markAvailable: async (_: any, __: string, x: string) => void out.delete(x),
    });
    const settings: any = { isModuleEnabled: async () => on, getOrganisation: async () => ({ tradingName: 'Horizon Motors', currency: 'NGN', timezone: 'Africa/Lagos', contactPhone: '+2348030000001', country: 'NG' }) };
    const notices: any = { tell: async (...a: any[]) => void told.push(a) }, audit: any = { record: async () => undefined };
    const road = new RoadService(db, settings, notices, audit);
    tracking = new TrackingService(db);
    arrivals = new ArrivalsService(db, { along: async () => way } as any);
    views = new RoadViewsService(db, tracking);
    bus = new PassengersService(db, access, crew('vehicles', 'registration_number', 'registrationNumber'), crew('drivers', 'full_name', 'fullName'), settings, new SequencesService(db), notices, audit, road);
    links = new DriverLinkService(db, bus, settings, tracking, road, audit);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    told = []; out = new Set(); on = true; way = null;
    await db.query('TRUNCATE terminals, bus_lines, bus_trips, bus_tickets, tenant_sequences, vehicle_positions, vehicle_trail, shipment_arrivals, road_events, consents');
    const t = async (name: string, city: string, branchId: string) => (await bus.saveTerminal(ada, null, { name, city, branchId }, 'all')) as Terminal;
    const [a, b] = [await t('Jibowu', 'Lagos', LAG), await t('Utako', 'Abuja', ABJ)];
    line = await bus.saveLine(ada, null, { fromId: a.id, toId: b.id, fare: 15000, minutes: 600 }, 'all');
  });

  const trip = async (more: object = {}) => (await bus.plan(ada, { lineId: line.id, departsAt: at(3), seats: 4, vehicleId: BUS, driverId: MUSA, ...more }, 'all')).id;
  const view = (x: string, who = ada) => bus.get(who, x, 'all');
  const sell = (x: string, names: string[], paidBy: any = 'cash') => bus.sell(kemi, x, { passengers: names.map((name) => ({ name })), paidBy }, 'all').then((r) => r.tickets);

  it('goes from plan to arrival: sold, boarded, left, arrived', async () => {
    const x = await trip();
    const [ngozi, tunde, bola] = await sell(x, ['Ngozi Eze', 'Tunde Ade', 'Bola Kareem']);
    expect([ngozi.seat, tunde.seat, bola.seat]).toEqual([1, 2, 3]);
    await refused(bus.board(kemi, x, ngozi.id, true, 'all'), 'NOT_BOARDING');
    await refused(bus.depart(kemi, x, 'all'), 'NOT_BOARDING');
    await bus.startBoarding(kemi, x, 'all');
    await refused(bus.depart(kemi, x, 'all'), 'NOBODY_BOARDED');
    for (const k of [ngozi, tunde]) await bus.board(kemi, x, k.id, true, 'all');
    await bus.depart(kemi, x, 'all');
    expect([...out].sort()).toEqual([MUSA, BUS].sort());
    const gone = await view(x);
    expect(gone).toMatchObject({ status: 'departed', sold: 3, boarded: 2, takings: 45000, from: { name: 'Jibowu' }, to: { city: 'Abuja' }, you: { sell: false, arrive: true } });
    expect(gone.passengers.map((p: any) => p.status)).toEqual(['boarded', 'boarded', 'missed']);
    await refused(sell(x, ['Halima Sani']), 'TRIP_CLOSED');
    await bus.arrive(kemi, x, [ABJ]); // the other end writes down that it arrived
    expect(out.size).toBe(0);
    expect(await view(x)).toMatchObject({ status: 'arrived' });
  });

  it('never sells a seat twice, also not at the same moment, and never more than there are', async () => {
    const x = await trip();
    const both = await Promise.allSettled([1, 2].map((n) => bus.sell(kemi, x, { passengers: [{ name: `Musa ${n}x`, seat: 3 }], paidBy: 'cash' }, 'all')));
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await refused(bus.sell(kemi, x, { passengers: [{ name: 'Sade Ola', seat: 5 }] }, 'all'), 'NO_SUCH_SEAT');
    await refused(sell(x, ['Aa Bb', 'Cc Dd', 'Ee Ff', 'Gg Hh']), 'BUS_FULL');
    const rest = await sell(x, ['Ada Obi', 'Uche Obi', 'Efe Obi']);
    expect(rest.map((k) => k.seat)).toEqual([1, 2, 4]);
    await expect(db.getRepository(BusTicket).insert({ tenantId: T, tripId: x, seat: 1, number: 'TKT-X', name: 'Somebody', fare: 1, token: 'x' })).rejects.toThrow(/one_person_per_seat/);
    await refused(bus.change(ada, x, { seats: 3 }, 'all'), 'SEATS_IN_USE');
    await refused(bus.changeTicket(kemi, x, rest[0].id, { seat: 2 }, 'all'), 'SEAT_TAKEN');
  });

  it('nobody boards without paying', async () => {
    const x = await trip(), [k] = await sell(x, ['Ngozi Eze'], undefined);
    await db.query('UPDATE bus_tickets SET paid_by = NULL, paid_at = NULL');
    await bus.startBoarding(kemi, x, 'all');
    await refused(bus.board(kemi, x, k.id, true, 'all'), 'NOT_PAID');
    await bus.pay(kemi, x, k.id, 'transfer', 'all');
    await refused(bus.pay(kemi, x, k.id, 'cash', 'all'), 'PAID_ALREADY');
    await bus.board(kemi, x, k.id, true, 'all');
    expect((await view(x)).passengers[0]).toMatchObject({ status: 'boarded', paidBy: 'transfer' });
  });

  it('a paid ticket is only cancelled by who may, frees the seat, and the owners hear of it', async () => {
    const x = await trip(), [k] = await sell(x, ['Ngozi Eze']);
    await refused(bus.cancelTicket(kemi, x, k.id, 'Changed plans', 'all'), 'MAY_NOT_REFUND');
    await bus.cancelTicket(ada, x, k.id, 'Changed plans', 'all');
    expect(told).toHaveLength(1);
    expect(await view(x)).toMatchObject({ sold: 0, takings: 0 });
    expect((await sell(x, ['Tunde Ade']))[0].seat).toBe(1);
  });

  it('says who holds how much ticket money, and shows a seller only their own', async () => {
    const x = await trip();
    const [ngozi] = await sell(x, ['Ngozi Eze', 'Tunde Ade']);
    await bus.sell(ada, x, { passengers: [{ name: 'Bola Kareem' }], paidBy: 'transfer' }, 'all');
    await bus.cancelTicket(ada, x, ngozi.id, 'Changed plans', 'all'); // Ada gives back what Kemi took
    const all = await bus.money(ada, {}, 'all');
    expect(all).toMatchObject({ everybody: true, tickets: 3, cash: 30000, transfer: 15000, back: 15000, cashLeft: 15000 });
    expect(all.people.map((p) => [p.name, p.cash, p.back, p.cashLeft])).toEqual([['Ada Eze', 0, 15000, -15000], ['Kemi Ojo', 30000, 0, 30000]]);
    const own = await bus.money(kemi, {}, 'all');
    expect([own.everybody, own.people.map((p) => p.name)]).toEqual([false, ['Kemi Ojo']]);
    expect((await bus.money(ada, {}, [PHC])).people).toEqual([]);
    expect((await bus.money({ ...ada, tenantId: OTHER }, {}, 'all')).people).toEqual([]);
    expect(await bus.summary(T, undefined, 'all')).toMatchObject({ onTheWay: 0, late: 0, toRefund: 0, currency: 'NGN' });
    await bus.cancel(ada, x, 'The bus broke down', 'all');
    expect(await bus.summary(T, LAG, 'all')).toMatchObject({ toRefund: 2 });
    expect(await bus.summary(T, PHC, 'all')).toMatchObject({ toRefund: 0 });
  });

  it('a cancelled trip says how many still get their money back', async () => {
    const x = await trip(), [k] = await sell(x, ['Ngozi Eze', 'Tunde Ade']);
    await bus.cancel(ada, x, 'The bus broke down', 'all');
    expect(await view(x)).toMatchObject({ status: 'cancelled', toRefund: 2 });
    await bus.cancelTicket(ada, x, k.id, 'Trip cancelled', 'all');
    expect(await view(x)).toMatchObject({ toRefund: 1, takings: 15000 });
    await refused(bus.startBoarding(kemi, x, 'all'), 'TRIP_CLOSED');
  });

  it('a bus or driver is on one trip at a time', async () => {
    const x = await trip();
    await refused(trip({ driverId: SANI, departsAt: at(8) }), 'CREW_BUSY');
    await refused(trip({ vehicleId: BUS2, departsAt: at(8) }), 'CREW_BUSY');
    await trip({ departsAt: at(14) }); // back by then
    const y = await trip({ vehicleId: null, driverId: null });
    await refused(bus.startBoarding(kemi, y, 'all'), 'NO_BUS_OR_DRIVER');
    const [k] = await sell(x, ['Ngozi Eze']);
    await bus.startBoarding(kemi, x, 'all');
    await bus.board(kemi, x, k.id, true, 'all');
    out.add(BUS); // still out with a delivery
    await refused(bus.depart(kemi, x, 'all'), 'ON_TRIP');
  });

  it('plans the same trip for some days, and keeps other branches and businesses out', async () => {
    expect((await bus.plan(ada, { lineId: line.id, departsAt: at(3), seats: 14, repeatDays: 6 }, 'all')).made).toBe(7);
    const q = { page: 1, limit: 25 } as any;
    expect((await bus.list(ada, q, 'all')).total).toBe(7);
    expect((await bus.list(ada, q, [ABJ])).total).toBe(7);
    expect((await bus.list(ada, q, [PHC])).total).toBe(0);
    expect((await bus.list({ tenantId: OTHER } as any, q, 'all')).total).toBe(0);
    const { id: x } = (await bus.list(ada, { ...q, q: 'jibowu', from: '2020-01-01', status: 'scheduled' }, 'all')).data[0];
    await refused(bus.get(ada, x, [PHC]), 'BUS_TRIP_NOT_FOUND');
    await refused(bus.sell(ada, x, { passengers: [{ name: 'Ada Obi' }] }, [ABJ]), 'OTHER_BRANCH');
    await refused(bus.get({ ...ada, tenantId: OTHER }, x, 'all'), 'BUS_TRIP_NOT_FOUND');
    await refused(bus.plan(ada, { lineId: line.id, departsAt: at(-2), seats: 4 }, 'all'), 'TIME_PASSED');
  });

  it("the passenger's page shows their own ticket and nothing about others", async () => {
    const x = await trip();
    const [k] = await bus.sell(kemi, x, { passengers: [{ name: 'Ngozi Eze', phone: '08031112222', kinName: 'Uche Eze', kinPhone: '08039998888' }, { name: 'Tunde Ade' }], paidBy: 'cash' }, 'all').then((r) => r.tickets);
    const page = await bus.page(k.token);
    expect(page).toMatchObject({ business: { name: 'Horizon Motors' }, ticket: { seat: 1, paid: true }, trip: { from: { name: 'Jibowu' }, driver: 'Musa', vehicle: { registration: 'LAG-101-XA' } } });
    expect(JSON.stringify(page)).not.toMatch(/Tunde|Bello|0803111|0803999|Uche/);
    await refused(bus.page('nobody'), 'TICKET_NOT_FOUND');
    on = false;
    await refused(bus.page(k.token), 'TICKET_NOT_FOUND');
    on = true;
    await db.getRepository(BusTrip).update(x, { status: 'arrived', arrivedAt: new Date(Date.now() - 72 * H) });
    await refused(bus.page(k.token), 'TICKET_NOT_FOUND');
  });

  describe("the driver's link", () => {
    /** On the way with Ngozi; Tunde hasn't paid. */
    const ready = async () => {
      await db.query(`UPDATE terminals SET latitude = 6.5, longitude = 3.4 WHERE name = 'Jibowu'`);
      await db.query(`UPDATE terminals SET latitude = 9.0, longitude = 7.4 WHERE name = 'Utako'`);
      const x = await trip(), [ngozi] = await sell(x, ['Ngozi Eze']), [tunde] = await sell(x, ['Tunde Ade'], undefined);
      await db.query('UPDATE bus_tickets SET paid_by = NULL, paid_at = NULL WHERE id = $1', [tunde.id]);
      return { x, ngozi, tunde, token: (await links.make(kemi, x, 'all')).token };
    };
    const away = async () => {
      const r = await ready();
      await links.startBoarding(r.token);
      await links.board(r.token, r.ngozi.id, true);
      await links.depart(r.token);
      return r;
    };
    const share = async (token: string, latitude: number, longitude: number) => {
      const { consent } = await links.open(token);
      if (consent) await links.agree(token, consent.version);
      return links.position(token, { latitude, longitude });
    };
    const map = async (trips: any = 'all') => (await tracking.map(T, { vehicles: 'all', shipments: null, drivers: 'all', trips })).items.find((i) => i.id === BUS)!;

    it('takes the driver from boarding to arrival, by the same rules as the office', async () => {
      const { x, ngozi, tunde, token } = await ready();
      const first = await links.open(token);
      expect(first).toMatchObject({ trip: { status: 'scheduled', driver: 'Musa Bello', passengers: [{ seat: 1, paid: true }, { seat: 2, paid: false }] }, you: { startBoarding: true, depart: false, share: false } });
      expect(JSON.stringify(first)).not.toMatch(/15000|paidBy|token/);
      expect((await db.query('SELECT driver_link AS l FROM bus_trips WHERE id = $1', [x]))[0].l).not.toBe(token);
      await links.startBoarding(token);
      await refused(links.board(token, tunde.id, true), 'NOT_PAID');
      await refused(links.depart(token), 'NOBODY_BOARDED');
      await links.board(token, ngozi.id, true);
      expect(await links.depart(token)).toMatchObject({ trip: { status: 'departed', passengers: [{ name: 'Ngozi Eze' }] }, you: { arrive: true, share: true } });
      expect((await view(x)).passengers.map((p: any) => p.status)).toEqual(['boarded', 'missed']);
      expect(await links.arrive(token)).toMatchObject({ trip: { status: 'arrived', passengers: [] }, you: { arrive: false, report: false }, consent: null });
      expect(out.size).toBe(0);
      await db.query(`UPDATE bus_trips SET arrived_at = now() - interval '25 hours'`);
      await refused(links.open(token), 'LINK_INVALID');
    });

    it('works for one trip and one driver only', async () => {
      const { x, token } = await ready(), other = await trip({ vehicleId: BUS2, driverId: SANI });
      const [bola] = await sell(other, ['Bola Kareem']);
      await links.startBoarding(token);
      await refused(links.board(token, bola.id, true), 'TICKET_NOT_FOUND');
      const next = (await links.make(kemi, x, 'all')).token;
      await refused(links.open(token), 'LINK_INVALID');
      await bus.change(ada, x, { note: 'Fuel in Ore' }, 'all');
      expect(await links.open(next)).toBeTruthy();
      await db.query('DELETE FROM bus_trips WHERE id = $1', [other]);
      await bus.change(ada, x, { driverId: SANI }, 'all');
      await refused(links.open(next), 'LINK_INVALID');
      await refused(links.make(kemi, x, [ABJ]), 'OTHER_BRANCH');
      const none = await trip({ vehicleId: null, driverId: null, departsAt: at(30) });
      await refused(links.make(kemi, none, 'all'), 'NO_DRIVER');
      on = false;
      await refused(links.open(next), 'LINK_INVALID');
    });

    it('takes a position only on the way and after a yes, and shows it to who is on the bus', async () => {
      const early = await ready();
      await refused(links.position(early.token, { latitude: 6.5, longitude: 3.4 }), 'NOT_ON_THE_WAY');
      await links.startBoarding(early.token);
      await links.board(early.token, early.ngozi.id, true);
      await links.depart(early.token);
      const { x, ngozi, tunde, token } = early;
      await refused(links.position(token, { latitude: 6.5, longitude: 3.4 }), 'CONSENT_NEEDED');
      await share(token, 7.75, 5.4); // half the way
      expect((await bus.page(ngozi.token)).trip.where).toMatchObject({ by: 'usual', position: { latitude: 7.75 }, destination: { latitude: 9 } });
      expect((await bus.page(tunde.token)).trip.where).toBeNull(); // missed it
      expect(await arrivals.refreshBuses()).toBe(1);
      const half = await bus.where(T, x);
      expect(half!.by).toBe('distance');
      expect((new Date(half!.arrivesAt).getTime() - Date.now()) / 60_000).toBeCloseTo(300, -1); // half of ten hours
      expect(await arrivals.refreshBuses()).toBe(0); // asked a moment ago
      await db.query(`UPDATE shipment_arrivals SET checked_at = now() - interval '16 minutes'`);
      way = { legs: [{ minutes: 270, km: 380, trafficMinutes: 12 }], path: [[7.75, 5.4], [9, 7.4]] };
      await arrivals.refreshBuses();
      expect(await bus.where(T, x)).toMatchObject({ by: 'traffic', kmLeft: 380, trafficMinutes: 12, route: way.path });
      expect(await bus.way(kemi, x, 'all')).toMatchObject({ driven: [[7.75, 5.4]], route: way.path });
      await refused(bus.way(kemi, x, [PHC]), 'BUS_TRIP_NOT_FOUND');
      await links.arrive(token);
      expect((await bus.page(ngozi.token)).trip.where).toBeNull();
      await refused(links.position(token, { latitude: 9, longitude: 7.4 }), 'NOT_ON_THE_WAY');
    });

    it('puts the bus on the map: on the road, quiet, standing still or late', async () => {
      const { x, token } = await ready();
      expect(await map()).toMatchObject({ state: 'free', trip: null });
      await links.startBoarding(token);
      expect(await map()).toMatchObject({ state: 'loading', trip: { status: 'boarding' } });
      await links.board(token, (await view(x)).passengers[0].id, true);
      await links.depart(token);
      expect((await map()).state).toBe('silent');
      await share(token, 7.75, 5.4);
      expect(await map()).toMatchObject({ state: 'on_road', driver: { fullName: 'Musa Bello' }, trip: { id: x, passengers: 1, destination: { name: 'Utako, Abuja' }, traffic: false } });
      expect(Math.abs((await map()).trip!.minutesLeft! - 300)).toBeLessThan(10);
      expect((await map([PHC])).trip).toBeNull();
      expect((await map([ABJ])).trip).toBeTruthy();
      await db.query(`UPDATE vehicle_positions SET rest_since = now() - interval '40 minutes'`);
      expect((await map()).state).toBe('stopped');
      const access: any = { vehicles: 'all', shipments: null, drivers: null, trips: 'all' };
      expect(await views.attention(T, access)).toMatchObject([{ kind: 'stopped', tripId: x, shipmentId: null, eventId: null, why: expect.stringContaining('1 passenger') }]);
      await db.query(`UPDATE bus_trips SET departs_at = now() - interval '11 hours'`);
      expect((await map()).state).toBe('late');
      expect((await views.attention(T, access))[0].why).toMatch(/should have been at Utako, Abuja 1 h/);
      expect((await tracking.map(T, { vehicles: 'all', shipments: null, drivers: null })).items.find((i) => i.id === BUS)).toMatchObject({ state: 'free', trip: null });
    });

    it('an SOS reaches the owners at once and stays until somebody handled it', async () => {
      await db.query(`INSERT INTO roles VALUES ('${id(0xc1)}','${T}',true,'[]'), ('${id(0xc2)}','${T}',false,'["passengers.run"]')`);
      await db.query(`INSERT INTO role_assignments VALUES ('${ada.userId}','${id(0xc1)}','${T}','tenant',NULL), ('${kemi.userId}','${id(0xc2)}','${T}','branches',ARRAY['${LAG}']::uuid[])`);
      const { x, token } = await away();
      await links.report(token, { kind: 'sos', latitude: 7.1, longitude: 5.1 });
      await links.report(token, { kind: 'sos' });
      expect(told).toHaveLength(1);
      expect([...new Set(told[0][1])].sort()).toEqual([ada.userId, kemi.userId].sort());
      expect(told[0][2]).toMatchObject({ title: 'SOS from Musa Bello, LAG-101-XA', href: `/trips/${x}`, email: true });
      expect((await map()).state).toBe('sos');
      const access: any = { vehicles: 'all', shipments: null, drivers: null, trips: 'all' };
      const [a] = await views.attention(T, access);
      expect(a).toMatchObject({ kind: 'sos', tripId: x, itemId: BUS });
      expect((await views.attention(T, { ...access, trips: [PHC] })).filter((e) => e.kind === 'sos')).toEqual([]);
      expect((await view(x)).problems).toMatchObject([{ id: a.eventId, title: 'SOS', latitude: 7.1 }]);
      await refused(bus.handleProblem(kemi, x, a.eventId!, 'Called him', [PHC]), 'BUS_TRIP_NOT_FOUND');
      await bus.handleProblem(kemi, x, a.eventId!, 'Called him, all is well', [LAG]);
      await refused(bus.handleProblem(kemi, x, a.eventId!, 'Again', 'all'), 'ALREADY_HANDLED');
      expect((await view(x)).problems).toEqual([]);
      await links.arrive(token);
      await refused(links.report(token, { kind: 'breakdown' }), 'TRIP_OVER');
    });
  });
});
