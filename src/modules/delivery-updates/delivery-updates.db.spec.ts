/** Arrival times, the customer's page and messages, against a real Postgres database (atlas_test_updates). TomTom and the message services are stood in for. */
import { DataSource } from 'typeorm';
import { Branch } from '../branches/entities/branch.entity';
import { openTestDb } from '../../common/testing/test-db';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { MESSAGE_ENTITIES } from '../messages/message.entity';
import { ROAD_ENTITIES } from '../road/road.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { Partner } from '../partners/entities/partner.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { CLIENT_LINK_ENTITIES } from '../client-links/client-link.entity';
import { OrganisationSettings, UPDATE_MOMENTS } from '../settings/entities/organisation-settings.entity';
import { FailedVisit, Shipment, ShipmentEvent, ShipmentLine } from '../shipments/shipment.entity';
import { ArrivalsService } from '../tracking/arrivals.service';
import { TrafficService } from '../tracking/traffic.service';
import { Route } from '../routes/route.entity';
import { ShipmentArrival, VehiclePosition, VehicleTrail } from '../tracking/position.entity';
import { TrackingService } from '../tracking/tracking.service';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { CustomerMessage, TrackingLink } from './delivery-update.entity';
import { DeliveryUpdatesService, dueNow } from './delivery-updates.service';
import { windowOf } from './wording';

jest.setTimeout(60_000);
const BRANCH = '00000000-0000-4000-8000-0000000000b1';
const ago = (m: number) => new Date(Date.now() - m * 60_000);
const IKEJA = { latitude: 6.6018, longitude: 3.3515 };

describe('Customer updates (real database)', () => {
  let db: DataSource, T: string, OTHER: string, customer: Partner, musa: Driver, n = 0;
  let traffic: TrafficService, arrivals: ArrivalsService, updates: DeliveryUpdatesService, tracking: TrackingService;
  let env: Record<string, string>;
  const out: { by: string; to: string; body: any }[] = [];
  const later: string[] = [];
  let refuse: string | null = null, busy = false;
  const say = (by: string) => async (_t: string, to: string, a: any, b?: any) => (refuse ? { sent: false, error: refuse, again: busy } : (out.push({ by, to, body: b ?? a }), { sent: true }));
  const user = () => ({ tenantId: T, userId: BRANCH, email: '' });
  const repo = (e: any) => db.getRepository<any>(e);
  const settings = (s: object, tenantId = T) => repo(OrganisationSettings).update(tenantId, { settings: { tellReceivers: true, customerUpdates: true, customerUpdatesBy: ['email'], ...s } });

  async function trip(extra: any = {}, seenMinutesAgo: number | null = 1) {
    const vehicle = await repo(Vehicle).save({ tenantId: T, branchId: BRANCH, code: `V-${++n}`, registrationNumber: `LSR-${n}-XA`, type: 'motorbike' });
    const s = await repo(Shipment).save({ tenantId: T, number: `SHP-${n}`, branchId: BRANCH, customerPartnerId: customer.id, createdBy: BRANCH, driverId: musa.id, vehicleId: vehicle.id, status: 'in_transit', dispatchedAt: ago(30), destinationAddress: { ...IKEJA }, receiverName: 'Bola Ade', ...extra });
    if (seenMinutesAgo !== null) await repo(VehiclePosition).save({ tenantId: T, shipmentId: s.id, vehicleId: s.vehicleId, latitude: 6.45, longitude: 3.39, seenAt: ago(seenMinutesAgo), heading: 10 });
    return s as Shipment;
  }
  const messages = (s: Shipment) => repo(CustomerMessage).find({ where: { shipmentId: s.id }, order: { createdAt: 'ASC' } });
  const arrives = (s: Shipment, minutes: number) => repo(ShipmentArrival).save({ shipmentId: s.id, tenantId: T, arrivesAt: ago(-minutes), kmLeft: 5, trafficMinutes: 4, source: 'traffic', route: [[6.45, 3.39], [6.6, 3.35]], checkedAt: new Date() });

  beforeAll(async () => {
    db = await openTestDb('atlas_test_updates', [...CLIENT_LINK_ENTITIES, ...ROAD_ENTITIES, Branch, ...MESSAGE_ENTITIES, Tenant, Route, User, Driver, Partner, PlatformAdmin, OrganisationSettings, FailedVisit, Shipment, ShipmentLine, ShipmentEvent, ShipmentArrival, VehiclePosition, VehicleTrail, Vehicle, CustomerMessage, TrackingLink]);
    for (const name of ['Bello Riders', 'Okoro Riders']) {
      const t = await repo(Tenant).save({ name, slug: name.toLowerCase().replace(' ', '-'), countryCode: 'NG', country: 'NG' });
      await repo(OrganisationSettings).save({ tenantId: t.id, tradingName: name, country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', language: 'en', settings: {} });
      if (T) OTHER = t.id;
      else T = t.id;
    }
    customer = await repo(Partner).save({ tenantId: T, code: 'CUS-1', name: 'Mama Ngozi Stores', email: 'orders@mamangozi.example.com', phone: '+2348031112222' });
    musa = await repo(Driver).save({ tenantId: T, branchId: BRANCH, code: 'DRV-1', fullName: 'Musa Bello', phone: '+2348030000000', licenceNumber: 'A1', licenceExpiresAt: '2030-01-01' });
    const config: any = { get: (k: string) => env[k] };
    traffic = new TrafficService(config);
    arrivals = new ArrivalsService(db, traffic);
    tracking = new TrackingService(db);
    updates = new DeliveryUpdatesService(db, { email: say('email'), sms: say('sms'), whatsapp: say('whatsapp') } as any, { record: async () => null, recordMany: async () => null } as any, config, { add: async (_: string, p: { id: string }) => void later.push(p.id) } as any, traffic);
  });
  beforeEach(async () => {
    env = { WEB_APP_URL: 'https://atlas.example.com' };
    out.length = 0;
    refuse = null;
    busy = false;
    later.length = 0;
    for (const e of [CustomerMessage, TrackingLink, ShipmentArrival, VehiclePosition, Shipment]) await repo(e).createQueryBuilder().delete().execute();
    await repo(Partner).update(customer.id, { updatesBy: null });
    await settings({});
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => db?.destroy());

  it('has the words ready for somebody who sends them from their own WhatsApp, and remembers who was told', async () => {
    const a = await trip({ receiverName: 'Kemi Ojo', receiverPhone: '+2348031112299', charge: 3000, feeFrom: 'receiver', collectGoods: 20000 }), b = await trip({ status: 'assigned', dispatchedAt: null }), later = await trip({ status: 'assigned', dispatchedAt: null, expectedDeliveryTo: '2099-01-01' });
    await trip({ status: 'draft', dispatchedAt: null });
    const list = async (u: any = user(), scope: any = 'all') => (await updates.toTell(u, undefined, scope)).data as any[]; // to receivers
    const [first, second, ...none] = await list();
    expect([first.id, second.id, none]).toEqual([a.id, b.id, []]);
    expect(first).toMatchObject({ told: false, phone: '+2348031112299' });
    expect(first.words).toBe(`Hello Kemi, Bello Riders is bringing your delivery from Mama Ngozi Stores. Follow it here: ${first.url} Please have ₦23,000 ready. Your 4-digit code is on that page: say it to the rider only when you have your goods.`);
    expect((await list({ ...user(), hidden: ['prices'] }))[0].words).not.toMatch(/₦/);
    await settings({ customerUpdates: false, deliveryCode: false });
    expect(second.words && (await list())[1].words).not.toMatch(/code/);
    await updates.told(user(), a.id, 'all');
    await updates.page(first.url.split('/').pop());
    expect((await list()).map((x) => [x.id, x.told, !!x.openedAt])).toEqual([[b.id, false, false], [a.id, true, true]]);
    expect((await updates.log(T, a.id, 'all')).shared).toMatchObject({ toldAt: expect.any(Date), openedAt: expect.any(Date) });
    expect(await list({ ...user(), tenantId: OTHER })).toEqual([]);
    expect(await list(user(), [OTHER])).toEqual([]);
    await repo(Partner).update(customer.id, { updatesBy: 'none' });
    expect(await list()).toEqual([]);
    expect((await updates.link(user(), later.id, 'all')).url).toMatch(/\/t\//);
  });

  describe('told to the client, who tells their own customer', () => {
    beforeEach(() => settings({ tellReceivers: false }));

    it('sends the code when it sets off, whatever is turned off, and keeps the code out of what the office reads', async () => {
      await settings({ tellReceivers: false, customerUpdates: false });
      const s = await trip({ receiverName: 'Kemi Ojo', receiverPhone: '+2348039990000', receiverEmail: 'kemi@example.com' });
      expect(await updates.tellAll()).toBe(1);
      const [m] = await messages(s), code = updates.code(s.id);
      expect(m).toMatchObject({ moment: 'on_the_way', channel: 'email', sentTo: 'orders@mamangozi.example.com', status: 'sent' });
      expect(m.text).toBe('It is on the way to Kemi Ojo.');
      expect(out).toHaveLength(1);
      expect(out[0].body).toContain(`Code for ${s.number}: ${code}, share it with your customer.`);
      expect(out[0].body).toMatch(new RegExp(`/s/[\\w-]{32}/${s.id}`));
      const log = await updates.log(T, s.id, 'all');
      expect(log).toMatchObject({ to: 'client', codeGoes: true, automatic: false, phone: '+2348031112222' });
      // As a number of its own: a phone number can hold the same four digits by chance.
      expect(JSON.stringify(log)).not.toMatch(new RegExp(`(?<!\\d)${code}(?!\\d)`));
      // Nothing else goes out while messages are off.
      await repo(Shipment).update(s.id, { status: 'delivered', deliveredAt: new Date() });
      expect(await updates.tellAll()).toBe(0);
    });

    it('goes by SMS to a client without an email, never to the receiver, and to nobody without a client', async () => {
      await repo(Partner).update(customer.id, { email: null });
      const s = await trip({ receiverEmail: 'kemi@example.com', receiverPhone: '+2348039990000' });
      const none = await trip({ customerPartnerId: null, receiverEmail: 'kemi@example.com' });
      expect(await updates.tellAll()).toBe(1);
      expect(out).toEqual([{ by: 'sms', to: '+2348031112222', body: expect.stringContaining(updates.code(s.id)) }]);
      // The rest would each cost an SMS nobody asked for.
      await repo(Shipment).update(s.id, { status: 'delivered', deliveredAt: new Date() });
      expect(await updates.tellAll()).toBe(0);
      expect(await messages(s)).toHaveLength(1);
      expect(await updates.sendNow(user(), s.id, 'all')).toMatchObject({ sentTo: '+2348031112222' });
      out.length = 0;
      await expect(updates.sendNow(user(), none.id, 'all')).rejects.toMatchObject({ response: { code: 'NO_CLIENT' } });
      await expect(updates.link(user(), none.id, 'all')).rejects.toMatchObject({ response: { code: 'NO_CLIENT' } });
      await repo(Partner).update(customer.id, { email: 'orders@mamangozi.example.com' });
    });

    it('has one message for each client with all of today, and only for who may see money and phones', async () => {
      const a = await trip(), b = await trip({ status: 'assigned', dispatchedAt: null });
      const { to, data } = (await updates.toTell(user(), undefined, 'all')) as any;
      expect(to).toBe('client');
      expect(data).toMatchObject([{ id: customer.id, name: 'Mama Ngozi Stores', phone: '+2348031112222', told: false, deliveries: [{ id: a.id }, { id: b.id }] }]);
      expect(data[0].words).toMatch(/^Hello Mama Ngozi Stores, Bello Riders is taking care of your 2 deliveries today\. Follow it here: https:\/\/atlas\.example\.com\/s\/[\w-]{32} The delivery code is on that page/);
      await expect(updates.toTell({ ...user(), hidden: ['prices'] } as any, undefined, 'all')).rejects.toMatchObject({ response: { code: 'PAGE_NOT_YOURS_TO_SEND' } });
      await updates.toldClient(user(), customer.id, 'all');
      expect(((await updates.toTell(user(), undefined, 'all')) as any).data).toMatchObject([{ told: true }]);
      await expect(updates.toldClient({ ...user(), tenantId: OTHER }, customer.id, 'all')).rejects.toMatchObject({ response: { code: 'NOTHING_TO_TELL' } });
    });

    it('a client who was cut off gets a page that only shows the delivery', async () => {
      const s = await trip();
      await updates.link(user(), s.id, 'all');
      await db.query('UPDATE client_links SET closed_at = now()');
      const { url } = await updates.link(user(), s.id, 'all');
      expect(url).toMatch(/\/t\//);
      expect(await updates.page(url.split('/').pop()!)).toMatchObject({ code: null, ready: null });
      expect(((await updates.toTell(user(), undefined, 'all')) as any).data).toEqual([]);
      await db.query('TRUNCATE client_links, client_days');
    });

    it('the page for their customer says only how it ended, and opens again when it goes out again', async () => {
      const s = await trip(), token = (await updates.shareLink(s.id, T)).url.split('/').pop()!;
      await arrives(s, 20);
      expect(await updates.page(token)).toMatchObject({ from: 'Mama Ngozi Stores', over: null, code: null, position: expect.any(Object) });
      await repo(Shipment).update(s.id, { status: 'delivered', deliveredAt: ago(5) });
      expect(await updates.page(token)).toMatchObject({ status: 'delivered', over: { at: expect.any(Date) }, position: null, destination: null, carrier: null, arrival: null });
      await repo(Shipment).update(s.id, { status: 'delivery_failed', deliveredAt: null });
      expect(await updates.page(token)).toMatchObject({ over: { at: expect.any(Date) }, visit: null, position: null });
      await repo(Shipment).update(s.id, { status: 'in_transit' });
      expect(await updates.page(token)).toMatchObject({ over: null });
      // An address a receiver got before the switch was turned off: to look at, nothing more.
      const own = (await repo(TrackingLink).findOneBy({ shipmentId: s.id })).token;
      expect(await updates.page(own)).toMatchObject({ code: null });
      await expect(updates.came(own, false)).rejects.toMatchObject({ response: { code: 'NOTHING_TO_ANSWER' } });
    });
  });

  it('asks TomTom with the kind of vehicle, keeps the road, and does not ask again too soon', async () => {
    env.TOMTOM_API_KEY = 'secret-key';
    const points = Array.from({ length: 900 }, (_, i) => ({ latitude: 6.45 + i / 10_000, longitude: 3.39 }));
    const fetch = jest.spyOn(global, 'fetch').mockImplementation(async () => Response.json({ routes: [{ summary: { travelTimeInSeconds: 2400, lengthInMeters: 21_300, trafficDelayInSeconds: 660 }, legs: [{ points }] }] }));
    const s = await trip();
    expect(await arrivals.refresh()).toBe(1);
    expect(String(fetch.mock.calls[0][0])).toContain('6.45,3.39:6.6018,3.3515/json');
    expect(String(fetch.mock.calls[0][0])).toContain('travelMode=motorcycle');
    const a = await repo(ShipmentArrival).findOneBy({ shipmentId: s.id });
    expect(a).toMatchObject({ source: 'traffic', trafficMinutes: 11 });
    expect(a.route.length).toBeLessThanOrEqual(201);
    expect(a.route.at(-1)).toEqual([points.at(-1)!.latitude, 3.39]);
    expect(await arrivals.refresh()).toBe(0);
    const item = (await tracking.map(T, { vehicles: 'all', shipments: 'all', drivers: 'all' })).items.find((i) => i.shipment?.id === s.id)!;
    expect(item.shipment).toMatchObject({ minutesLeft: 40, kmLeft: 21.3, traffic: true });
    expect(item.position).toMatchObject({ heading: 10 });
    expect((await tracking.trip(T, 'all', s.id)).route.length).toBeGreaterThan(100);
    expect(await tracking.trip(OTHER, 'all', s.id)).toBeNull();
    expect(await tracking.trip(T, [OTHER], s.id)).toBeNull();
    await repo(ShipmentArrival).update(s.id, { checkedAt: ago(6) });
    expect(await arrivals.refresh()).toBe(1);
  });

  it('guesses without a key, and rests after TomTom fails, never logging the key', async () => {
    const s = await trip();
    await arrivals.refresh();
    expect(await repo(ShipmentArrival).findOneBy({ shipmentId: s.id })).toMatchObject({ source: 'guess', route: null });
    env.TOMTOM_API_KEY = 'secret-key';
    const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('', { status: 403 }));
    const warn = jest.spyOn((traffic as any).logger, 'warn').mockImplementation(() => undefined);
    await trip();
    await trip();
    await arrivals.refresh();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-key');
  });

  it('leaves out trips nobody has heard from, or with no place to go', async () => {
    await trip({}, 40);
    await trip({ destinationAddress: { line1: '14 Allen Avenue' } });
    expect(await arrivals.refresh()).toBe(0);
  });

  describe('a rider with several deliveries', () => {
    const at = (latitude: number) => ({ line1: 'Somewhere', latitude, longitude: 3.39 });
    const times = async (...list: Shipment[]) => Promise.all(list.map(async (s) => { const a = await repo(ShipmentArrival).findOneBy({ shipmentId: s.id }); return [a.stopsBefore, Math.round((a.arrivesAt.getTime() - Date.now()) / 60_000)]; }));

    it('gets a number and a time for each, again after every drop, and who must leave goes first', async () => {
      const near = await trip({ destinationAddress: at(6.46) }), far = await trip({ vehicleId: near.vehicleId, destinationAddress: at(6.55) }, null), middle = await trip({ vehicleId: near.vehicleId, destinationAddress: at(6.5) }, null);
      expect(await arrivals.refresh()).toBe(3);
      const [[a, first], [b, second], [c, third]] = await times(near, middle, far);
      expect([a, b, c]).toEqual([0, 1, 2]);
      expect(second - first).toBeGreaterThan(10); // the road, and ten minutes at the door
      expect(third).toBeGreaterThan(second);
      expect((await updates.page(await token(far))).arrival).toMatchObject({ before: 2, sure: true, heard: true });
      expect(await arrivals.refresh()).toBe(0);

      await repo(Shipment).update(near.id, { status: 'delivered', deliveredAt: new Date(), updatedAt: new Date(Date.now() + 1000) });
      expect(await arrivals.refresh()).toBe(2);
      expect((await times(middle, far)).map(([n]) => n)).toEqual([0, 1]);

      await repo(Shipment).update(far.id, { customerBefore: ago(-15) });
      await repo(ShipmentArrival).update({ tenantId: T }, { checkedAt: ago(20) });
      await arrivals.refresh();
      expect((await times(far, middle)).map(([n]) => n)).toEqual([0, 1]);
    });

    it('is counted from the last door when the phone is silent, says so, and stops when it can not be true', async () => {
      const done = await trip({ status: 'delivered', deliveredAt: ago(20), destinationAddress: at(6.46) }, null);
      const next = await trip({ vehicleId: done.vehicleId, destinationAddress: at(6.65) }, null);
      expect(await arrivals.refresh()).toBe(1);
      const { arrival } = await updates.page(await token(next));
      expect(arrival).toMatchObject({ before: 0, heard: false, traffic: false });
      expect(arrival!.to.getTime() - Math.max(Date.now(), arrival!.from.getTime())).toBeGreaterThan(19 * 60_000);
      await repo(ShipmentArrival).createQueryBuilder().delete().execute();
      await repo(Shipment).update(done.id, { deliveredAt: ago(170) });
      await repo(Shipment).update(next.id, { dispatchedAt: ago(180) });
      expect(await arrivals.refresh()).toBe(0);
    });
    const token = async (s: Shipment) => (await updates.link(user(), s.id, 'all')).url.split('/').pop()!;
  });

  it('tells the customer once per moment, in the order things happen', async () => {
    const s = await trip();
    await arrives(s, 60);
    expect(await updates.tellAll()).toBe(1);
    expect(await updates.tellAll()).toBe(0);
    expect(out).toEqual([{ by: 'email', to: 'orders@mamangozi.example.com', body: expect.stringContaining('https://atlas.example.com/t/') }]);
    expect((await messages(s))[0]).toMatchObject({ moment: 'on_the_way', status: 'sent', text: expect.stringMatching(/on the way, expected between .+ and .+\./) });
    await db.query(`UPDATE customer_messages SET created_at = now() - interval '10 minutes'`);
    await arrives(s, 70);
    expect(await updates.tellAll()).toBe(0); // ten minutes more isn't worth a message
    await arrives(s, 95);
    await updates.tellAll();
    await db.query(`UPDATE customer_messages SET created_at = created_at - interval '10 minutes'`);
    await arrives(s, 8);
    await updates.tellAll();
    await repo(Shipment).update(s.id, { status: 'delivered', deliveredAt: new Date() });
    await updates.tellAll();
    await updates.tellAll();
    expect((await messages(s)).map((m: any) => m.moment).sort()).toEqual(['delayed', 'delivered', 'nearby', 'on_the_way']);
  });

  it('two servers at once send one message', async () => {
    await arrives(await trip(), 60);
    await Promise.all([updates.tellAll(), updates.tellAll(), updates.tellAll()]);
    expect(out).toHaveLength(1);
  });

  it("uses the customer's own way first, and the receiver of this delivery before the customer", async () => {
    await repo(Partner).update(customer.id, { updatesBy: 'whatsapp' });
    const s = await trip({ receiverPhone: '+2348099999999' });
    await arrives(s, 60);
    await updates.tellAll();
    expect(out).toEqual([{ by: 'whatsapp', to: '+2348099999999', body: ['Bola Ade', s.number, 'Bello Riders', expect.any(String), expect.stringContaining('/t/')] }]);
    expect(out[0].body.join('')).not.toMatch(/\n/); // WhatsApp refuses line breaks
    await repo(Partner).update(customer.id, { updatesBy: 'none' });
    await arrives(await trip(), 60);
    expect(await updates.tellAll()).toBe(0);
    await expect(updates.sendNow(user(), s.id, 'all')).rejects.toMatchObject({ response: { code: 'CUSTOMER_REFUSED' } });
  });

  it('stays quiet when turned off, for a moment turned off, for old news, and names no time when the order is not known', async () => {
    await settings({ customerUpdates: false });
    const s = await trip();
    await arrives(s, 60);
    expect(await updates.tellAll()).toBe(0);
    await settings({ customerUpdatesWhen: UPDATE_MOMENTS.filter((m) => m !== 'on_the_way') });
    expect(await updates.tellAll()).toBe(0);
    await settings({});
    await repo(Shipment).update(s.id, { dispatchedAt: ago(60 * 13) });
    expect(await updates.tellAll()).toBe(0);
    await repo(Shipment).update(s.id, { dispatchedAt: ago(30) });
    const second = await trip({ vehicleId: s.vehicleId }, null);
    await repo(Shipment).update(s.id, { destinationAddress: { line1: 'Behind the market' } }); // not on the map
    await updates.tellAll();
    expect((await messages(second))[0].text).toBe('It is on the way.');
  });

  it('goes out by every way that is ticked, skips one without an address, and each only once', async () => {
    await settings({ customerUpdatesBy: ['email', 'whatsapp'] });
    const s = await trip();
    await arrives(s, 60);
    await Promise.all([updates.tellAll(), updates.tellAll()]);
    expect(out.map((o) => o.by).sort()).toEqual(['email', 'whatsapp']);
    expect((await updates.log(T, s.id, 'all')).channels).toEqual(['email', 'whatsapp']);
    await repo(Partner).update(customer.id, { email: null });
    out.length = 0;
    expect(await updates.sendNow(user(), s.id, 'all')).toEqual({ sentTo: '+2348031112222' });
    expect(out.map((o) => o.by)).toEqual(['whatsapp']);
    await repo(Partner).update(customer.id, { email: 'orders@mamangozi.example.com' });
  });

  it('a business that chose one way before keeps it', async () => {
    await repo(OrganisationSettings).update(T, { settings: { tellReceivers: true, customerUpdates: true, customerUpdatesBy: 'sms' } });
    await updates.severalWays();
    await updates.severalWays();
    expect((await repo(OrganisationSettings).findOneBy({ tenantId: T })).settings).toMatchObject({ customerUpdates: true, customerUpdatesBy: ['sms'] });
  });

  describe('where it is, every so many minutes', () => {
    const base = (extra: object = {}): any => ({ status: 'in_transit', dueBy: null, today: '2026-12-25', hour: 14, answer: null, dispatchedAt: ago(90), arrivesAt: ago(-60), seenAt: ago(1), lat: 6.5, lng: 3.4, regularOff: false, unsure: 0, before: 0, settings: { customerUpdatesEvery: 5 }, ...extra });
    const past = (minutes: number, extra: object = {}) => [{ moment: 'on_the_way', at: ago(minutes), toldArrivesAt: ago(-60), lat: 6.45, lng: 3.39, ...extra }];

    it('waits for its time, and only while somebody knows where it is', () => {
      expect(dueNow(base(), past(3))).toBeNull();
      expect(dueNow(base(), past(5))).toBe('where_now');
      expect(dueNow(base({ settings: {} }), past(50))).toBeNull(); // off unless the business turns it on
      expect(dueNow(base({ settings: { customerUpdatesEvery: 30 } }), past(20))).toBeNull();
      expect(dueNow(base({ seenAt: ago(60) }), past(50))).toBeNull();
      expect(dueNow(base({ regularOff: true }), past(50))).toBeNull();
      expect(dueNow(base({ unsure: 2 }), past(5))).toBe('where_now');
      expect(dueNow(base({ unsure: 1, othersFirst: true }), past(5))).toBeNull(); // nothing to say that helps
      expect(dueNow(base({ status: 'delivered' }), past(50))).toBe('delivered');
    });
    it('says nothing while it stands still and nothing changed, and rests at night', () => {
      const here = { lat: 6.5, lng: 3.4 };
      expect(dueNow(base(), past(20, here))).toBeNull();
      expect(dueNow(base({ arrivesAt: ago(-75) }), past(20, here))).toBe('where_now'); // stuck in traffic: another time
      expect(dueNow(base({ hour: 23, arrivesAt: ago(-300) }), past(20, { toldArrivesAt: ago(-300) }))).toBeNull();
      expect(dueNow(base({ hour: 23 }), past(20))).toBe('where_now'); // it still comes tonight
    });
    it('what is told once goes first', () => {
      expect(dueNow(base({ arrivesAt: ago(-10) }), past(6, { toldArrivesAt: ago(-10) }))).toBe('nearby');
      expect(dueNow(base({ arrivesAt: ago(-120) }), past(6))).toBe('delayed');
    });

    it('sends again and again until it arrives, and the customer can stop it', async () => {
      env.TOMTOM_API_KEY = 'secret-key';
      (traffic as any).restUntil = 0; // an earlier test made it fail
      const fetch = jest.spyOn(global, 'fetch').mockImplementation(async () => Response.json({ addresses: [{ address: { municipalitySubdivision: 'Ojota', municipality: 'Lagos' } }] }));
      await settings({ customerUpdatesEvery: 5, customerUpdatesBy: ['email', 'sms'] });
      const s = await trip();
      await arrives(s, 60);
      await updates.tellAll();
      let lat = 6.45;
      const later5 = async () => {
        await db.query(`UPDATE customer_messages SET created_at = created_at - interval '5 minutes'`);
        lat += 0.02;
        await repo(VehiclePosition).update({ shipmentId: s.id }, { latitude: lat, seenAt: new Date() });
        return updates.tellAll();
      };
      expect(await later5()).toBe(2);
      expect(await updates.tellAll()).toBe(0);
      expect(await later5()).toBe(2);
      const told = (await messages(s)).filter((m: any) => m.moment === 'where_now');
      expect(told.map((m: any) => `${m.channel} ${m.turn}`).sort()).toEqual(['email 1', 'email 2', 'sms 1', 'sms 2']);
      expect(told[0].text).toMatch(/^It is near Ojota, Lagos, about 5 km from you now, expected between .+ and .+\.$/);
      expect(out.at(-1)!.body).toContain('/t/');
      expect(String(fetch.mock.calls[0][0])).toContain('reverseGeocode/6.47,3.39.json');

      const log = await updates.log(T, s.id, 'all');
      expect(log.regular).toEqual({ every: 5, on: true });
      expect(log.messages.filter((m: any) => m.moment === 'where_now')).toMatchObject([{ times: 2 }, { times: 2 }]); // the last of each way, not a long list

      const token = (await updates.link(user(), s.id, 'all')).url.split('/t/')[1];
      expect((await updates.page(token)).regular).toEqual({ every: 5, on: true });
      expect((await updates.regularByCustomer(token, false)).regular).toEqual({ every: 5, on: false });
      expect(await later5()).toBe(0);
      expect((await updates.regular(user(), s.id, true, 'all')).regular).toEqual({ every: 5, on: true });
      expect(await later5()).toBe(2);
      await expect(updates.regular({ ...user(), tenantId: OTHER }, s.id, true, 'all')).rejects.toMatchObject({ response: { code: 'SHIPMENT_NOT_FOUND' } });
      await repo(Shipment).update(s.id, { status: 'delivered', deliveredAt: new Date() });
      expect((await updates.page(token)).regular).toBeNull();
      await later5();
      expect(await later5()).toBe(0);
    });
  });

  it('keeps why a message failed, and a person can send again', async () => {
    refuse = 'No email service is connected.';
    const s = await trip();
    await arrives(s, 60);
    expect(await updates.tellAll()).toBe(0);
    expect((await updates.log(T, s.id, 'all')).messages).toMatchObject([{ status: 'failed', problem: refuse, sentBy: null }]);
    refuse = null;
    expect(await updates.sendNow(user(), s.id, 'all').catch((e) => e.getResponse())).toEqual({ sentTo: 'orders@mamangozi.example.com' });
  });

  it('tries again when the service is only away, once at a time, and never with old news', async () => {
    refuse = 'Too many requests';
    busy = true;
    const s = await trip();
    await arrives(s, 60);
    await updates.tellAll();
    await updates.tellAll(); // waiting for its second try, so not taken again
    expect((await messages(s)).map((m: any) => m.status)).toEqual(['sending']);
    expect(later).toHaveLength(1);
    await expect(updates.sendAgain(later[0])).rejects.toThrow('Too many requests');
    refuse = null;
    await updates.sendAgain(later[0]);
    await updates.sendAgain(later[0]);
    expect(out).toHaveLength(1);
    expect((await messages(s))[0]).toMatchObject({ status: 'sent', problem: null });

    refuse = 'Too many requests';
    const [old, cut] = [await trip(), await trip()];
    for (const x of [old, cut]) await arrives(x, 60);
    await updates.tellAll();
    refuse = null;
    await repo(Shipment).update(old.id, { status: 'cancelled' });
    const id = async (x: Shipment) => (await messages(x))[0].id;
    await updates.sendAgain(await id(old));
    await updates.sendAgain(await id(cut), true); // the server stopped in the middle: it may have gone
    expect(out).toHaveLength(1);
    expect((await messages(old))[0]).toMatchObject({ status: 'failed', problem: expect.stringContaining('old') });
    expect((await messages(cut))[0]).toMatchObject({ status: 'failed', problem: expect.stringContaining('may not have gone') });
  });

  it('shows the rider on the map only once it is their turn, and only when the business wants that', async () => {
    const first = await trip(), last = await trip();
    await repo(Shipment).update(last.id, { vehicleId: first.vehicleId });
    await arrives(first, 10);
    await arrives(last, 40);
    await repo(ShipmentArrival).update(last.id, { stopsBefore: 1 });
    const see = async (x: Shipment) => updates.page((await updates.link(user(), x.id, 'all')).url.split('/t/')[1]);
    expect(await see(first)).toMatchObject({ position: { latitude: 6.45 }, mapLater: false });
    // Where the rider is now says where the first customer lives: the last one gets the time and their number, no place and no road.
    const waits = await see(last);
    expect(waits).toMatchObject({ position: null, route: null, mapLater: true, arrival: { before: 1 } });
    expect(JSON.stringify(waits)).not.toContain('6.45');
    // No order known: not while there is something else on the trip.
    await repo(ShipmentArrival).delete(last.id);
    expect(await see(last)).toMatchObject({ position: null, mapLater: true });
    await repo(Shipment).update(first.id, { status: 'delivered', deliveredAt: new Date() });
    expect(await see(last)).toMatchObject({ position: { latitude: 6.45 }, mapLater: false });
    await arrives(last, 20);
    await settings({ riderOnMap: false });
    expect(await see(last)).toMatchObject({ position: null, route: null, mapLater: false, arrival: { before: 0 } });
  });

  it('a rider from outside: no time and no map before they say that this one is next', async () => {
    const s = await trip();
    await arrives(s, 30);
    await repo(Shipment).update(s.id, { driverId: null, truckDriver: 'Sani Umar', truckDriverPhone: '+2348031112222' });
    const see = async () => updates.page((await updates.link(user(), s.id, 'all')).url.split('/t/')[1]);
    expect(await see()).toMatchObject({ othersFirst: true, arrival: null, position: null, route: null, mapLater: true });
    await repo(Shipment).update(s.id, { goingThereAt: new Date() });
    expect(await see()).toMatchObject({ othersFirst: false, arrival: { sure: true }, position: { latitude: 6.45 }, mapLater: false });
    // Said before it left again: that was another trip.
    await repo(Shipment).update(s.id, { goingThereAt: new Date(Date.now() - 86_400_000 * 2) });
    expect(await see()).toMatchObject({ othersFirst: true, position: null });
  });

  it('shows the customer only what they need, and closes after the delivery', async () => {
    const s = await trip();
    await arrives(s, 30);
    const { url } = await updates.link(user(), s.id, 'all');
    expect((await updates.link(user(), s.id, 'all')).url).toBe(url);
    const token = url.split('/t/')[1];
    const page = await updates.page(token);
    expect(page).toMatchObject({ business: { name: 'Bello Riders' }, number: s.number, status: 'in_transit', carrier: { driver: 'Musa', vehicleType: 'motorbike' }, position: { latitude: 6.45, heading: 10 }, arrival: { traffic: true, before: 0, sure: true } });
    expect(JSON.stringify(page)).not.toMatch(/Bola|\+23480|tenantId/);
    await repo(Shipment).update(s.id, { status: 'delivered', deliveredAt: new Date() });
    expect(await updates.page(token)).toMatchObject({ status: 'delivered', position: null, carrier: null, arrival: null, route: null });
    await repo(Shipment).update(s.id, { deliveredAt: ago(60 * 49) });
    await expect(updates.page(token)).rejects.toMatchObject({ response: { code: 'TRACKING_CLOSED' } });
    await expect(updates.page('made-up')).rejects.toMatchObject({ response: { code: 'TRACKING_CLOSED' } });
  });

  it("another business and another branch can't use it", async () => {
    const s = await trip();
    await expect(updates.link({ ...user(), tenantId: OTHER }, s.id, 'all')).rejects.toMatchObject({ response: { code: 'SHIPMENT_NOT_FOUND' } });
    await expect(updates.log(T, s.id, [OTHER])).rejects.toMatchObject({ response: { code: 'SHIPMENT_NOT_FOUND' } });
  });

  it('gives a wider range for a guess than with traffic known', () => {
    const now = new Date('2026-12-24T13:00:00Z');
    const at = new Date('2026-12-24T14:00:00Z');
    expect(windowOf(at, 'traffic', now)).toEqual({ from: new Date('2026-12-24T13:50:00Z'), to: new Date('2026-12-24T14:10:00Z') });
    expect(windowOf(at, 'guess', now)).toEqual({ from: new Date('2026-12-24T13:40:00Z'), to: new Date('2026-12-24T14:20:00Z') });
  });

  it("shows the receiver's code to them alone, until it is delivered, and only when the business asks for it", async () => {
    const s = await trip(), t = (await updates.link(user() as any, s.id, 'all')).url.split('/').pop()!;
    const { code } = await updates.page(t);
    expect(code).toMatch(/^\d{4}$/);
    expect((await updates.page(t)).code).toBe(code);
    expect((await updates.pageForSender(s.id)).code).toBeNull();
    await settings({ deliveryCode: false });
    expect((await updates.page(t)).code).toBeNull();
    await settings({});
    await repo(Shipment).update(s.id, { status: 'delivered', deliveredAt: new Date() });
    expect((await updates.page(t)).code).toBeNull();
  });

  it('asks after a failed visit if the rider came; a no goes on the list for the office, once', async () => {
    const s = await trip(), t = (await updates.link(user() as any, s.id, 'all')).url.split('/').pop()!;
    await expect(updates.came(t, false)).rejects.toMatchObject({ response: { code: 'NOTHING_TO_ANSWER' } });
    await repo(Shipment).update(s.id, { status: 'delivery_failed' });
    expect((await updates.page(t)).visit).toBeNull();
    await repo(FailedVisit).save({ tenantId: T, shipmentId: s.id, reason: 'Nobody was there', byRider: true, metres: 2340 });
    expect((await updates.page(t)).visit).toMatchObject({ reason: 'Nobody was there', came: null });
    expect((await updates.came(t, false)).visit).toMatchObject({ came: false });
    await updates.came(t, true); // the first answer stands
    expect(await repo(FailedVisit).findOneBy({ shipmentId: s.id })).toMatchObject({ came: false });
    expect(await db.query(`SELECT kind, note FROM road_events WHERE shipment_id = $1`, [s.id])).toEqual([{ kind: 'never_came', note: expect.stringMatching(/^Musa said "Nobody was there" at \d\d:\d\d, 2\.3 km from the address\.$/) }]);
    await expect(updates.came('nobody', true)).rejects.toMatchObject({ response: { code: 'TRACKING_CLOSED' } });
  });

  describe('are you ready?', () => {
    const day = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date(Date.now() + n * 86_400_000));
    const before = (extra: object = {}) => trip({ status: 'assigned', dispatchedAt: null, expectedDeliveryTo: day(1), ...extra }, null);
    const open = () => db.query(`SELECT kind, note FROM road_events WHERE ended_at IS NULL AND kind = 'not_ready'`);
    const token = async (s: Shipment) => (await updates.link({ tenantId: T } as any, s.id, 'all')).url.split('/').pop()!;

    it('is asked the day before, by day, once, and not of somebody who answered', () => {
      const x: any = { status: 'assigned', dueBy: day(1), today: day(0), hour: 10, answer: null, dispatchedAt: null, arrivesAt: null, seenAt: null, lat: null, lng: null, regularOff: false, unsure: 0, before: 0, settings: {} };
      expect(dueNow(x, [])).toBe('ready');
      expect(dueNow({ ...x, hour: 22 }, [])).toBeNull();
      expect(dueNow({ ...x, answer: 'yes' }, [])).toBeNull();
      expect(dueNow({ ...x, dueBy: day(-1) }, [])).toBeNull();
      expect(dueNow(x, [{ moment: 'ready', at: new Date(), toldArrivesAt: null }])).toBeNull();
      expect(dueNow({ ...x, settings: { customerUpdatesWhen: ['on_the_way'] } }, [])).toBeNull();
    });

    it('goes out with the day in words, and the answer comes back on the page', async () => {
      const s = await before(), t = await token(s);
      await updates.sendNow({ tenantId: T, userId: BRANCH } as any, s.id, 'all');
      expect((await messages(s))[0].text).toMatch(/^We plan to bring it on \w+day \d+ \w+\. Will somebody be there/);
      expect((await updates.page(t)).ready).toMatchObject({ answer: null });
      await expect(updates.ready(t, { answer: 'another_day' })).rejects.toMatchObject({ response: { code: 'DAY_NEEDED' } });
      await expect(updates.ready(t, { answer: 'another_day', day: day(0) })).rejects.toMatchObject({ response: { code: 'DAY_NEEDED' } });
      await expect(updates.ready(t, { answer: 'wrong_address' })).rejects.toMatchObject({ response: { code: 'ADDRESS_NEEDED' } });
      expect((await updates.ready(t, { answer: 'another_day', day: day(3), note: 'We are at a wedding' })).ready).toMatchObject({ answer: 'another_day', day: day(3) });
      await updates.ready(t, { answer: 'wrong_address', note: '4 Allen Avenue' });
      expect(await open()).toEqual([{ kind: 'not_ready', note: 'They gave another address: "4 Allen Avenue"' }]);
      // They changed their mind.
      await updates.ready(t, { answer: 'yes' });
      expect(await open()).toEqual([]);
      await repo(Shipment).update(s.id, { status: 'dispatched', dispatchedAt: new Date() });
      expect((await updates.page(t)).ready).toMatchObject({ left: true });
      await repo(Shipment).update(s.id, { status: 'delivered', deliveredAt: new Date() });
      await expect(updates.ready(t, { answer: 'yes' })).rejects.toMatchObject({ response: { code: 'NOTHING_TO_ANSWER' } });
    });

    it('can say on the way who receives it instead, who to leave it with, or when they leave', async () => {
      const s = await trip(), t = await token(s), saved = () => repo(Shipment).findOneBy({ id: s.id });
      const time = (minutes: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit' }).format(new Date(Date.now() + minutes * 60_000));
      for (const [body, code] of [[{ answer: 'someone_else', person: 'Ada Obi' }, 'PERSON_NEEDED'], [{ answer: 'leave_with' }, 'PLACE_NEEDED'], [{ answer: 'before' }, 'TIME_NEEDED']] as const)
        await expect(updates.ready(t, body)).rejects.toMatchObject({ response: { code } });
      expect((await updates.ready(t, { answer: 'someone_else', person: 'Ada Obi', personPhone: '0803 555 1212' })).ready).toMatchObject({ answer: 'someone_else', person: 'Ada Obi' });
      expect(await saved()).toMatchObject({ customerPerson: 'Ada Obi', customerPersonPhone: '0803 555 1212' });
      expect(await open()).toEqual([]);
      if (time(0) > '00:10' && time(5) > time(0)) {
        await updates.ready(t, { answer: 'before', time: time(5) });
        expect(await saved()).toMatchObject({ customerPerson: null, customerPersonPhone: null, customerBefore: expect.any(Date) });
        expect((await open())[0].note).toMatch(/^They leave at \d+:\d\d [ap]m\.$/);
        await expect(updates.ready(t, { answer: 'before', time: time(-5) })).rejects.toMatchObject({ response: { code: 'TIME_PASSED' } });
      }
      await updates.ready(t, { answer: 'leave_with', note: 'The gate man' });
      expect([await open(), (await saved()).customerBefore, (await saved()).customerNote]).toEqual([[], null, 'The gate man']);
    });

    it('a shared page shows where it is, never the code, and takes no answer', async () => {
      const s = await trip(), mine = await token(s);
      const { url } = await updates.shareLink(s.id, T), t = url.split('/').pop()!;
      expect((await updates.shareLink(s.id, T)).url).toBe(url);
      expect(t).not.toBe(mine);
      expect((await updates.page(mine)).code).toMatch(/^\d{4}$/);
      expect(await updates.page(t)).toMatchObject({ number: s.number, code: null, ready: null, regular: null, visit: null });
      await expect(updates.ready(t, { answer: 'yes' })).rejects.toMatchObject({ response: { code: 'NOTHING_TO_ANSWER' } });
      await expect(updates.regularByCustomer(t, false)).rejects.toMatchObject({ response: { code: 'NOTHING_TO_ANSWER' } });
      expect((await repo(TrackingLink).findOneBy({ shipmentId: s.id })).regularOff).toBe(false);
    });
  });
});
