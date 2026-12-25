/** Rented trucks and going along with a load, against a real Postgres database (atlas_test_followers, emptied on every run). */
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { ROAD_ENTITIES } from '../road/road.entity';
import { SettingsService } from '../settings/settings.service';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { agree } from '../consent/consent';
import { CONSENT_ENTITIES } from '../consent/consent.entity';
import { DeliveryLink } from '../pod/pod.entity';
import { apartKm, FollowersService } from './followers.service';
import { ShipmentArrival, ShipmentWatch, VehiclePosition, VehicleTrail } from './position.entity';
import { TrackingService } from './tracking.service';

jest.setTimeout(60_000);

const id = (n: number) => `00000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, '0')}`;
const T = id(0xaa), OTHER = id(0xab), LAG = id(0xb1), ABJ = id(0xb2);
const ada = { userId: id(0xa1), tenantId: T, email: 'ada@chifoods.com' }, musa = { userId: id(0xa2), tenantId: T, email: 'musa@chifoods.com' }, owner = id(0xa3), stranger = id(0xa4);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

async function expectError(p: Promise<unknown>, code: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code });
}

describe('Rented trucks and following a load (real database)', () => {
  let db: DataSource, tracking: TrackingService, followers: FollowersService, shipments: ShipmentsService;
  let on = true, n = 0;
  const told: { to: string[]; title: string; detail: string; href: string }[] = [];
  const notices = { tell: async (_t: string, to: string[], what: any) => void told.push({ to: [...new Set(to)], ...what }) } as any;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_followers', [...CONSENT_ENTITIES, ...ROAD_ENTITIES, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason, DeliveryLink, VehiclePosition, VehicleTrail, ShipmentArrival, ShipmentWatch]);
    // Only the columns these questions read.
    await db.query(`DROP TABLE IF EXISTS users, tenants, organisation_settings, vehicles, drivers, locations, roles, role_assignments CASCADE`);
    await db.query(`CREATE TABLE users (id uuid PRIMARY KEY, tenant_id uuid, full_name text, status text)`);
    await db.query(`CREATE TABLE tenants (id uuid PRIMARY KEY, status text)`);
    await db.query(`CREATE TABLE organisation_settings (tenant_id uuid PRIMARY KEY, settings jsonb)`);
    await db.query(`CREATE TABLE vehicles (id uuid, tenant_id uuid, type text, registration_number text)`);
    await db.query(`CREATE TABLE drivers (id uuid, tenant_id uuid, full_name text, phone text)`);
    await db.query(`CREATE TABLE locations (id uuid, tenant_id uuid, name text, latitude numeric, longitude numeric)`);
    await db.query(`CREATE TABLE roles (id uuid, is_system boolean)`);
    await db.query(`CREATE TABLE role_assignments (user_id uuid, tenant_id uuid, role_id uuid)`);
    await db.query(`INSERT INTO roles VALUES ($1, true)`, [id(0xc1)]);
    await db.query(`INSERT INTO role_assignments VALUES ($1, $2, $3)`, [owner, T, id(0xc1)]);
    await db.query(`INSERT INTO users VALUES ($1,$5,'Ada Eze','active'), ($2,$5,'Musa Sani','active'), ($3,$5,'Ngozi Obi','active'), ($4,$6,'Tunde Bello','active')`, [ada.userId, musa.userId, owner, stranger, T, OTHER]);
    await db.query(`INSERT INTO tenants VALUES ($1,'active'), ($2,'active')`, [T, OTHER]);
    await db.query(`INSERT INTO organisation_settings VALUES ($1,'{}')`, [T]);
    const settings = { isModuleEnabled: async () => on, getOrganisation: async () => ({ country: 'NG' }), normalisePhone: SettingsService.prototype.normalisePhone } as any;
    const r = (e: any) => db.getRepository(e) as any;
    tracking = new TrackingService(db);
    followers = new FollowersService(db, tracking, settings, notices);
    shipments = new ShipmentsService(db, r(Shipment), r(ShipmentLine), r(ShipmentEvent), r(ShipmentReason), null as any, null as any, null as any, null as any, null as any, null as any, settings, null as any, { record: async () => undefined } as any, notices);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    told.length = 0;
    on = true;
    await db.query('TRUNCATE shipments, shipment_events, vehicle_positions, vehicle_trail, shipment_watch, delivery_links');
    await db.query(`UPDATE organisation_settings SET settings = '{}'`);
  });

  const load = (extra: object = {}): Promise<Shipment> => db.getRepository(Shipment).save({ tenantId: T, number: `SHP-${++n}`, branchId: LAG, sourceType: 'direct', status: 'dispatched', dispatchedAt: ago(300), provision: 'external', providerName: 'Sani Umar', truckDriver: 'Sani Umar', truckDriverPhone: '+2348031112222', truckPlate: 'KJA-482XB', ...extra } as any) as any;
  const sentBy = (s: Shipment, by: string) => db.getRepository(ShipmentEvent).save({ tenantId: T, shipmentId: s.id, toStatus: 'dispatched', actorType: 'user', actorId: by });
  const truckSeen = (s: Shipment, minutes: number, latitude = 6.5, longitude = 3.4) => db.getRepository(VehiclePosition).upsert({ tenantId: T, shipmentId: s.id, latitude, longitude, seenAt: ago(minutes), source: 'driver' }, ['shipmentId']);
  const get = (s: Shipment) => db.getRepository(Shipment).findOneByOrFail({ id: s.id });

  it('gives a load to a rented truck: the driver stands in when there is no company, and the number is written one way', async () => {
    const s = await load({ status: 'draft', dispatchedAt: null, provision: null, providerName: null, truckDriver: null, truckDriverPhone: null, truckPlate: null });
    await expectError(shipments.assign(ada, s.id, { provision: 'external' as any }), 'PROVIDER_REQUIRED');
    await expectError(shipments.assign(ada, s.id, { provision: 'external' as any, truckDriver: 'Sani Umar', followedBy: stranger }), 'FOLLOWER_NOT_FOUND');
    const x = await shipments.assign(ada, s.id, { provision: 'external' as any, truckDriver: 'Sani Umar', truckDriverPhone: '0803 111 2222', truckPlate: 'KJA-482XB', followedBy: musa.userId });
    expect(x).toMatchObject({ status: 'assigned', providerName: 'Sani Umar', truckDriverPhone: '+2348031112222', followedBy: musa.userId });
    expect(told).toEqual([expect.objectContaining({ to: [musa.userId], href: '/following' })]);
  });

  it('changes the truck on the road, closes the first driver’s link, and never gives his number to the next one', async () => {
    const s = await load();
    const link = await db.getRepository(DeliveryLink).save({ tenantId: T, shipmentId: s.id, role: 'driver' as any, tokenHash: 'x', expiresAt: ago(-60) });
    const same = await shipments.changeTruck(ada, s.id, { followedBy: musa.userId });
    expect(same.truckDriverPhone).toBe('+2348031112222');
    expect((await db.getRepository(DeliveryLink).findOneByOrFail({ id: link.id })).usedAt).toBeNull();
    const x = await shipments.changeTruck(ada, s.id, { truckDriver: 'Bello Garba', truckPlate: 'ABC-111XY', note: 'Broke down at Ore' });
    expect(x).toMatchObject({ status: 'dispatched', truckDriver: 'Bello Garba', truckDriverPhone: null, providerName: 'Bello Garba' });
    const company = await load({ providerName: 'Kano Haulage' });
    expect((await shipments.changeTruck(ada, company.id, { truckDriver: 'Bello Garba' })).providerName).toBe('Kano Haulage');
    expect(x.events.at(-1)!.note).toBe('Truck changed: ABC-111XY, Bello Garba. Broke down at Ore');
    expect((await db.getRepository(DeliveryLink).findOneByOrFail({ id: link.id })).usedAt).not.toBeNull();
    const done = await load({ status: 'delivered' });
    await expectError(shipments.changeTruck(ada, done.id, { truckPlate: 'X' }), 'SHIPMENT_INVALID_STATUS');
    await expectError(shipments.changeTruck(ada, s.id, { truckPlate: 'X' }, [ABJ]), 'SHIPMENT_NOT_FOUND');
  });

  it('finds only people of this business to go along', async () => {
    expect((await followers.people(T, 'musa')).map((p: any) => p.name)).toEqual(['Musa Sani']);
    expect((await followers.people(T, '', 2)).map((p: any) => p.name)).toEqual(['Ada Eze', 'Musa Sani']);
    expect(await followers.people(T, 'Tunde')).toEqual([]);
    expect(await followers.people(T, '%')).toEqual([]);
  });

  it('uses the follower’s phone while the driver’s is silent, and the driver’s again once it speaks', async () => {
    const a = await load({ followedBy: musa.userId }), b = await load({ followedBy: musa.userId }), waiting = await load({ followedBy: musa.userId, status: 'assigned', dispatchedAt: null }), notMine = await load();
    expect((await followers.mine(musa)).data.map((x: any) => x.id).sort()).toEqual([a.id, b.id, waiting.id].sort());
    expect((await followers.mine(ada)).data).toEqual([]);
    await truckSeen(b, 2, 7);
    await expectError(followers.position(musa, { latitude: 6.6, longitude: 3.4 }), 'CONSENT_NEEDED');
    await agree(db, { tenantId: T, userId: musa.userId, name: 'Musa Sani' }, 'location', 0);
    expect(await followers.position(musa, { latitude: 6.6, longitude: 3.4 })).toEqual({ saved: 2 });
    expect(await followers.where(T, a.id, 'all')).toMatchObject({ signal: 'live', truck: { latitude: 6.6, source: 'follower' }, follower: { name: 'Musa Sani', latitude: 6.6 }, apartKm: null });
    expect(await followers.where(T, b.id, 'all')).toMatchObject({ truck: { latitude: 7, source: 'driver' } });
    expect(await followers.where(T, notMine.id, 'all')).toMatchObject({ signal: 'none', truck: null, follower: null });
    await tracking.record(db.manager, await get(a), { latitude: 6.61, longitude: 3.4 });
    expect((await followers.where(T, a.id, 'all')).truck).toMatchObject({ latitude: 6.61, source: 'driver' });
    await expectError(followers.position(ada, { latitude: 6, longitude: 3 }), 'NOTHING_ON_THE_ROAD');
    await expectError(followers.where(T, a.id, [ABJ]), 'SHIPMENT_NOT_FOUND');
    await expectError(followers.where(OTHER, a.id, 'all'), 'SHIPMENT_NOT_FOUND');
  });

  it('says once that nothing was heard, again only after it was heard in between', async () => {
    const s = await load({ followedBy: musa.userId });
    await sentBy(s, ada.userId);
    await load({ truckDriverPhone: null, truckPlate: null }); // a parcel company nobody meant to track
    await load({ dispatchedAt: ago(30) }); // just left
    await followers.watch();
    await followers.watch();
    expect(told.map((x) => [x.to, x.title])).toEqual([[[ada.userId], `No signal from ${s.number}`], [[musa.userId], `Where is ${s.number}?`]]);
    expect(told[0].detail).toContain('It left 5 hours ago and nobody has shared a position yet.');
    told.length = 0;
    // Heard again, and then silent again.
    await db.query(`UPDATE shipment_watch SET silent_told_at = now() - interval '4 hours'`);
    await truckSeen(s, 150);
    await followers.watch();
    expect(told[0].detail).toContain('The last position came 2 hours ago.');
    expect(told[0].detail).not.toContain('+234');
  });

  it('tells the owners when the one who sent it off is the one who goes along', async () => {
    const s = await load({ followedBy: ada.userId });
    await sentBy(s, ada.userId);
    await followers.watch();
    expect(told.map((x) => x.to)).toEqual([[owner], [ada.userId]]);
  });

  it('stays quiet when the business turned it off, or has no shipments', async () => {
    await load();
    await db.query(`UPDATE organisation_settings SET settings = '{"lostSignalHours": 0}'`);
    await followers.watch();
    await db.query(`UPDATE organisation_settings SET settings = '{}'`);
    on = false;
    await followers.watch();
    expect(told).toEqual([]);
  });

  it('tells it when truck and follower stay far apart, once, and only when both were heard at the same moment', async () => {
    const s = await load({ followedBy: musa.userId });
    await sentBy(s, ada.userId);
    const both = async (km: number, truckMinutes = 0) => {
      await truckSeen(s, truckMinutes, 6.5 + km / 111);
      await db.getRepository(ShipmentWatch).upsert({ shipmentId: s.id, tenantId: T, userId: musa.userId, latitude: 6.5, longitude: 3.4, seenAt: new Date() }, ['shipmentId']);
    };
    await both(20, 2); // two minutes between them: says nothing
    await followers.watch();
    expect((await db.getRepository(ShipmentWatch).findOneByOrFail({ shipmentId: s.id })).apartSince).toBeNull();
    await both(20);
    await followers.watch();
    expect(told).toEqual([]);
    expect((await followers.where(T, s.id, 'all')).apartKm).toBeCloseTo(20, 0);
    await db.query(`UPDATE shipment_watch SET apart_since = now() - interval '6 minutes'`);
    await followers.watch();
    await followers.watch();
    expect(told).toEqual([expect.objectContaining({ to: [ada.userId, owner], title: `${s.number}: the truck and Musa Sani are 20 km apart` })]);
    // Hours later it is old news.
    await db.query(`UPDATE vehicle_positions SET seen_at = now() - interval '1 hour'`);
    await db.query(`UPDATE shipment_watch SET seen_at = now() - interval '1 hour'`);
    expect(await followers.where(T, s.id, 'all')).toMatchObject({ signal: 'lost', apartKm: null });
    // The truck goes silent now: the follower's phone doesn't stand in for it.
    await truckSeen(s, 30, 6.68);
    await followers.position(musa, { latitude: 6.5, longitude: 3.4 });
    expect((await followers.where(T, s.id, 'all')).truck).toMatchObject({ source: 'driver', latitude: 6.68 });
    // Together again.
    await both(0.2);
    await followers.watch();
    expect(await db.getRepository(ShipmentWatch).findOneByOrFail({ shipmentId: s.id })).toMatchObject({ apartSince: null, apartToldAt: null });
  });

  it('compares two places only when they are of the same moment', () => {
    expect(apartKm({ lat: 6, lng: 3, at: ago(0) }, { lat: 7, lng: 3, at: ago(0) })).toBeCloseTo(111, 0);
    expect(apartKm({ lat: 6, lng: 3, at: ago(0) }, { lat: 7, lng: 3, at: ago(3) })).toBeNull();
  });
});
