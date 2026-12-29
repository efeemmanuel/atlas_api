/** Deliveries from the form to the door, and the day's list, against a real Postgres database (atlas_test_deliveries). */
import { randomUUID } from 'crypto';
import { SalesInvoice, SalesInvoiceLine } from '../invoices/invoice.entity';
import { ROAD_ENTITIES } from '../road/road.entity';
import { KnownPlace } from './known-place.entity';
import { DataSource } from 'typeorm';
import { TenantSequence } from '../../common/sequences/sequence.entity';
import { SequencesService } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { FieldRules, missingField, rulesOf } from '../settings/form-fields';
import { SettingsErrors } from '../settings/settings.errors';
import { RIDER_PAY_ENTITIES } from '../rider-pay/rider-pay.entity';
import { CASH_ENTITIES } from '../cash/cash.entity';
import { CustomerMessage, TrackingLink } from '../delivery-updates/delivery-update.entity';
import { CustodyRecord } from '../pod/pod.entity';
import { Branch } from '../branches/entities/branch.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { Partner } from '../partners/entities/partner.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { SettingsService } from '../settings/settings.service';
import { ShipmentArrival, VehiclePosition } from '../tracking/position.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { VehiclesService } from '../vehicles/vehicles.service';
import { DriversService } from '../drivers/drivers.service';
import { withAssigned } from '../vehicles/assigned';
import { withNow } from '../vehicles/on-the-road';
import { DeliveriesService } from './deliveries.service';
import { RidersService } from './riders.service';
import { learnFromDoor, likeness, placeWords } from './places';
import { isLate, ofBusiness } from './late';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason, FailedVisit } from './shipment.entity';
import { ShipmentsService } from './shipments.service';

jest.setTimeout(60_000);
const T = '00000000-0000-4000-8000-0000000000aa', OTHER = '00000000-0000-4000-8000-0000000000ab';
const user = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@okororiders.com' };
const code = (c: string) => ({ response: { code: c } });
const ALL = new Map(['partners.view', 'fleet.view'].map((k) => [k, 'all' as const]));

describe('Deliveries (real database)', () => {
  let db: DataSource, shipments: ShipmentsService, deliveries: DeliveriesService, riders: RidersService;
  let required: Partial<FieldRules> = {};
  let proof = false, IKEJA: string, LEKKI: string, musa: string, emeka: string, bike: string, van: string, ngozi: string, theirs: string, today: string;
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
    db = await openTestDb('atlas_test_deliveries', [KnownPlace, ...RIDER_PAY_ENTITIES, ...CASH_ENTITIES, CustodyRecord, TrackingLink, CustomerMessage, SalesInvoice, SalesInvoiceLine, ...ROAD_ENTITIES, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason, FailedVisit, ShipmentArrival, VehiclePosition, Branch, Driver, Vehicle, Partner, OrganisationSettings, TenantSequence]);
    await repo(OrganisationSettings).save({ tenantId: T, tradingName: 'Okoro Riders', country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', language: 'en', settings: {} });
    IKEJA = (await repo(Branch).save({ tenantId: T, code: 'IKJ', name: 'Ikeja', status: 'active' })).id;
    LEKKI = (await repo(Branch).save({ tenantId: T, code: 'LEK', name: 'Lekki', status: 'active' })).id;
    const driver = (fullName: string, n: number) => repo(Driver).save({ tenantId: T, branchId: IKEJA, code: `DRV-${n}`, fullName, phone: '+2348030000000', licenceNumber: `L${n}`, licenceExpiresAt: '2030-01-01', employmentType: 'employee' });
    const vehicle = (registrationNumber: string, type: string, n: number) => repo(Vehicle).save({ tenantId: T, branchId: IKEJA, code: `VEH-${n}`, registrationNumber, type, ownership: 'owned' });
    [musa, emeka, bike, van] = (await Promise.all([driver('Musa Sani', 1), driver('Emeka Obi', 2), vehicle('LSR-1', 'motorbike', 1), vehicle('LSR-2', 'van', 2)])).map((x) => x.id);
    ngozi = (await repo(Partner).save({ tenantId: T, code: 'CUS-1', name: 'Mama Ngozi', type: 'business', status: 'active' })).id;
    theirs = (await repo(Partner).save({ tenantId: OTHER, code: 'CUS-1', name: 'Not ours', type: 'business', status: 'active' })).id;
    [{ today }] = await db.query(`SELECT (now() AT TIME ZONE 'Africa/Lagos')::date::text AS today`);
    // The real check, with whatever this test makes required.
    const settings = { assertFields: async (_t: string, form: 'delivery', rec: object, changed?: object) => { const m = missingField(rulesOf('others', required), form, rec, changed); if (m) throw SettingsErrors.fieldMissing(m); }, getOperational: async () => ({ proofOfDeliveryRequired: proof }), getOrganisation: async () => ({ country: 'NG' }), normalisePhone: SettingsService.prototype.normalisePhone };
    shipments = new ShipmentsService(db, repo(Shipment), repo(ShipmentLine), repo(ShipmentEvent), repo(ShipmentReason), crew(Driver) as any, crew(Vehicle) as any, settings as any, new SequencesService(db), { record: jest.fn() } as any, { tell: async () => undefined } as any);
    deliveries = new DeliveriesService(db, settings as any);
    riders = new RidersService(db, { assignable: () => repo(Vehicle).find({ where: { tenantId: T, availability: 'available' }, order: { registrationNumber: 'ASC' } }) } as any);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    await db.query(`TRUNCATE shipments, shipment_lines, shipment_events, vehicle_positions, known_places`);
    await db.query(`UPDATE drivers SET availability = 'available'; UPDATE vehicles SET availability = 'available'`);
  });

  it('goes from the form to delivered', async () => {
    const s = await make({ deliverOn: today, driverId: musa, vehicleId: bike });
    expect(s).toMatchObject({ status: 'assigned', receiverPhone: '+2348031112222', pickupAddress: { line1: '9 Broad Street' }, destinationAddress: { country: 'NG', latitude: 6.6 } });
    expect(s.lines).toMatchObject([{ description: 'Box of shoes', quantityPlanned: 2 }, { description: 'Letter' }]);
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
    const near = { branchId: IKEJA, latitude: 6.9, longitude: 3.9 };
    expect((await riders.best(T, near, ALL, [IKEJA])).riders).toMatchObject([{ driverId: emeka, open: 0, why: ['Free now'], best: true }, { driverId: musa, driver: 'Musa Sani', vehicleId: bike, vehicle: 'LSR-1', vehicleType: 'motorbike', open: 2, why: ['Has 2 and has not left yet'], best: false }]);
    expect([await riders.best(T, near, ALL, [LEKKI]), await riders.best(T, near, new Map(), 'all')]).toEqual([{ missing: null, riders: [] }, { missing: null, riders: [] }]);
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

  it('counts the clients who were not told yet, once each', async () => {
    const s = await make({ driverId: musa, vehicleId: bike });
    await make();
    expect((await day()).counts).toMatchObject({ all: 2, untold: 1 });
    await repo(TrackingLink).save({ tenantId: T, shipmentId: s.id, token: 'x', tokenHash: 'x', toldAt: new Date() });
    expect((await day()).counts).toMatchObject({ untold: 0 });
  });

  it('always names one person for the goods and one for the money', async () => {
    const who = (id: string, access: any = { has: () => true }, scope: any = 'all') => deliveries.holder(T, id, access, scope);
    const s = await make({ driverId: musa, vehicleId: bike, charge: 3000, feeFrom: 'receiver', collectGoods: 20000 }), here = await make({ pickup: undefined });
    expect(await who(s.id)).toEqual({ goods: { with: 'client', name: 'Mama Ngozi', since: null, driverId: null, clientId: expect.any(String), sure: null }, money: null });
    expect((await who(here.id)).goods).toMatchObject({ with: 'office', name: 'Ikeja' });
    await shipments.dispatch(user, s.id, undefined);
    expect((await who(s.id)).goods).toMatchObject({ with: 'rider', name: 'Musa Sani', driverId: musa, sure: false });
    await repo(CustodyRecord).save({ tenantId: T, shipmentId: s.id, kind: 'loading_confirmed', actorType: 'delivery_link', lines: [] });
    expect((await who(s.id)).goods).toMatchObject({ with: 'rider', sure: true });
    await shipments.deliver(user, s.id, { paid: { amount: 23000, method: 'cash' } } as any);
    expect(await who(s.id)).toMatchObject({ goods: { with: 'receiver', name: 'Tunde Bello' }, money: { with: 'rider', name: 'Musa Sani', amount: 23000 } });
    await db.query(`UPDATE cash_collections SET status = 'handing' WHERE shipment_id = $1`, [s.id]);
    expect((await who(s.id)).money).toMatchObject({ with: 'counting', amount: null });
    expect(await who(s.id, new Map())).toMatchObject({ goods: { with: 'receiver' }, money: null });
    await expect(who(s.id, undefined, [LEKKI])).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'));
    await expect(deliveries.holder(OTHER, s.id, ALL, 'all')).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'));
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
    expect(await withNow(db, T, 'driver', [{ id: musa }], new Map([['fleet.view', 'all']]))).toEqual([{ id: musa, now: { driver: now.driver, vehicle: now.vehicle } }]);
    expect(await withNow(db, OTHER, 'vehicle', rows, all)).toEqual([{ id: bike, now: null }, { id: van, now: null }]);
    await shipments.deliver(user, a.id, {});
    await shipments.deliver(user, b.id, {});
    expect((await withNow(db, T, 'vehicle', rows, all))[0].now).toBeNull();
  });

  it('the same rider at once: dispatching, delivering and moving vehicles never deadlock', async () => {
    const vehicles = new VehiclesService(repo(Vehicle), {} as any, {} as any, {} as any, { record: jest.fn() } as any, { assertFields: jest.fn() } as any);
    for (let round = 0; round < 15; round++) {
      const [a, b] = [await make({ driverId: musa, vehicleId: bike }), await make({ driverId: musa, vehicleId: bike })];
      await shipments.dispatch(user, a.id, undefined);
      // Delivering frees the rider then the vehicle; giving out a vehicle takes the rider then the vehicle. Same order: no 40P01.
      const got = await Promise.allSettled([
        shipments.deliver(user, a.id, {}), shipments.dispatch(user, b.id, undefined),
        vehicles.assignDriver(user, van, { driverId: musa, move: true }), vehicles.assignDriver(user, bike, { driverId: musa, move: true }),
      ]);
      const crashed = got.filter((g) => g.status === 'rejected' && !(g.reason as any).response).map((g) => String((g as PromiseRejectedResult).reason));
      expect(crashed).toEqual([]);
      await shipments.deliver(user, b.id, {}).catch(() => null);
    }
    expect(await free(musa, Driver)).toBe('available');
    await db.query('UPDATE vehicles SET assigned_driver_id = NULL, assigned_at = NULL');
  });

  it('gives a vehicle to one driver to keep, and moves them only when asked', async () => {
    const audit = { record: jest.fn() } as any, none: any = {};
    const service = new VehiclesService(repo(Vehicle), none, none, none, audit, { assertFields: jest.fn() } as any);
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
    const drivers = new DriversService(repo(Driver), none, none, { assertFields: jest.fn() } as any, audit);
    await drivers.deactivate(user, emeka);
    expect((await has())[0]).toBeNull();
    await expect(service.assignDriver(user, bike, { driverId: emeka })).rejects.toMatchObject(code('DRIVER_NOT_ACTIVE'));
    await repo(Driver).update({ id: emeka }, { status: 'active' });
    await service.assignDriver(user, van, { driverId: null });
    expect(await has()).toEqual([null, null]);
  });

  it('what the business must fill in is asked also on a change and when making several at once', async () => {
    const s = await make({ driverId: musa, vehicleId: bike });
    required = { 'delivery.note': 'required' };
    try {
      await expect(shipments.updateDirect(user, s.id, { receiverName: 'Tunde Bello', address: { line1: '5 Allen Avenue' }, items: [{ description: 'Box of shoes', quantity: 3 }] } as any)).rejects.toMatchObject(code('FIELD_REQUIRED'));
      await expect(shipments.createMany(user, { branchId: IKEJA, deliveries: [{ receiverName: 'Ada Eze', address: { line1: '2 Awolowo Road' }, items: [{ description: 'Bag', quantity: 1 }] }] } as any)).rejects.toMatchObject(code('FIELD_REQUIRED'));
    } finally {
      required = {};
    }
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
    const back = await shipments.returnGoods(user, s.id, 'Shop closed');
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

  it('the day may change until it leaves, and the day the customer asked for needs no second question', async () => {
    const x = await make({ deliverOn: today });
    await repo(Shipment).update(x.id, { status: 'assigned', customerAnswer: 'another_day', customerDay: '2030-05-02' });
    await expect(shipments.update(user, x.id, { note: 'x', expectedDeliveryTo: '2030-05-02' } as any)).rejects.toMatchObject({ response: { code: 'SHIPMENT_NOT_DRAFT' } });
    expect(await shipments.update(user, x.id, { expectedDeliveryFrom: '2030-05-02', expectedDeliveryTo: '2030-05-02' } as any)).toMatchObject({ expectedDeliveryTo: '2030-05-02', customerAnswer: 'yes' });
    expect(await shipments.update(user, x.id, { expectedDeliveryTo: '2030-05-03' } as any)).toMatchObject({ customerAnswer: null });
    await repo(Shipment).delete(x.id);
  });

  const onTheRoad = async (more: object = {}) => {
    const s = await make({ driverId: musa, vehicleId: bike, ...more });
    return shipments.dispatch(user, s.id, undefined);
  };

  it('fails with a reason, is tried again, and arrives', async () => {
    const s = await onTheRoad();
    await expect(shipments.fail(user, s.id, undefined, undefined)).rejects.toMatchObject(code('FAILURE_REASON_REQUIRED'));
    const [why] = await shipments.listReasons(T, 'failure' as any);
    expect(await shipments.fail(user, s.id, why.id, 'Gate locked')).toMatchObject({ status: 'delivery_failed', failureReasonId: why.id, failureNote: 'Gate locked' });
    expect(await free(musa, Driver)).toBe('on_trip'); // still has the goods
    await expect(shipments.deliver(user, s.id, {})).rejects.toMatchObject(code('SHIPMENT_INVALID_STATUS'));
    await shipments.retry(user, s.id, undefined);
    expect(await shipments.deliver(user, s.id, {})).toMatchObject({ status: 'delivered' });
  });

  it('a late one needs a reason, and never more is delivered than was loaded', async () => {
    const s = await onTheRoad({ deliverOn: '2026-01-05' });
    await expect(shipments.deliver(user, s.id, {})).rejects.toMatchObject(code('DELAY_REASON_REQUIRED'));
    const [traffic] = await shipments.listReasons(T, 'delay' as any);
    await expect(shipments.deliver(user, s.id, { delayReasonId: traffic.id, lines: [{ lineId: s.lines[0].id, quantity: 3 }] })).rejects.toMatchObject(code('DELIVERED_EXCEEDS_LOADED'));
    expect(await shipments.deliver(user, s.id, { delayReasonId: traffic.id })).toMatchObject({ status: 'delivered', onTime: false, delayReasonId: traffic.id });
  });

  it('late stays fast with thousands of deliveries: the settings are read once for a query, not for each delivery', async () => {
    const other = randomUUID();
    await db.query(`INSERT INTO shipments (tenant_id, number, branch_id, status, expected_delivery_from, expected_delivery_to, created_at)
      SELECT $1, 'DEL-' || lpad(n::text, 6, '0'), $2, 'draft', current_date - 5, current_date - (n % 2) * 5 + 5 * ((n + 1) % 2), now() - interval '9 days' FROM generate_series(1, 5000) n`, [other, randomUUID()]);
    await db.query(`INSERT INTO organisation_settings (tenant_id, trading_name, country, currency, timezone, date_format) VALUES ($1, 'Bello Riders', 'NG', 'NGN', 'Africa/Lagos', 'DD/MM/YYYY')`, [other]);
    await db.query('ANALYZE shipments');
    const [plan] = await db.query(`EXPLAIN (ANALYZE, FORMAT JSON) SELECT count(*) FROM shipments s WHERE s.tenant_id = $1 AND ${isLate('s', ofBusiness('$1'))}`, [other]);
    let reads = 0;
    const walk = (n: any) => { if (n['Relation Name'] === 'organisation_settings') reads += n['Actual Loops']; n.Plans?.forEach(walk); };
    walk(plan['QUERY PLAN'][0].Plan);
    expect(reads).toBeLessThanOrEqual(5); // once for each place it is named, whatever the number of deliveries
    const from = Date.now();
    expect((await shipments.summary(other, undefined)).late).toBe(2500);
    expect((await shipments.list(other, { page: 1, limit: 20, late: true } as any)).total).toBe(2500);
    expect(Date.now() - from).toBeLessThan(1500);
    await db.query('DELETE FROM shipments WHERE tenant_id = $1', [other]);
  });

  it('late is the same everywhere: past the last hour of the promised day, and not delivered', async () => {
    const until = (n: number) => db.query(`UPDATE organisation_settings SET settings = jsonb_build_object('deliveriesUntil', $2::int) WHERE tenant_id = $1`, [T, n]);
    const [{ hour }] = await db.query(`SELECT extract(hour FROM now() AT TIME ZONE 'Africa/Lagos')::int AS hour`);
    const s = await make({ deliverOn: today }), said = async () => [(await shipments.get(T, s.id)).late, (await shipments.summary(T, undefined)).late, (await shipments.list(T, { page: 1, limit: 20, late: true } as any)).total, (await shipments.list(T, { page: 1, limit: 20 } as any)).data[0].late, (await day()).counts.late, (await day()).data[0].late];
    await db.query(`UPDATE shipments SET created_at = now() - interval '2 days'`);
    await until(24);
    expect(await said()).toEqual([false, 0, 0, false, 0, false]);
    await until(hour); // that hour has begun
    expect(await said()).toEqual([true, 1, 1, true, 1, true]);
    await db.query(`UPDATE shipments SET created_at = now()`); // added after that hour: until the end of the day
    expect(await said()).toEqual([false, 0, 0, false, 0, false]);
    await db.query(`UPDATE shipments SET created_at = now() - interval '2 days', status = 'delivered'`);
    expect(await said()).toEqual([false, 0, 0, false, 0, false]);
    await db.query(`UPDATE organisation_settings SET settings = '{}' WHERE tenant_id = $1`, [T]);
  });

  it('delivery numbers say DEL', async () => expect((await make()).number).toMatch(/^DEL-\d{5}$/));

  it('staff cannot record a delivery themselves when proof is required', async () => {
    const s = await onTheRoad();
    proof = true;
    await expect(shipments.deliver(user, s.id, {})).rejects.toMatchObject(code('PROOF_REQUIRED'));
    proof = false;
  });

  it('somebody from outside carries it: a name and a phone, no vehicle or driver on record', async () => {
    const s = await make();
    await expect(shipments.assign(user, s.id, { provision: 'external' } as any)).rejects.toMatchObject(code('PROVIDER_REQUIRED'));
    const given = await make({ rider: { truckDriver: 'Sani Umar', truckDriverPhone: '0803 555 6666' } });
    expect(given).toMatchObject({ status: 'assigned', provision: 'external', providerName: 'Sani Umar', truckDriverPhone: '+2348035556666', driverId: null });
    await shipments.dispatch(user, given.id, undefined);
    expect(await shipments.deliver(user, given.id, {})).toMatchObject({ status: 'delivered' });
  });

  it('is cancelled only before it leaves', async () => {
    const s = await make({ driverId: musa, vehicleId: bike });
    expect(await shipments.cancel(user, s.id, 'Not needed any more')).toMatchObject({ status: 'cancelled' });
    await expect(shipments.cancel(user, (await onTheRoad()).id, undefined)).rejects.toMatchObject(code('SHIPMENT_INVALID_STATUS'));
  });

  it('knows who ordered at a phone number before, from the last delivery', async () => {
    const ask = (phone: string, u: any = user, scope: any = 'all') => shipments.before(u, phone, scope);
    expect(await ask('0803 555 7777')).toBeNull();
    await make({ receiverName: 'Ada Eze', receiverPhone: '0803 555 7777', receiverEmail: 'ada@example.com', address: { line1: '1 Old Road' } });
    const last = await make({ receiverName: 'Ada Eze-Obi', receiverPhone: '+234 803 555 7777', receiverEmail: undefined, address: { line1: '14 Bode Thomas Street', city: 'Surulere' } });
    await repo(Shipment).update(last.id, { createdAt: new Date(Date.now() + 60_000) });
    expect(await ask('08035557777')).toMatchObject({ name: 'Ada Eze-Obi', email: 'ada@example.com', address: { line1: '14 Bode Thomas Street' }, times: 2 });
    expect(await ask('0803 555')).toBeNull();
    // Not for who sees no phones, nor from other branches or another business.
    expect(await ask('08035557777', { ...user, hidden: ['customers'] })).toBeNull();
    expect(await ask('08035557777', user, [theirs])).toBeNull();
    expect(await ask('08035557777', { ...user, tenantId: OTHER })).toBeNull();
  });

  it('people see only the deliveries of their branches', async () => {
    const [a, b] = [await make(), await make({ branchId: LEKKI })];
    const list = async (scope: any, more: object = {}) => (await shipments.list(T, { page: 1, limit: 20, ...more } as any, scope)).data.map((x: any) => x.id).sort();
    expect(await list('all')).toEqual([a.id, b.id].sort());
    expect(await list([IKEJA])).toEqual([a.id]);
    expect(await list([LEKKI], { branchId: IKEJA })).toEqual([]);
    await expect(shipments.get(T, a.id, [LEKKI])).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'));
    await expect(shipments.get(OTHER, a.id)).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'));
  });

  describe('who carries it best', () => {
    const near = { latitude: 6.601, longitude: 3.351 }, away = { line1: '1 Admiralty Way', city: 'Lekki', latitude: 6.45, longitude: 3.47 };
    const ask = (q: object) => riders.best(T, { branchId: IKEJA, ...q }, ALL, 'all'), best = async (q: object) => (await ask(q)).riders;
    const whyOf = async (driver: string, q: object = near) => (await best(q)).find((r) => r.driverId === driver)!.why;
    const saw = (shipmentId: string, at: { latitude: number; longitude: number }, minutes: number) => repo(VehiclePosition).save({ tenantId: T, shipmentId, vehicleId: bike, ...at, source: 'driver', seenAt: new Date(Date.now() - minutes * 60_000) });
    beforeAll(() => repo(Branch).update(IKEJA, { address: { line1: 'Allen', latitude: 6.6, longitude: 3.3 } }));

    it('names nobody before the address, and a typed pickup, are on the map', async () => {
      expect(await ask({})).toEqual({ missing: 'address', riders: [] });
      const s = await make({ address: { line1: '3 Bode Thomas', ...near }, pickup: { line1: 'Behind the market' } });
      expect(await ask({ shipmentId: s.id })).toEqual({ missing: 'pickup', riders: [] });
      await repo(Branch).update(IKEJA, { address: { line1: 'Allen' } });
      const noBranch = await ask(near);
      await repo(Branch).update(IKEJA, { address: { line1: 'Allen', latitude: 6.6, longitude: 3.3 } });
      expect(noBranch.missing).toBe('branch');
      expect(noBranch.riders.map((r) => r.why[0])).toEqual(['Free now', 'Free now']);
    });

    it('somebody who goes there anyway, before somebody who is free', async () => {
      await make({ driverId: musa, vehicleId: bike });
      const [first, second] = await best(near);
      expect(first).toMatchObject({ driver: 'Musa Sani', best: true, why: ['Has 1 and has not left yet, should be at the branch', expect.stringMatching(/^Already going (to .+, )?\d+ m from this address$/)] });
      expect(second).toMatchObject({ driver: 'Emeka Obi', vehicle: 'LSR-2', why: ['Free now, should be at the branch'] });
      expect((await best({ latitude: 6.6, longitude: 3.2 }))[0]).toMatchObject({ driver: 'Emeka Obi' }); // the other side of town
    });

    it('measures to the pickup, from where the phone was, and says how old that is', async () => {
      const s = await make({ driverId: musa, vehicleId: bike, address: away });
      await shipments.dispatch(user, s.id, undefined);
      expect(await whyOf(musa)).toEqual(['On the road, 1 still to do']); // not seen: nobody says they are at the branch
      await saw(s.id, { latitude: 6.6, longitude: 3.35 }, 0);
      expect(await whyOf(musa)).toEqual([expect.stringMatching(/^7\.\d km away, on the road, 1 still to do$/), 'Seen just now']);
      const there = { ...near, fromLatitude: 6.6, fromLongitude: 3.351 };
      expect(await whyOf(musa, there)).toEqual(['100 m away, on the road, 1 still to do', 'Seen just now']);
      expect(await whyOf(emeka, there)).toEqual([expect.stringMatching(/^Free now, 7\.\d km away$/), 'Not seen today, so counted from the branch']);
      await repo(VehiclePosition).update({ shipmentId: s.id }, { seenAt: new Date(Date.now() - 2 * 86_400_000) });
      expect(await whyOf(musa)).toEqual(['On the road, 1 still to do']); // an old day says nothing
    });

    it('the closest first, and who was seen before who is only thought to be there', async () => {
      const s = await make({ driverId: musa, vehicleId: bike, address: { line1: 'x', latitude: 6.6, longitude: 3.304 } });
      await repo(Shipment).update(s.id, { status: 'delivered', deliveredAt: new Date() });
      expect((await best(near))[0]).toMatchObject({ driver: 'Musa Sani', why: [expect.stringMatching(/^Free now, \d00 m away$/), 'Counted from their last delivery, just now', '1 delivered today'] });
      await repo(Shipment).update(s.id, { destinationAddress: { line1: 'x', latitude: 6.6, longitude: 3.5 } as never });
      expect((await best(near))[0]).toMatchObject({ driver: 'Emeka Obi' });
    });

    it('somebody who knows the area, for a saved delivery, and not one of another business', async () => {
      for (let i = 0; i < 3; i++) await repo(Shipment).save({ tenantId: T, number: `OLD-${i}`, branchId: IKEJA, driverId: musa, vehicleId: bike, status: 'delivered', deliveredAt: new Date(Date.now() - 5 * 86_400_000), destinationAddress: { line1: 'x', ...near } });
      const s = await make({ address: { line1: '3 Bode Thomas', ...near }, pickup: undefined });
      expect((await best({ shipmentId: s.id }))[0]).toMatchObject({ driver: 'Musa Sani', why: ['Free now, should be at the branch', 'Delivered near there 3 times'] });
      await expect(riders.best(OTHER, { shipmentId: s.id }, ALL, 'all')).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'));
    });
  });

  describe('places known from before', () => {
    const church = { line1: 'Opposite the yellow church', city: 'Yaba' }, to = { ...church, label: null, line2: null, state: 'Lagos', country: 'NG', postalCode: null, latitude: null, longitude: null };
    const find = (...asked: object[]) => shipments.places(user, asked, 'all'), learn = (lat: number, lng = 3.37, a: any = to) => db.transaction((m) => learnFromDoor(m, T, a, lat, lng));

    it('reads short forms, and never takes one house for another', () => {
      expect(placeWords('Opp. the yellow church, Yaba')).toEqual(placeWords('opposite yellow church', 'YABA'));
      expect(likeness(placeWords('14 Allen Avenue Ikeja'), placeWords('41 Allen Avenue Ikeja'))).toBe(0);
    });

    it('learns at the door: offered after one delivery, sure after two in one spot', async () => {
      expect(await find(church)).toEqual([null]);
      await learn(6.51);
      expect(await find(church, { line1: 'opp yellow church yaba' }, { line1: 'Yaba' }, { line1: 'Behind the blue mosque, Yaba' })).toMatchObject([{ latitude: 6.51, times: 1, source: 'rider', sure: false, by: 'same' }, { by: 'same' }, null, null]);
      await learn(6.5102);
      expect((await find(church))[0]).toMatchObject({ latitude: 6.5101, times: 2, sure: true });
      await learn(6.55); // somewhere else altogether: start again
      expect((await find(church))[0]).toMatchObject({ latitude: 6.55, times: 1, sure: false });
      expect((await find({ line1: 'Opposite the yellow church gate', city: 'Yaba' }))[0]).toMatchObject({ by: 'alike', sure: false });
      expect(await shipments.places({ ...user, tenantId: OTHER }, [church], 'all')).toEqual([null]);
    });

    it('a pin of the office stays, and a phone far from it teaches nothing', async () => {
      const s = await make({ address: { ...church, latitude: 6.51, longitude: 3.37 } });
      expect((await find(church))[0]).toMatchObject({ source: 'office', sure: true, times: 0 });
      await learn(6.5101, 3.37, s.destinationAddress);
      await learn(6.7, 3.37, s.destinationAddress);
      expect((await find(church))[0]).toMatchObject({ latitude: 6.51, times: 1 });
      await shipments.updateDirect(user, s.id, { receiverName: 'Tunde Bello', address: { ...church, latitude: 6.52, longitude: 3.37 }, items: [{ description: 'Box', quantity: 1 }] } as any);
      expect((await find(church))[0]).toMatchObject({ latitude: 6.52, times: 0 });
    });

    it('knows where a receiver got the last one, but not for somebody who sees no phones', async () => {
      const s = await make({ receiverPhone: '0803 555 6666', address: { ...church, latitude: 6.51, longitude: 3.37 } });
      expect(await find({ phone: '08035556666' })).toEqual([null]); // not delivered yet
      await repo(Shipment).update(s.id, { status: 'delivered', deliveredAt: new Date() });
      expect(await find({ phone: '08035556666' })).toMatchObject([{ by: 'receiver', line1: church.line1, sure: false }]);
      expect(await shipments.places({ ...user, hidden: ['customers'] } as any, [{ phone: '08035556666' }], 'all')).toEqual([null]);
    });
  });
});
