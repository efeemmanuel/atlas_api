/** Routes against a real Postgres database (atlas_test_routes). */
import { KnownPlace } from '../shipments/known-place.entity';
import { DataSource } from 'typeorm';
import { TenantSequence } from '../../common/sequences/sequence.entity';
import { SequencesService } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { addDays, todayIn } from '../billing/days';
import { Driver } from '../drivers/entities/driver.entity';
import { RIDER_PAY_ENTITIES } from '../rider-pay/rider-pay.entity';
import { Branch } from '../branches/entities/branch.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { ArrivalsService } from '../tracking/arrivals.service';
import { ShipmentArrival, VehiclePosition } from '../tracking/position.entity';
import { TrafficService } from '../tracking/traffic.service';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { Route } from './route.entity';
import { RoutesService } from './routes.service';

jest.setTimeout(60_000);
const code = (c: string) => ({ response: { code: c } });
const SEES = { drivers: true, vehicles: true };

describe('Routes (real database)', () => {
  let db: DataSource, routes: RoutesService, shipments: ShipmentsService, arrivals: ArrivalsService;
  let T: string, OTHER: string, user: any, musa: string, emeka: string, truck: string, van: string, today: string, tomorrow: string;
  const IKEJA = '00000000-0000-4000-8000-0000000000b1', LEKKI = '00000000-0000-4000-8000-0000000000b2';
  let env: Record<string, string> = {}, n = 0;
  const repo = (e: any) => db.getRepository<any>(e);
  const crew = (entity: any) => ({
    get: (_t: string, id: string) => repo(entity).findOneBy({ id }),
    assertAssignable: async (_t: string, id: string, _day?: string, later = false) => { if (!later && (await repo(entity).findOneBy({ id })).availability === 'on_trip') throw Object.assign(new Error(), code('ON_TRIP')); },
    markOnTrip: (m: any, _t: string, id: string) => m.update(entity, id, { availability: 'on_trip' }),
    markAvailable: (m: any, _t: string, id: string) => m.update(entity, id, { availability: 'available' }),
  });
  /** A delivery straight north of Ikeja, so many hundredths of a degree away. */
  const north = async (steps: number, more: any = {}) => {
    const s = await repo(Shipment).save({ tenantId: T, number: `SHP-${++n}`, branchId: IKEJA, receiverName: `Customer ${n}`, destinationAddress: { line1: `${n} North Road`, city: 'Ikeja', latitude: 6.6 + steps / 100, longitude: 3.35 }, ...more });
    await repo(ShipmentLine).save({ tenantId: T, shipmentId: s.id, lineNumber: 1, description: 'Parcel', quantityPlanned: 1, batches: [] });
    return s.id as string;
  };
  const form = (shipmentIds: string[], more: any = {}): any => ({ day: today, time: '08:00', branchId: IKEJA, shipmentIds, driverId: musa, vehicleId: truck, ...more });
  const at = (id: string) => repo(Shipment).findOneBy({ id });
  const drops = (p: any) => p.stops.map((s: any) => s.shipmentId);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_routes', [KnownPlace, ...RIDER_PAY_ENTITIES, Tenant, User, PlatformAdmin, Route, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason, ShipmentArrival, VehiclePosition, Driver, Vehicle, Branch, OrganisationSettings, TenantSequence]);
    [T, OTHER] = (await repo(Tenant).save(['Bello Foods', 'Okoro Foods'].map((name) => ({ name, slug: name.toLowerCase().replace(' ', '-'), countryCode: 'NG', country: 'NG' })))).map((t: any) => t.id);
    for (const tenantId of [T, OTHER]) await repo(OrganisationSettings).save({ tenantId, tradingName: 'Bello Foods', country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', language: 'en', settings: {} });
    user = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@bellofoods.com' };
    await repo(Branch).save([{ id: IKEJA, tenantId: T, code: 'IKJ', name: 'Ikeja', status: 'active', address: { line1: '1 Allen Avenue', latitude: 6.6, longitude: 3.35 } }, { id: LEKKI, tenantId: T, code: 'LEK', name: 'Lekki', status: 'active', address: { line1: '2 Admiralty Way' } }]);
    const driver = (fullName: string, i: number) => repo(Driver).save({ tenantId: T, branchId: IKEJA, code: `D${i}`, fullName, phone: '+2348030000000', licenceNumber: `L${i}`, licenceExpiresAt: '2032-01-01', employmentType: 'employee' });
    const vehicle = (registrationNumber: string, i: number) => repo(Vehicle).save({ tenantId: T, branchId: IKEJA, code: `V${i}`, registrationNumber, type: 'truck', ownership: 'owned' });
    [musa, emeka, truck, van] = (await Promise.all([driver('Musa Sani', 1), driver('Emeka Obi', 2), vehicle('KJA-1', 1), vehicle('KJA-2', 2)])).map((x) => x.id);
    today = todayIn('Africa/Lagos');
    tomorrow = addDays(today, 1);
    const settings = { getOperational: async () => ({}) };
    const sequences = new SequencesService(db), audit: any = { record: jest.fn() };
    shipments = new ShipmentsService(db, repo(Shipment), repo(ShipmentLine), repo(ShipmentEvent), repo(ShipmentReason), crew(Driver) as any, crew(Vehicle) as any, settings as any, sequences, audit, { tell: async () => undefined } as any);
    const traffic = new TrafficService({ get: (k: string) => env[k] } as any);
    routes = new RoutesService(db, shipments, crew(Vehicle) as any, traffic, sequences, audit);
    arrivals = new ArrivalsService(db, traffic);
  });
  afterAll(() => db?.destroy());
  afterEach(() => jest.restoreAllMocks());
  beforeEach(async () => {
    env = {};
    await db.query('TRUNCATE shipments, shipment_lines, shipment_events, routes, shipment_arrivals, vehicle_positions');
    await db.query(`UPDATE drivers SET availability = 'available'; UPDATE vehicles SET availability = 'available'`);
  });

  it('puts the stops in the best order, says what that saves, and when each is reached', async () => {
    const [far, near, middle] = [await north(9), await north(3), await north(6)];
    const p = await routes.preview(T, form([far, near, middle], { comesBack: false }), 'all');
    expect(drops(p)).toEqual([near, middle, far]);
    expect(p).toMatchObject({ source: 'guess', ownOrder: false, trafficMinutes: 0, backAt: null, late: [], otherRoutes: [] });
    expect(p.difference.km).toBeGreaterThan(5);
    // 3.3 km straight is 4.4 by road: 7 minutes; then 15 minutes at the stop and 7 more.
    const minutes = p.stops.map((s) => Math.round((+new Date(s.arrivesAt!) - +new Date(`${today}T07:00:00Z`)) / 60_000));
    expect(minutes).toEqual([7, 28, 50]);
    const own = await routes.preview(T, form([far, near, middle], { comesBack: false, order: [far, near, middle].map((shipmentId) => ({ shipmentId, kind: 'drop' })) }), 'all');
    expect(drops(own)).toEqual([far, near, middle]);
    expect(own.ownOrder).toBe(true);
    expect(own.difference.km).toBe(p.difference.km);
    await expect(routes.preview(T, form([far, near], { order: [{ shipmentId: far, kind: 'drop' }] }), 'all')).rejects.toMatchObject(code('ROUTE_WRONG_ORDER'));
  });

  it('two shipments for one door are one stop; one without a place on the map comes last, without a time', async () => {
    const [a, lost, b] = [await north(3), await north(0, { destinationAddress: { line1: 'Behind the market' } }), await north(3)];
    const p = await routes.preview(T, form([a, lost, b]), 'all');
    expect(p.stops[0].arrivesAt).toBe(p.stops[1].arrivesAt);
    expect(p.stops[2]).toMatchObject({ shipmentId: lost, arrivesAt: null, km: null });
  });

  it('fetches the goods at the client first when they are picked up there', async () => {
    const here = await north(2), there = await north(-1, { pickupAddress: { line1: '9 Wharf Road', city: 'Apapa', latitude: 6.45, longitude: 3.36 } });
    const p = await routes.preview(T, form([here, there]), 'all');
    const kinds = p.stops.map((s) => `${s.kind}${s.shipmentId === there ? ' there' : ' here'}`);
    expect(kinds.indexOf('pickup there')).toBeLessThan(kinds.indexOf('drop there'));
    expect(p.stops.find((s) => s.kind === 'pickup')!.address).toBe('9 Wharf Road, Apapa');
    const wrong = [{ shipmentId: there, kind: 'drop' }, { shipmentId: there, kind: 'pickup' }, { shipmentId: here, kind: 'drop' }];
    await expect(routes.preview(T, form([here, there], { order: wrong }), 'all')).rejects.toMatchObject(code('ROUTE_WRONG_ORDER'));
    await expect(routes.preview(T, form([here], { branchId: LEKKI }), 'all')).rejects.toMatchObject(code('START_NOT_ON_MAP'));
  });

  it('gives the whole route to one crew; it leaves and comes home as one', async () => {
    const [a, b] = [await north(5), await north(2)];
    const { id } = await routes.create(user, form([a, b]), 'all');
    expect(await at(b)).toMatchObject({ routeId: id, routeStop: 1, status: 'assigned', driverId: musa, vehicleId: truck });
    expect(await at(a)).toMatchObject({ routeStop: 2 });
    await expect(routes.create(user, form([a]), 'all')).rejects.toMatchObject(code('SHIPMENT_ON_ROUTE'));
    expect(await routes.get(T, id, 'all', SEES)).toMatchObject({ status: 'planned', number: 'RTE-00001', driver: 'Musa Sani', shipments: 2, delivered: 0 });
    await routes.dispatch(user, id, 'all');
    expect((await repo(Driver).findOneBy({ id: musa })).availability).toBe('on_trip');
    await expect(routes.change(user, id, form([a]), 'all')).rejects.toMatchObject(code('ROUTE_LEFT'));
    await expect(routes.cancel(user, id, 'all')).rejects.toMatchObject(code('ROUTE_LEFT'));
    await shipments.deliver(user, b, {} as any, 'all');
    expect((await repo(Driver).findOneBy({ id: musa })).availability).toBe('on_trip');
    expect(await routes.get(T, id, 'all', SEES)).toMatchObject({ status: 'on_road', delivered: 1 });
    await shipments.deliver(user, a, {} as any, 'all');
    expect((await repo(Driver).findOneBy({ id: musa })).availability).toBe('available');
    expect((await repo(Vehicle).findOneBy({ id: truck })).availability).toBe('available');
    const done = await routes.list(T, { page: 1, limit: 20, status: 'done' } as any, 'all', SEES);
    expect(done).toMatchObject({ total: 1, counts: { planned: 0, on_road: 0, done: 1, cancelled: 0 } });
  });

  it('nothing leaves when one of them can not', async () => {
    const [a, b] = [await north(5), await north(2)];
    const { id } = await routes.create(user, form([a, b]), 'all');
    const real = shipments.dispatchIn.bind(shipments);
    jest.spyOn(shipments, 'dispatchIn').mockImplementation(async (m, u, s, l, sc) => { if (s === a) throw new Error('not ready'); return real(m, u, s, l, sc); });
    await expect(routes.dispatch(user, id, 'all')).rejects.toThrow('not ready');
    expect([(await at(a)).status, (await at(b)).status]).toEqual(['assigned', 'assigned']);
    expect((await repo(Driver).findOneBy({ id: musa })).availability).toBe('available');
  });

  it('changing puts shipments on and off and passes the rest to the new crew; cancelling frees them', async () => {
    const [a, b, c] = [await north(5), await north(2), await north(4)];
    const { id } = await routes.create(user, form([a, b]), 'all');
    await routes.change(user, id, form([b, c], { driverId: emeka, vehicleId: van, comesBack: false }), 'all');
    expect(await at(a)).toMatchObject({ routeId: null, driverId: null, status: 'draft', provision: null });
    expect(await at(b)).toMatchObject({ routeId: id, driverId: emeka, vehicleId: van });
    expect(await at(c)).toMatchObject({ routeId: id, driverId: emeka, routeStop: 2 });
    await routes.cancel(user, id, 'all');
    expect([(await at(b)).status, (await at(c)).routeId]).toEqual(['draft', null]);
    expect(await routes.get(T, id, 'all', SEES)).toMatchObject({ status: 'cancelled', stops: [] });
    await expect(routes.change(user, id, form([b]), 'all')).rejects.toMatchObject(code('ROUTE_LEFT'));
  });

  it('a crew out today can be planned for tomorrow, not given something else today', async () => {
    const [a, b, c, d] = [await north(5), await north(2), await north(4), await north(3)];
    const first = await routes.create(user, form([a]), 'all');
    await routes.dispatch(user, first.id, 'all');
    const next = await routes.create(user, form([b], { day: tomorrow }), 'all');
    await expect(routes.dispatch(user, next.id, 'all')).rejects.toMatchObject(code('ROUTE_OTHER_DAY'));
    await expect(routes.create(user, form([c], { vehicleId: van }), 'all')).rejects.toMatchObject(code('DRIVER_BUSY'));
    // Emeka is only planned for tomorrow: today he can still take another delivery.
    await routes.create(user, form([c], { day: tomorrow, driverId: emeka, vehicleId: van }), 'all');
    await shipments.assign(user, d, { provision: 'internal', driverId: emeka, vehicleId: van } as any, 'all');
    expect((await at(d)).status).toBe('assigned');
    await expect(routes.create(user, form([await north(1)], { day: addDays(today, -1) }), 'all')).rejects.toMatchObject(code('ROUTE_IN_PAST'));
  });

  it('a second round on the same day is allowed and said', async () => {
    const first = await routes.create(user, form([await north(5)]), 'all');
    const later = form([await north(2)], { time: '15:00' });
    expect((await routes.preview(T, later, 'all')).otherRoutes).toEqual([(await routes.get(T, first.id, 'all', SEES)).number]);
    await expect(routes.create(user, later, 'all')).resolves.toBeDefined();
  });

  it('two people planning the same shipment at once: one gets it', async () => {
    const [a, b] = [await north(5), await north(2)];
    const got = await Promise.allSettled([routes.create(user, form([a, b]), 'all'), routes.create(user, form([b, a], { driverId: emeka, vehicleId: van }), 'all')]);
    expect(got.map((g) => g.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await repo(Route).count()).toBe(1);
  });

  it('a shipment given to somebody else leaves the route', async () => {
    const [a, b] = [await north(5), await north(2)];
    const { id } = await routes.create(user, form([a, b]), 'all');
    await shipments.assign(user, a, { provision: 'internal', driverId: emeka, vehicleId: van } as any, 'all');
    expect(await at(a)).toMatchObject({ routeId: null, driverId: emeka });
    expect(await routes.get(T, id, 'all', SEES)).toMatchObject({ shipments: 1, stops: [{ shipmentId: b }] });
  });

  it('asks TomTom once for the whole way, and works on when it fails', async () => {
    env.TOMTOM_API_KEY = 'secret-key';
    const [a, b] = [await north(5), await north(2)];
    const l = (s: number, m: number, d: number) => ({ summary: { travelTimeInSeconds: s, lengthInMeters: m, trafficDelayInSeconds: d }, points: [{ latitude: 6.6, longitude: 3.35 }, { latitude: 6.62, longitude: 3.35 }] });
    const fetch = jest.spyOn(global, 'fetch').mockImplementation(async () => Response.json({ routes: [{ summary: {}, legs: [l(600, 4000, 120), l(1200, 6000, 300), l(1800, 9000, 0)] }] }));
    const p = await routes.preview(T, form([a, b], { day: tomorrow }), 'all');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toMatch(/6\.6,3\.35:6\.62,3\.35:6\.65,3\.35:6\.6,3\.35\/json.*travelMode=truck.*departAt=/);
    expect(p).toMatchObject({ source: 'traffic', km: 19, minutes: 60, trafficMinutes: 7 });
    expect(p.path!.length).toBe(6);
  });

  it('on the road, the time of each stop counts the stops before it', async () => {
    const [a, b] = [await north(5), await north(2)];
    const { id } = await routes.create(user, form([a, b]), 'all');
    await routes.dispatch(user, id, 'all');
    await repo(VehiclePosition).save({ tenantId: T, shipmentId: a, vehicleId: truck, latitude: 6.6, longitude: 3.35, seenAt: new Date() });
    expect(await arrivals.refresh()).toBe(2);
    expect(await arrivals.refresh()).toBe(0);
    const left = async (s: string) => Math.round((+(await repo(ShipmentArrival).findOneBy({ shipmentId: s })).arrivesAt - Date.now()) / 60_000);
    expect(await left(b)).toBeLessThan(7);
    expect(await left(a)).toBeGreaterThan(24);
    await shipments.deliver(user, b, {} as any, 'all');
    await db.query(`UPDATE shipment_arrivals SET checked_at = now() - interval '1 hour'`);
    expect(await arrivals.refresh()).toBe(1);
    expect(await left(a)).toBeLessThan(13);
  });

  it('suggests which deliveries go together, with the reasons, and one accepted becomes a route', async () => {
    const [a, b, south, later, lost] = [await north(9), await north(10), await north(-9), await north(5, { expectedDeliveryTo: tomorrow }), await north(5, { destinationAddress: { line1: 'Somewhere' } })];
    const q = { day: today, time: '08:00', branchId: IKEJA };
    const r = await routes.suggest(T, q, 'all', SEES);
    expect(r.routes.map((x) => [...x.shipmentIds].sort())).toEqual([[a, b].sort(), [south]]);
    expect(new Set(r.routes.map((x) => x.driverId)).size).toBe(2);
    expect(r.routes[0].why[0]).toMatch(/^2 deliveries in one trip of/);
    expect(r.routes[0].saves.km).toBeGreaterThan(20);
    expect(r.left.map((l) => [l.id, l.why]).sort()).toEqual([[later, 'Due on a later day.'], [lost, 'Its address is not on the map yet.']].sort());
    expect(await repo(Route).count()).toBe(0);
    const blind = await routes.suggest(T, q, 'all', { drivers: false, vehicles: false });
    expect([blind.routes[0].driver, blind.routes[0].driverId, blind.routes[0].vehicle, JSON.stringify(blind.routes[0].why)]).toEqual([null, null, null, expect.not.stringMatching(/Musa|Emeka|KJA/)]);

    const { id } = await routes.create(user, { ...q, shipmentIds: r.routes[0].shipmentIds, driverId: r.routes[0].driverId, vehicleId: r.routes[0].vehicleId, suggested: true }, 'all');
    expect(await repo(Route).findOneBy({ id })).toMatchObject({ suggested: true, createdBy: user.userId });
    const next = await routes.suggest(T, q, 'all', SEES);
    expect([next.free, next.routes.map((x) => x.shipmentIds)]).toEqual([{ vehicles: 1, drivers: 1 }, [[south]]]); // that crew has a route now
    await expect(routes.suggest(T, q, [LEKKI], SEES)).rejects.toMatchObject(code('BRANCH_NOT_FOUND'));
    expect((await routes.suggest(T, { ...q, day: tomorrow }, 'all', SEES)).free).toEqual({ vehicles: 2, drivers: 2 });
  });

  it('gives a trip to who knows the area, and says so', async () => {
    await Promise.all([1, 2, 3, 4].map((i) => north(9 + i / 100, { driverId: emeka, status: 'delivered', deliveredAt: new Date(Date.now() - 86_400_000) })));
    const [a, b, south] = [await north(9), await north(10), await north(-9)];
    const { routes: [first, second] } = await routes.suggest(T, { day: today, time: '08:00', branchId: IKEJA }, 'all', SEES);
    expect([first.shipmentIds.sort(), first.driver, second.shipmentIds, second.driver]).toEqual([[a, b].sort(), 'Emeka Obi', [south], 'Musa Sani']);
    expect(first.why).toContain('Emeka Obi delivered near these places 4 times in the last three months.');
    expect(second.why.join()).not.toMatch(/near these places/);
  });

  it('stays inside the business, the branches and what a person may see', async () => {
    const a = await north(5);
    const { id } = await routes.create(user, form([a]), 'all');
    await expect(routes.get(OTHER, id, 'all', SEES)).rejects.toMatchObject(code('ROUTE_NOT_FOUND'));
    await expect(routes.get(T, id, [LEKKI], SEES)).rejects.toMatchObject(code('ROUTE_NOT_FOUND'));
    await expect(routes.cancel({ ...user, tenantId: OTHER }, id, 'all')).rejects.toMatchObject(code('ROUTE_NOT_FOUND'));
    await expect(routes.dispatch(user, id, [LEKKI])).rejects.toMatchObject(code('ROUTE_NOT_FOUND'));
    expect((await routes.list(T, { page: 1, limit: 20 } as any, [LEKKI], SEES)).total).toBe(0);
    const b = await north(4);
    await expect(routes.preview(T, form([b]), [LEKKI])).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'));
    expect((await routes.waiting(T, {}, 'all')).data.map((s) => s.id)).toEqual([b]);
    expect((await routes.waiting(T, {}, 'all')).starts.map((s) => s.name)).toEqual(['Ikeja', 'Lekki']);
    expect((await routes.waiting(T, {}, [LEKKI])).starts).toMatchObject([{ name: 'Lekki', onMap: false }]);
    expect((await routes.waiting(T, { routeId: id }, 'all')).data.map((s) => s.id)).toEqual([a, b]);
    const blind = { drivers: false, vehicles: false };
    expect(await routes.get(T, id, 'all', blind)).toMatchObject({ driver: null, vehicle: null, driverId: null });
    expect((await routes.list(T, { page: 1, limit: 20, search: 'Musa' } as any, 'all', blind)).total).toBe(0);
    expect((await routes.list(T, { page: 1, limit: 20, search: 'Musa' } as any, 'all', SEES)).total).toBe(1);
  });
});
