/** One rider's day, against a real database: whose day it is, what is said, and what is left open. */
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { Driver } from '../drivers/entities/driver.entity';
import { Partner } from '../partners/entities/partner.entity';
import { CustodyRecord } from '../pod/pod.entity';
import { ROAD_ENTITIES, RoadEvent } from '../road/road.entity';
import { FailedVisit, Shipment, ShipmentEvent } from '../shipments/shipment.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { VehicleTrail } from './position.entity';
import { gaps, Point, ReplayService, stood } from './replay.service';

const T = randomUUID(), OTHER = randomUUID(), LAG = randomUUID(), ABJ = randomUUID(), DAY = '2026-12-10', ZONE = 'Africa/Lagos';
/** A time in Lagos on that day. */
const at = (time: string, day = DAY) => new Date(`${day}T${time}:00+01:00`);
const secs = (time: string) => at(time).getTime() / 1000;

describe('Replay (real database)', () => {
  let db: DataSource, replay: ReplayService, musa: Driver, sani: Driver, ngozi: Partner, tolu: Partner, bike: Vehicle, n = 0;
  const repo = (e: any) => db.getRepository<any>(e);
  const rider = (fullName: string, more: object = {}) => repo(Driver).save({ tenantId: T, branchId: LAG, code: `DRV-${++n}`, fullName, phone: `+23480311122${10 + n}`, licenceNumber: `ABC${n}`, licenceExpiresAt: '2030-01-01', ...more });
  const event = (s: any, toStatus: string, time: string) => db.query(`INSERT INTO shipment_events (tenant_id, shipment_id, to_status, occurred_at) VALUES ($1, $2, $3, $4)`, [T, s.id, toStatus, at(time)]);
  const load = async (receiverName: string, left: string, more: object = {}) => {
    const s = await repo(Shipment).save({ tenantId: T, number: `DEL-${++n}`, branchId: LAG, driverId: musa.id, vehicleId: bike.id, customerPartnerId: ngozi.id, receiverName, status: 'in_transit', dispatchedAt: at(left), ...more });
    await event(s, 'dispatched', left);
    return s;
  };
  const done = async (s: any, time: string, record: object = {}) => {
    await repo(Shipment).update(s.id, { status: 'delivered', deliveredAt: at(time) });
    await event(s, 'delivered', time);
    await repo(CustodyRecord).save({ tenantId: T, shipmentId: s.id, kind: 'delivered', actorType: 'delivery_link', lines: [], proofMethod: 'code', latitude: 6.6, longitude: 3.5, recordedAt: at(time), ...record });
  };
  const seen = (s: any, time: string, latitude: number, more: object = {}) => repo(VehicleTrail).insert({ tenantId: T, shipmentId: s.id, vehicleId: bike.id, driverId: musa.id, latitude, longitude: 3.4, seenAt: at(time), ...more });
  const day = (id = musa.id, scope: any = 'all', shipments: any = 'all') => replay.day(T, scope, shipments, id, DAY, ZONE);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_replay', [...ROAD_ENTITIES, CustodyRecord, Driver, FailedVisit, Partner, Shipment, ShipmentEvent, Vehicle, VehicleTrail]);
    replay = new ReplayService(db);
    musa = await rider('Musa Bello'); sani = await rider('Sani Umar', { branchId: ABJ });
    ngozi = await repo(Partner).save({ tenantId: T, code: 'C1', name: 'Ngozi Shoes', status: 'active' }); tolu = await repo(Partner).save({ tenantId: T, code: 'C2', name: 'Mama Tolu Cakes', status: 'active' });
    bike = await repo(Vehicle).save({ tenantId: T, branchId: LAG, code: 'VEH-1', registrationNumber: 'KJA-1-XY', type: 'motorbike' });
  });
  afterAll(() => db?.destroy());
  beforeEach(() => db.query('TRUNCATE shipments, shipment_events, custody_records, failed_visits, road_events, vehicle_trail'));

  it('tells the day in plain lines, in order, each with its place', async () => {
    const a = await load('Tunde Ade', '10:12'), b = await load('Bisi Ola', '10:13', { customerPartnerId: tolu.id });
    for (const [time, lat] of [['10:12', 6.5], ['10:20', 6.51], ['10:28', 6.52], ['10:36', 6.53], ['10:40', 6.54]] as const) await seen(a, time, lat);
    await done(a, '10:40');
    for (const [time, lat] of [['10:48', 6.55], ['10:53', 6.55], ['10:58', 6.55], ['11:03', 6.55], ['11:08', 6.56]] as const) await seen(b, time, lat);
    await repo(RoadEvent).save({ tenantId: T, shipmentId: b.id, driverId: musa.id, kind: 'stopped', startedAt: at('10:48'), endedAt: at('11:08'), answer: 'fuel' });
    await repo(RoadEvent).save({ tenantId: T, shipmentId: b.id, driverId: musa.id, kind: 'breakdown', startedAt: at('11:09'), endedAt: at('11:20'), note: 'Flat tyre' });
    await repo(FailedVisit).save({ tenantId: T, shipmentId: b.id, driverId: musa.id, reason: 'nobody was there', latitude: 6.6, longitude: 3.4 });
    await db.query(`UPDATE failed_visits SET at = $1`, [at('11:30')]);
    const x = await day();
    expect(x).toMatchObject({ rider: { name: 'Musa Bello' }, vehicle: { registrationNumber: 'KJA-1-XY', type: 'motorbike' }, delivered: 1 });
    expect(x.points).toHaveLength(10);
    expect(x.km).toBeGreaterThan(5);
    expect(x.stops.map((s) => [s.at - secs('10:00'), s.title, s.detail])).toEqual([
      [720, 'Picked up 2 deliveries', 'For Ngozi Shoes, Mama Tolu Cakes'],
      [2400, 'Delivered to Tunde Ade', 'For Ngozi Shoes'],
      [2880, 'Stood still for 20 min', 'They said: buying fuel'],
      [4140, 'Breakdown', 'Flat tyre'],
      [5400, "Couldn't deliver to Bisi Ola", 'Nobody was there. For Mama Tolu Cakes'],
    ]);
    expect(x.stops[0]).toMatchObject({ latitude: 6.5, longitude: 3.4, deliveries: [{ number: a.number }, { number: b.number }] }); // where the phone was then
    expect(x.stops[1]).toMatchObject({ latitude: 6.6, longitude: 3.5 }); // where it was handed over
    expect(x.gaps).toEqual([]);
  });

  it('says where nothing is known, and why, and joins nothing over it', async () => {
    const a = await load('Tunde Ade', '12:50');
    for (const [time, lat] of [['13:00', 6.5], ['13:05', 6.51], ['13:10', 6.52], ['13:40', 6.6], ['13:45', 6.61]] as const) await seen(a, time, lat);
    await done(a, '13:50');
    const b = await load('Bisi Ola', '16:00');
    await seen(b, '16:00', 6.61);
    const x = await day();
    expect(x.gaps).toEqual([{ from: secs('13:10'), to: secs('13:40'), kind: 'quiet' }, { from: secs('13:45'), to: secs('16:00'), kind: 'free' }]);
    expect(x.km).toBeLessThan(4); // the 9 km nobody saw don't count
  });

  it('keeps the day of whoever carried it then, also when somebody else took it later', async () => {
    const s = await load('Tunde Ade', '09:00');
    await seen(s, '09:00', 6.5);
    await repo(FailedVisit).save({ tenantId: T, shipmentId: s.id, driverId: musa.id, reason: 'Wrong address' });
    await db.query(`UPDATE failed_visits SET at = $1`, [at('10:00')]);
    await repo(Shipment).update(s.id, { driverId: sani.id });
    await event(s, 'dispatched', '15:00');
    await seen(s, '15:00', 6.7, { driverId: sani.id });
    await done(s, '15:30');
    expect((await day()).stops.map((x) => x.title)).toEqual(['Picked up for Ngozi Shoes', "Couldn't deliver to Tunde Ade"]);
    expect((await day()).points).toHaveLength(1);
    expect((await day(sani.id)).stops.map((x) => x.title)).toEqual(['Delivered to Tunde Ade']);
    expect((await replay.riders(T, 'all', 'all', DAY, ZONE)).data).toEqual([{ id: musa.id, name: 'Musa Bello', deliveries: 0 }, { id: sani.id, name: 'Sani Umar', deliveries: 1 }]);
  });

  it('keeps to the day of the business, the branches somebody works in and what they may see', async () => {
    const s = await load('Tunde Ade', '10:00');
    await seen(s, '10:00', 6.5);
    await repo(VehicleTrail).insert({ tenantId: T, shipmentId: s.id, driverId: musa.id, latitude: 6.9, longitude: 3.4, seenAt: at('00:10', '2026-12-11') }); // 23:10 UTC on the 10th
    await done(s, '10:30');
    expect((await day()).points).toHaveLength(1);
    await expect(day(musa.id, [ABJ])).rejects.toMatchObject({ response: { code: 'DRIVER_NOT_FOUND' } });
    await expect(replay.day(OTHER, 'all', 'all', musa.id, DAY, ZONE)).rejects.toMatchObject({ response: { code: 'DRIVER_NOT_FOUND' } });
    expect((await replay.riders(T, [ABJ], 'all', DAY, ZONE)).data).toEqual([]);
    expect((await replay.riders(T, [ABJ], 'all', DAY, ZONE, LAG)).data).toEqual([]);
    expect((await replay.riders(OTHER, 'all', 'all', DAY, ZONE)).data).toEqual([]);
    // Without the right to see deliveries: the way, and nothing about what was carried.
    expect(await day(musa.id, 'all', null)).toMatchObject({ delivered: null, stops: [], points: [[secs('10:00'), 6.5, 3.4]] });
    expect((await day(musa.id, 'all', [ABJ])).stops).toEqual([]);
    expect((await replay.riders(T, 'all', null, DAY, ZONE)).data).toEqual([{ id: musa.id, name: 'Musa Bello', deliveries: null }]);
  });

  it('puts the time at the door on the delivery, not on a line of its own', async () => {
    const s = await load('Tunde Ade', '10:00');
    for (const [time, lat] of [['10:20', 6.6], ['10:25', 6.6], ['10:30', 6.6], ['10:35', 6.6], ['10:40', 6.6]] as const) await seen(s, time, lat);
    await done(s, '10:40', { proofMethod: 'photo' });
    expect((await day()).stops.map((x) => [x.title, x.detail]).slice(1)).toEqual([['Delivered to Tunde Ade', 'For Ngozi Shoes. Without the code, a photo was taken. There for 20 min']]);
  });

  it('counts a silence at the end only for today', () => {
    const p: Point[] = [[0, 6.5, 3.4], [300, 6.5, 3.4]], carried = [{ from: 0, to: 5000 }];
    expect(gaps(p, carried)).toEqual([]);
    expect(gaps(p, carried, 5000)).toEqual([{ from: 300, to: 5000, kind: 'quiet' }]);
    expect(gaps(p, carried, 700)).toEqual([]);
    expect(stood([[0, 6.5, 3.4], [300, 6.5, 3.4], [3000, 6.5, 3.4]])).toEqual([]); // silent in between: nobody knows whether it stood there
  });
});
