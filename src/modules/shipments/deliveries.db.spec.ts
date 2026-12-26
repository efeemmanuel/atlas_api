/** Deliveries without an order, and the day's list, against a real Postgres database (atlas_test_deliveries). */
import { randomUUID } from 'crypto';
import { BUS_ENTITIES, BusLine, BusTrip, Terminal } from '../passengers/bus.entity';
import { WAYBILL_ENTITIES } from '../waybills/waybill.entity';
import { SalesInvoice, SalesInvoiceLine } from '../invoices/invoice.entity';
import { ROAD_ENTITIES } from '../road/road.entity';
import { DataSource } from 'typeorm';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { TenantModule } from '../settings/entities/tenant-module.entity';
import { HIRE_ENTITIES } from '../hires/hire.entity';
import { openTestDb } from '../../common/testing/test-db';
import { Branch } from '../branches/entities/branch.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { Location } from '../locations/entities/location.entity';
import { Order } from '../orders/order.entity';
import { Partner } from '../partners/entities/partner.entity';
import { Product } from '../products/entities/product.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { SettingsService } from '../settings/settings.service';
import { ShipmentArrival } from '../tracking/position.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { VehiclesService } from '../vehicles/vehicles.service';
import { DriversService } from '../drivers/drivers.service';
import { withAssigned } from '../vehicles/assigned';
import { withNow } from '../vehicles/on-the-road';
import { DeliveriesService } from './deliveries.service';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason } from './shipment.entity';
import { ShipmentsService } from './shipments.service';

jest.setTimeout(60_000);
const T = '00000000-0000-4000-8000-0000000000aa', OTHER = '00000000-0000-4000-8000-0000000000ab';
const user = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@okororiders.com' };
const code = (c: string) => ({ response: { code: c } });
const ALL = new Map(['partners.view', 'drivers.view', 'vehicles.view'].map((k) => [k, 'all' as const]));

describe('Direct deliveries (real database)', () => {
  let db: DataSource, shipments: ShipmentsService, deliveries: DeliveriesService;
  let IKEJA: string, LEKKI: string, musa: string, emeka: string, bike: string, van: string, ngozi: string, theirs: string, today: string;
  const repo = (e: any) => db.getRepository<any>(e);
  const free = async (id: string, entity: any) => (await repo(entity).findOneBy({ id })).availability;

  /** Like the real services: nobody already on a trip can take another. */
  const crew = (entity: any) => ({
    get: async (_t: string, id: string) => ({ fullName: 'Musa Sani', registrationNumber: 'LSR-1', id }),
    assertAssignable: async (_t: string, id: string, _on?: string, later?: boolean) => { if (!later && (await free(id, entity)) === 'on_trip') throw Object.assign(new Error(), { response: { code: 'ON_TRIP' } }); },
    markOnTrip: (m: any, _t: string, id: string) => m.update(entity, id, { availability: 'on_trip' }),
    markAvailable: (m: any, _t: string, id: string) => m.update(entity, id, { availability: 'available' }),
  });
  const make = (more: object = {}) => shipments.createDirect(user, { branchId: IKEJA, customerId: ngozi, receiverName: 'Tunde Bello', receiverPhone: '0803 111 2222', address: { line1: '4 Allen Avenue', city: 'Ikeja', latitude: 6.6, longitude: 3.35 }, pickup: { line1: '9 Broad Street' }, items: [{ description: 'Box of shoes', quantity: 2 }, { description: 'Letter', quantity: 1 }], ...more } as any);
  const day = (q: object = {}, access: any = ALL, scope: any = 'all') => deliveries.day(T, q as any, access, scope);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_deliveries', [...BUS_ENTITIES, ...WAYBILL_ENTITIES, SalesInvoice, SalesInvoiceLine, ...ROAD_ENTITIES, ...HIRE_ENTITIES, TenantModule, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason, ShipmentArrival, Branch, Driver, Vehicle, Location, Order, Partner, Product, OrganisationSettings, TenantSequence]);
    await repo(OrganisationSettings).save({ tenantId: T, tradingName: 'Okoro Riders', country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', language: 'en', settings: {} });
    IKEJA = (await repo(Branch).save({ tenantId: T, code: 'IKJ', name: 'Ikeja', status: 'active' })).id;
    LEKKI = (await repo(Branch).save({ tenantId: T, code: 'LEK', name: 'Lekki', status: 'active' })).id;
    const driver = (fullName: string, n: number) => repo(Driver).save({ tenantId: T, branchId: IKEJA, code: `DRV-${n}`, fullName, phone: '+2348030000000', licenceNumber: `L${n}`, licenceExpiresAt: '2030-01-01', employmentType: 'employee' });
    const vehicle = (registrationNumber: string, type: string, n: number) => repo(Vehicle).save({ tenantId: T, branchId: IKEJA, code: `VEH-${n}`, registrationNumber, type, ownership: 'owned' });
    [musa, emeka, bike, van] = (await Promise.all([driver('Musa Sani', 1), driver('Emeka Obi', 2), vehicle('LSR-1', 'motorbike', 1), vehicle('LSR-2', 'van', 2)])).map((x) => x.id);
    ngozi = (await repo(Partner).save({ tenantId: T, code: 'CUS-1', name: 'Mama Ngozi', type: 'business', isCustomer: true, status: 'active' })).id;
    theirs = (await repo(Partner).save({ tenantId: OTHER, code: 'CUS-1', name: 'Not ours', type: 'business', isCustomer: true, status: 'active' })).id;
    [{ today }] = await db.query(`SELECT (now() AT TIME ZONE 'Africa/Lagos')::date::text AS today`);
    const settings = { getOperational: async () => ({ proofOfDeliveryRequired: false }), isModuleEnabled: async () => false, getOrganisation: async () => ({ country: 'NG' }), normalisePhone: SettingsService.prototype.normalisePhone };
    const nothing: any = new Proxy({}, { get: (_t, k) => () => { throw new Error(`${String(k)} must not be called for a direct delivery`); } });
    shipments = new ShipmentsService(db, repo(Shipment), repo(ShipmentLine), repo(ShipmentEvent), repo(ShipmentReason), nothing, crew(Driver) as any, crew(Vehicle) as any, nothing, nothing, settings as any, new SequencesService(db), { record: jest.fn() } as any, { tell: async () => undefined } as any);
    deliveries = new DeliveriesService(db, settings as any);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    await db.query(`TRUNCATE shipments, shipment_lines, shipment_events`);
    await db.query(`UPDATE drivers SET availability = 'available'; UPDATE vehicles SET availability = 'available'`);
  });

  it('goes from the form to delivered without orders, transfers or stock', async () => {
    const s = await make({ deliverOn: today, driverId: musa, vehicleId: bike });
    expect(s).toMatchObject({ sourceType: 'direct', status: 'assigned', orderId: null, receiverPhone: '+2348031112222', pickupAddress: { line1: '9 Broad Street' }, destinationAddress: { country: 'NG', latitude: 6.6 } });
    expect(s.lines).toMatchObject([{ productId: null, description: 'Box of shoes', quantityPlanned: 2 }, { description: 'Letter' }]);
    await shipments.dispatch(user, s.id, undefined);
    expect(await free(musa, Driver)).toBe('on_trip');
    const done = await shipments.deliver(user, s.id, { lines: [{ lineId: s.lines[0].id, quantity: 1 }] });
    expect(done).toMatchObject({ status: 'delivered', onTime: true });
    expect(done.lines.map((l) => l.quantityDelivered)).toEqual([1, 1]);
    expect(await free(musa, Driver)).toBe('available');
  });

  it('a rider takes many deliveries on one bike, and is free after the last one', async () => {
    const [a, b] = [await make({ driverId: musa, vehicleId: bike }), await make({ driverId: musa, vehicleId: bike })];
    await expect(make({ driverId: musa, vehicleId: van })).rejects.toMatchObject(code('DRIVER_BUSY'));
    await expect(make({ driverId: emeka, vehicleId: bike })).rejects.toMatchObject(code('VEHICLE_BUSY'));
    expect(await deliveries.riders(T, ALL, [IKEJA])).toEqual([{ driverId: musa, driver: 'Musa Sani', vehicleId: bike, vehicle: 'LSR-1', vehicleType: 'motorbike', open: 2 }]);
    expect([await deliveries.riders(T, ALL, [LEKKI]), await deliveries.riders(T, new Map(), 'all')]).toEqual([[], []]);
    await shipments.dispatch(user, a.id, undefined);
    await shipments.dispatch(user, b.id, undefined);
    const c = await make({ driverId: musa, vehicleId: bike }); // one more, while already on the road
    await shipments.dispatch(user, c.id, undefined);
    await shipments.deliver(user, a.id, {});
    expect(await free(musa, Driver)).toBe('on_trip');
    // The last two at the same moment.
    await Promise.all([shipments.deliver(user, b.id, {}), shipments.deliver(user, c.id, {})]);
    expect([await free(musa, Driver), await free(bike, Vehicle)]).toEqual(['available', 'available']);
  });

  it('says who is out with which vehicle, and for whom, to people who may know', async () => {
    const [a, b] = [await make({ driverId: musa, vehicleId: bike }), await make({ driverId: musa, vehicleId: bike, customerId: undefined })];
    const all = { has: () => true }, rows = [{ id: bike }, { id: van }];
    expect(await withNow(db, T, 'vehicle', rows, all)).toEqual([{ id: bike, now: null }, { id: van, now: null }]); // nothing has left yet
    await shipments.dispatch(user, a.id, undefined);
    await shipments.dispatch(user, b.id, undefined);
    const now = { driver: { id: musa, name: 'Musa Sani' }, vehicle: { id: bike, registration: 'LSR-1', type: 'motorbike' }, deliveries: 2, clients: ['Mama Ngozi'] };
    expect(await withNow(db, T, 'vehicle', rows, all)).toEqual([{ id: bike, now }, { id: van, now: null }]);
    expect(await withNow(db, T, 'driver', [{ id: musa }], all)).toEqual([{ id: musa, now }]);
    expect(await withNow(db, T, 'driver', [{ id: musa }], new Map([['drivers.view', 'all']]))).toEqual([{ id: musa, now: { driver: now.driver } }]);
    expect(await withNow(db, OTHER, 'vehicle', rows, all)).toEqual([{ id: bike, now: null }, { id: van, now: null }]);
    await shipments.deliver(user, a.id, {});
    await shipments.deliver(user, b.id, {});
    expect((await withNow(db, T, 'vehicle', rows, all))[0].now).toBeNull();
    // The same for a bus on the way with passengers.
    const [from, to] = await db.getRepository(Terminal).save([{ tenantId: T, branchId: randomUUID(), name: 'Jibowu', city: 'Lagos' }, { tenantId: T, branchId: randomUUID(), name: 'Utako', city: 'Abuja' }]);
    const line = await db.getRepository(BusLine).save({ tenantId: T, fromId: from.id, toId: to.id, fare: 1, minutes: 60 });
    const trip = await db.getRepository(BusTrip).save({ tenantId: T, number: 'TRP-1', lineId: line.id, branchId: from.branchId, toBranchId: to.branchId, departsAt: new Date(), minutes: 60, fare: 1, seats: 14, vehicleId: van, driverId: musa, status: 'departed', departedAt: new Date() });
    expect((await withNow(db, T, 'vehicle', rows, all))[1].now).toMatchObject({ driver: { name: 'Musa Sani' }, trip: { id: trip.id, to: 'Utako', passengers: 0 } });
    expect((await withNow(db, T, 'driver', [{ id: musa }], new Map([['drivers.view', 'all']])))[0].now).toEqual({ driver: { id: musa, name: 'Musa Sani' } });
    await db.getRepository(BusTrip).delete(trip.id);
  });

  it('gives a vehicle to one driver to keep, and moves them only when asked', async () => {
    const audit = { record: jest.fn() } as any, none: any = {};
    const service = new VehiclesService(repo(Vehicle), none, none, none, audit);
    const all = { has: () => true };
    const has = async () => (await withAssigned(db, T, 'vehicle', [{ id: bike }, { id: van }], all)).map((x: any) => x.assigned?.name ?? null);
    expect(await has()).toEqual([null, null]);
    await service.assignDriver(user, bike, { driverId: musa });
    expect(await has()).toEqual(['Musa Sani', null]);
    expect(await withAssigned(db, T, 'driver', [{ id: musa }, { id: emeka }], all)).toMatchObject([{ assigned: { id: bike, registration: 'LSR-1', type: 'motorbike' } }, { assigned: null }]);
    expect(await withAssigned(db, T, 'driver', [{ id: musa }], { has: () => false })).toEqual([{ id: musa }]);
    expect((await withAssigned(db, OTHER, 'vehicle', [{ id: bike }], all))[0].assigned).toBeNull();
    // Has one already.
    await expect(service.assignDriver(user, van, { driverId: musa })).rejects.toMatchObject({ response: { code: 'DRIVER_HAS_VEHICLE', message: 'Musa Sani already has LSR-1.' } });
    await service.assignDriver(user, van, { driverId: musa, move: true });
    expect(await has()).toEqual([null, 'Musa Sani']);
    // Two people at once: one vehicle in the end.
    await Promise.allSettled([service.assignDriver(user, bike, { driverId: emeka }), service.assignDriver(user, van, { driverId: emeka })]);
    expect((await has()).filter((n) => n === 'Emeka Obi')).toHaveLength(1);
    // Not outside their branches, nor other businesses.
    await expect(service.assignDriver(user, bike, { driverId: musa, move: true }, 'all', [LEKKI])).rejects.toMatchObject(code('DRIVER_NOT_FOUND'));
    await expect(service.assignDriver({ ...user, tenantId: OTHER }, bike, { driverId: musa })).rejects.toMatchObject(code('VEHICLE_NOT_FOUND'));
    // Somebody who left keeps nothing, and can't be given one.
    await service.assignDriver(user, bike, { driverId: emeka, move: true });
    const drivers = new DriversService(repo(Driver), none, none, none, audit);
    await drivers.deactivate(user, emeka);
    expect((await has())[0]).toBeNull();
    await expect(service.assignDriver(user, bike, { driverId: emeka })).rejects.toMatchObject(code('DRIVER_NOT_ACTIVE'));
    await repo(Driver).update({ id: emeka }, { status: 'active' });
    await service.assignDriver(user, van, { driverId: null });
    expect(await has()).toEqual([null, null]);
  });

  it('can be put right until it leaves', async () => {
    const s = await make({ driverId: musa, vehicleId: bike });
    const fix = { receiverName: 'Tunde Bello', address: { line1: '5 Allen Avenue' }, items: [{ description: 'Box of shoes', quantity: 3 }] };
    const fixed = await shipments.updateDirect(user, s.id, fix);
    expect(fixed).toMatchObject({ status: 'assigned', driverId: musa, receiverPhone: null, pickupAddress: null, destinationAddress: { line1: '5 Allen Avenue' }, lines: [{ id: s.lines[0].id, quantityPlanned: 3 }] });
    expect(fixed.lines).toHaveLength(1);
    await expect(shipments.updateDirect(user, s.id, fix, [LEKKI])).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'));
    await shipments.dispatch(user, s.id, undefined);
    await expect(shipments.updateDirect(user, s.id, fix)).rejects.toMatchObject(code('SHIPMENT_NOT_DRAFT'));
  });

  it('failed goods go back to the sender', async () => {
    const s = await make({ driverId: musa, vehicleId: bike });
    await shipments.dispatch(user, s.id, undefined);
    const why = (await shipments.listReasons(T, 'failure' as any))[0].id;
    await shipments.fail(user, s.id, why, undefined);
    const back = await shipments.returnGoods(user, s.id, undefined, false, 'Shop closed');
    expect(back.events.at(-1)).toMatchObject({ toStatus: 'returned', note: 'Back to the sender: Shop closed' });
    expect(await free(bike, Vehicle)).toBe('available');
  });

  it("refuses other people's branches and customers, and saves nothing when the rider can't take it", async () => {
    await expect(shipments.createDirect(user, { branchId: IKEJA, receiverName: 'X', address: { line1: 'Y' }, items: [] } as any, [LEKKI])).rejects.toMatchObject(code('BRANCH_NOT_ALLOWED'));
    await expect(make({ customerId: theirs })).rejects.toMatchObject(code('CUSTOMER_NOT_FOUND'));
    await expect(make({ driverId: musa })).rejects.toMatchObject(code('ASSIGNMENT_INCOMPLETE'));
    await db.query(`UPDATE drivers SET availability = 'on_trip' WHERE id = $1`, [emeka]);
    await expect(make({ driverId: emeka, vehicleId: van })).rejects.toMatchObject(code('ON_TRIP'));
    expect(await repo(Shipment).count()).toBe(0);
  });

  it("the day's list has everything in a row, and yesterday's open ones stay on today", async () => {
    const plus = (n: number) => new Date(Date.parse(today) + n * 86_400_000).toISOString().slice(0, 10);
    const now = await make({ deliverOn: today, driverId: musa, vehicleId: bike });
    const old = await make({ deliverOn: plus(-1), receiverName: 'Halima Yusuf' });
    const later = await make({ deliverOn: plus(2), branchId: LEKKI });
    const r = await day();
    expect(r.data.map((x: any) => x.id)).toEqual([old.id, now.id]);
    expect(r.counts).toMatchObject({ all: 2, waiting: 2, late: 1, unassigned: 1, on_road: 0 });
    expect(r.data[1]).toMatchObject({ customer: 'Mama Ngozi', driver: 'Musa Sani', vehicle: 'LSR-1', vehicleType: 'motorbike', receiver: 'Tunde Bello', late: false, items: [{ name: 'Box of shoes', quantity: 2 }, { name: 'Letter', quantity: 1 }] });
    expect((await day({ show: 'late' })).data).toMatchObject([{ id: old.id, late: true }]);
    expect((await day({ q: 'halima' })).counts.all).toBe(1);
    expect((await day({ day: plus(2) })).data).toMatchObject([{ id: later.id }]);
    expect((await day({ day: plus(-1) })).data).toMatchObject([{ id: old.id }]);
    expect((await day({ day: plus(2) }, ALL, [IKEJA])).data).toEqual([]);
    await shipments.dispatch(user, now.id, undefined);
    await shipments.deliver(user, now.id, {});
    expect((await day({ show: 'delivered' })).data).toMatchObject([{ id: now.id }]);
  });

  it('names stay hidden from people who may not see those records, also in a search', async () => {
    await make({ deliverOn: today, driverId: musa, vehicleId: bike });
    expect((await day({}, new Map())).data[0]).toMatchObject({ customer: null, driver: null, vehicle: null, receiver: 'Tunde Bello' });
    expect((await day({ q: 'Musa' }, new Map())).counts.all).toBe(0);
  });

  it('a load for the way back goes to a crew that is still out, and only leaves after the first', async () => {
    const order = async (x: object) => {
      const s = await repo(Shipment).save({ tenantId: T, number: `SHP-B${Math.random().toString(36).slice(2, 7)}`, branchId: IKEJA, sourceType: 'direct', status: 'draft', ...x });
      await repo(ShipmentLine).save({ tenantId: T, shipmentId: s.id, lineNumber: 1, description: 'Yams', quantityPlanned: 1, batches: [] });
      return s;
    };
    await repo(Driver).update({ id: emeka }, { availability: 'on_trip' });
    await repo(Vehicle).update({ id: van }, { availability: 'on_trip' });
    const out = await order({ sourceType: 'order', status: 'in_transit', provision: 'internal', driverId: emeka, vehicleId: van, dispatchedAt: new Date() });
    const load = await order({});
    await expect(shipments.assign(user, load.id, { provision: 'internal', driverId: emeka, vehicleId: van } as any)).rejects.toMatchObject({ response: { code: expect.stringContaining('BUSY') } });
    expect(await shipments.takeBack(user, out.id, load.id)).toMatchObject({ status: 'assigned', driverId: emeka, vehicleId: van, returnOf: out.id });
    await expect(shipments.dispatch(user, load.id, {} as any)).rejects.toBeDefined();
    await expect(shipments.takeBack(user, out.id, load.id)).rejects.toMatchObject({ response: { code: 'SHIPMENT_NOT_DRAFT' } });
    // Given to somebody else after all: no longer a way back.
    await repo(Driver).update({ id: musa }, { availability: 'available' });
    await repo(Vehicle).update({ id: bike }, { availability: 'available' });
    await repo(Shipment).update({ driverId: musa, status: 'in_transit' }, { status: 'cancelled' });
    expect(await shipments.assign(user, load.id, { provision: 'internal', driverId: musa, vehicleId: bike } as any)).toMatchObject({ returnOf: null });
    await repo(Shipment).delete([out.id, load.id]);
    for (const [e, id] of [[Driver, emeka], [Vehicle, van]] as const) await repo(e).update({ id }, { availability: 'available' });
  });

  it('the day may change until it leaves, and the day the customer asked for needs no second question', async () => {
    const x = await make({ deliverOn: today });
    await repo(Shipment).update(x.id, { status: 'assigned', customerAnswer: 'another_day', customerDay: '2030-05-02' });
    await expect(shipments.update(user, x.id, { note: 'x', expectedDeliveryTo: '2030-05-02' } as any)).rejects.toMatchObject({ response: { code: 'SHIPMENT_NOT_DRAFT' } });
    expect(await shipments.update(user, x.id, { expectedDeliveryFrom: '2030-05-02', expectedDeliveryTo: '2030-05-02' } as any)).toMatchObject({ expectedDeliveryTo: '2030-05-02', customerAnswer: 'yes' });
    expect(await shipments.update(user, x.id, { expectedDeliveryTo: '2030-05-03' } as any)).toMatchObject({ customerAnswer: null });
    await repo(Shipment).delete(x.id);
  });
});
