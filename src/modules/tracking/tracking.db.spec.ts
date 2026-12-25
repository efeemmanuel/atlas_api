/** Command centre tests against a real Postgres database (atlas_test_tracking, emptied on every run). */
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { Driver } from '../drivers/entities/driver.entity';
import { Location } from '../locations/entities/location.entity';
import { LocationsService } from '../locations/locations.service';
import { ROAD_ENTITIES } from '../road/road.entity';
import { Shipment } from '../shipments/shipment.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { ShipmentArrival, VehiclePosition, VehicleTrail } from './position.entity';
import { MapAccess, TrackingService } from './tracking.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const OTHER = '00000000-0000-4000-8000-0000000000ab';
const LAG = '00000000-0000-4000-8000-0000000000b1';
const ABJ = '00000000-0000-4000-8000-0000000000b2';
const ALL: MapAccess = { vehicles: 'all', shipments: 'all', drivers: 'all' };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe('Command centre (real database)', () => {
  let db: DataSource, tracking: TrackingService, musa: Driver;
  let n = 0;

  const vehicle = (extra: object = {}) => db.getRepository(Vehicle).save({ tenantId: T, branchId: LAG, code: `VEH-${++n}`, registrationNumber: `KJA-${n}-XY`, type: 'truck' as any, ...extra }) as Promise<any>;
  const shipment = (extra: object) => db.getRepository(Shipment).save({ tenantId: T, number: `SHP-${++n}`, branchId: LAG, sourceType: 'order' as any, driverId: musa.id, status: 'in_transit' as any, expectedDeliveryTo: day(1), ...extra }) as Promise<any>;
  const seen = (s: any, minutesAgo: number, latitude = 6.5, longitude = 3.4) => db.getRepository(VehiclePosition).save({ tenantId: s.tenantId, shipmentId: s.id, vehicleId: s.vehicleId ?? null, latitude, longitude, seenAt: new Date(Date.now() - minutesAgo * 60_000) });
  const find = async (id: string, access = ALL, branchId?: string) => (await tracking.map(T, access, branchId)).items.find((i) => i.id === id);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_tracking', [...ROAD_ENTITIES, ShipmentArrival, VehiclePosition, VehicleTrail, Vehicle, Driver, Shipment, Location]);
    tracking = new TrackingService(db);
    musa = await db.getRepository(Driver).save({ tenantId: T, branchId: LAG, code: 'DRV-1', fullName: 'Musa Bello', phone: '+2348031112222', licenceNumber: 'ABC123', licenceExpiresAt: day(300) });
  });
  afterAll(() => db?.destroy());

  it('gives each vehicle its state', async () => {
    const free = await vehicle();
    const off = await vehicle({ status: 'in_maintenance' });
    const retired = await vehicle({ status: 'retired' });
    const [loading, moving, quiet, never, late, failed] = [await vehicle(), await vehicle(), await vehicle(), await vehicle(), await vehicle(), await vehicle()];
    await shipment({ vehicleId: loading.id, status: 'ready' });
    await seen(await shipment({ vehicleId: moving.id }), 2);
    await seen(await shipment({ vehicleId: quiet.id }), 40);
    await shipment({ vehicleId: never.id });
    await seen(await shipment({ vehicleId: late.id, expectedDeliveryTo: day(-1) }), 2);
    await shipment({ vehicleId: failed.id, status: 'delivery_failed' });
    const state = async (v: any) => (await find(v.id))?.state;
    expect(await Promise.all([free, off, retired, loading, moving, quiet, never, late, failed].map(state))).toEqual(['free', 'off', undefined, 'loading', 'on_road', 'silent', 'silent', 'late', 'failed']);
  });

  it('works out how far is left, from the address pin or the receiving warehouse, only while the position is fresh', async () => {
    const [a, b, c] = [await vehicle(), await vehicle(), await vehicle()];
    const wh = await db.getRepository(Location).save({ tenantId: T, branchId: ABJ, code: 'ABJ-WH1', name: 'Abuja Depot', type: 'warehouse' as any, latitude: 9.0765, longitude: 7.3986 });
    await seen(await shipment({ vehicleId: a.id, destinationAddress: { line1: '12 Market Road', city: 'Ikeja', latitude: 6.6, longitude: 3.4 } }), 1);
    await seen(await shipment({ vehicleId: b.id, sourceType: 'transfer', destinationLocationId: wh.id }), 1);
    await seen(await shipment({ vehicleId: c.id, destinationAddress: { line1: '1 Old Road', city: null, latitude: 6.6, longitude: 3.4 } }), 60);
    expect((await find(a.id))!.shipment).toMatchObject({ destination: { name: '12 Market Road, Ikeja', latitude: 6.6 }, kmLeft: 11.1, minutesLeft: 22 });
    const far = (await find(b.id))!.shipment!;
    expect(far.destination.name).toBe('Abuja Depot');
    expect(far.kmLeft).toBeGreaterThan(500);
    expect((await find(c.id))!.shipment).toMatchObject({ destination: { name: '1 Old Road' }, kmLeft: null, minutesLeft: null });
  });

  it('says when a vehicle has stood still for long, and forgets it once it moves', async () => {
    const v = await vehicle();
    const s = await shipment({ vehicleId: v.id });
    await tracking.record(db.manager, s, { latitude: 6.5, longitude: 3.4 });
    expect(await find(v.id)).toMatchObject({ state: 'on_road', stoppedSince: null });
    const since = new Date(Date.now() - 45 * 60_000);
    await db.getRepository(VehiclePosition).update({ shipmentId: s.id }, { restSince: since });
    await tracking.record(db.manager, s, { latitude: 6.5005, longitude: 3.4 }); // 55 m: still the same stop
    expect(await find(v.id)).toMatchObject({ state: 'stopped', stoppedSince: since });
    await tracking.record(db.manager, s, { latitude: 6.52, longitude: 3.4 });
    expect(await find(v.id)).toMatchObject({ state: 'on_road', stoppedSince: null });
  });

  it("keeps a trail of the day in the business's own time, without repeats, for 30 days", async () => {
    const trail = db.getRepository(VehicleTrail);
    const v = await vehicle({ registrationNumber: 'TRL-1' });
    const s = await shipment({ vehicleId: v.id });
    const at = (iso: string, latitude: number) => trail.insert({ tenantId: T, vehicleId: v.id, shipmentId: s.id, latitude, longitude: 3.4, seenAt: new Date(iso) });
    const on = (n: number, time: string) => `${day(n)}T${time}Z`;
    await at(on(-2, '22:59:00'), 6.1); // 23:59 in Lagos, the day before
    await at(on(-2, '23:30:00'), 6.2); // 00:30 in Lagos
    await at(on(-1, '08:00:05'), 6.3);
    await at(on(-1, '08:00:40'), 6.4); // the same minute
    await at(on(-1, '23:10:00'), 6.5); // 00:10 in Lagos, the day after
    await at(on(-40, '08:00:00'), 6.6);
    const get = (scope: 'all' | string[], branchId?: string) => tracking.trail(T, scope, day(-1), 'Africa/Lagos', branchId);
    const mine = (await get('all')).items.find((i) => i.id === v.id)!;
    expect(mine).toMatchObject({ registrationNumber: 'TRL-1', type: 'truck' });
    expect(mine.points.map((p) => p[1])).toEqual([6.2, 6.3]);
    expect((await get([ABJ])).items).toEqual([]);
    expect((await get([ABJ], LAG)).items).toEqual([]);
    expect((await tracking.trail(OTHER, 'all', day(-1), 'Africa/Lagos')).items).toEqual([]);

    const count = () => trail.countBy({ shipmentId: s.id });
    await tracking.record(db.manager, s, { latitude: 7, longitude: 3.4 });
    expect(await count()).toBe(6); // the new one in, the one from 40 days ago out
    await tracking.record(db.manager, s, { latitude: 7.0001, longitude: 3.4 });
    expect(await count()).toBe(6); // hasn't moved
    await tracking.record(db.manager, s, { latitude: 7.01, longitude: 3.4 });
    expect(await count()).toBe(7);
  });

  it('keeps the last place after the delivery', async () => {
    const v = await vehicle();
    await seen(await shipment({ vehicleId: v.id, status: 'delivered' }), 300, 7.1, 3.9);
    expect(await find(v.id)).toMatchObject({ state: 'free', shipment: null, position: { latitude: 7.1, longitude: 3.9 } });
  });

  it('shows goods with a transport company, and hides what the person may not see', async () => {
    const x = await shipment({ vehicleId: null, driverId: null, provision: 'external', providerName: 'Bola Haulage' });
    await seen(x, 1);
    expect(await find(x.id)).toMatchObject({ vehicle: null, state: 'on_road', shipment: { provider: 'Bola Haulage' } });
    expect(await find(x.id, { ...ALL, shipments: null })).toBeUndefined();
    expect(await find(x.id, { ...ALL, shipments: [ABJ] })).toBeUndefined();

    const v = await vehicle();
    await seen(await shipment({ vehicleId: v.id }), 1);
    expect((await find(v.id))!.driver).toMatchObject({ fullName: 'Musa Bello' });
    expect(await find(v.id, { vehicles: [LAG], shipments: null, drivers: null })).toMatchObject({ state: 'on_road', shipment: null, driver: null });
    expect(await find(v.id, { ...ALL, vehicles: [ABJ] })).toBeUndefined();
    expect(await find(v.id, ALL, ABJ)).toBeUndefined();
    expect(await find(v.id, { ...ALL, vehicles: [ABJ] }, LAG)).toBeUndefined(); // asking for a branch outside the scope
  });

  it("never shows another business's vehicles", async () => {
    const theirs = await vehicle({ tenantId: OTHER });
    await seen(await shipment({ tenantId: OTHER, vehicleId: theirs.id }), 1);
    expect(await find(theirs.id)).toBeUndefined();
    expect((await tracking.map(OTHER, ALL)).items.map((i) => i.id)).toEqual([theirs.id]);
  });

  it('lists warehouses with a pin and counts those without one', async () => {
    const save = (code: string, extra: object) => db.getRepository(Location).save({ tenantId: OTHER, branchId: LAG, code, name: `${code} Depot`, type: 'warehouse' as any, ...extra });
    await save('KAN-1', { latitude: 12, longitude: 8.52 });
    await save('KAN-2', { latitude: 12 });
    await save('KAN-3', {});
    await save('ABJ-1', { branchId: ABJ, latitude: 9, longitude: 7.4 });
    const service = new LocationsService(db.getRepository(Location), ...([null, null, null, null] as unknown as [any, any, any, any]));
    const map = async (q: object, scope: 'all' | string[] = 'all') => {
      const r = await service.map(OTHER, { page: 1, limit: 20, ...q }, scope);
      return [r.data.map((l) => l.code), r.withoutPin];
    };
    expect(await map({})).toEqual([['ABJ-1', 'KAN-1'], 2]);
    expect(await map({ q: 'kan-3' })).toEqual([[], 1]);
    expect(await map({}, [ABJ])).toEqual([['ABJ-1'], 0]);
    expect(await map({ branchId: LAG }, [ABJ])).toEqual([[], 0]);
  });
});
