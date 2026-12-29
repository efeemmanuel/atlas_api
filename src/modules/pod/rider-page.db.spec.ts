/** A rider's own page, and answers a phone kept while there was no network, against a real Postgres database (atlas_test_rider_page). */
import { NotFoundException } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { KnownPlace } from '../shipments/known-place.entity';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { TenantSequence } from '../../common/sequences/sequence.entity';
import { SequencesService } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { RIDER_PAY_ENTITIES } from '../rider-pay/rider-pay.entity';
import { Branch } from '../branches/entities/branch.entity';
import { Partner } from '../partners/entities/partner.entity';
import { DEFAULT_OPERATIONAL_SETTINGS, OperationalSettings } from '../settings/entities/organisation-settings.entity';
import { SettingsService } from '../settings/settings.service';
import { ROAD_ENTITIES } from '../road/road.entity';
import { RoadService } from '../road/road.service';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason, FailedVisit } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { ChainService } from '../custody/chain.service';
import { ChainLink } from '../custody/chain.entity';
import { ShipmentArrival, VehiclePosition, VehicleTrail } from '../tracking/position.entity';
import { TrackingService } from '../tracking/tracking.service';
import { Consent, CONSENT_ENTITIES } from '../consent/consent.entity';
import { CustodyRecord, DeliveryLink, LinkRole } from './pod.entity';
import { CashCollection } from '../cash/cash.entity';
import { Tenant } from '../auth/entities/tenant.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { Route } from '../routes/route.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { RiderPage } from './pod.entity';
import { PodService } from './pod.service';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { User } from '../auth/entities/user.entity';
import { PHONE_HEADER, RiderPhoneGuard } from './rider-phone.guard';
import { RiderPageService } from './rider-page.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const ada = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@horizondispatch.com' };
const LAG = '00000000-0000-4000-8000-0000000000b1';
const PHOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

async function expectError(p: Promise<unknown>, code: string, message?: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code, ...(message && { message }) });
}

describe("A rider's page, and a phone without network (real database)", () => {
  let db: DataSource, T: string, shipments: ShipmentsService, pod: PodService, pages: RiderPageService, musa: Driver, sani: Driver, plate: string;
  const ops: OperationalSettings = { ...DEFAULT_OPERATIONAL_SETTINGS, tellReceivers: true };
  const later: any[] = [], tell = jest.fn(), PHONE = 'm'.repeat(32), HERS = 'h'.repeat(32);
  let code = '';
  const user = () => ({ ...ada, tenantId: T });

  beforeAll(async () => {
    db = await openTestDb('atlas_test_rider_page', [User, Role, RoleAssignment, KnownPlace, ...RIDER_PAY_ENTITIES, ...CONSENT_ENTITIES, ...ROAD_ENTITIES, VehiclePosition, VehicleTrail, ShipmentArrival, DeliveryLink, RiderPage, CustodyRecord, ChainLink, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason, FailedVisit, Branch, Partner, TenantSequence, CashCollection, Tenant, Driver, Route, OrganisationSettings]);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((msg: any) => void (code = /: (\d{4})$/.exec(String(msg))?.[1] ?? code));
    T = (await db.getRepository(Tenant).save({ name: 'Horizon Dispatch', slug: 'horizon', countryCode: 'NG', country: 'NG' } as any)).id;
    await db.getRepository(OrganisationSettings).save({ tenantId: T, tradingName: 'Horizon Dispatch', country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', language: 'en', settings: {} } as any);
    const rider = (name: string, n: number) => db.getRepository(Driver).save({ tenantId: T, branchId: LAG, code: `DRV-${n}`, fullName: name, phone: `+234803000000${n}`, licenceNumber: `A${n}`, licenceExpiresAt: '2030-01-01' });
    [musa, sani] = [await rider('Musa Bello', 1), await rider('Sani Musa', 2)];
    plate = randomUUID();
    const audit = { record: jest.fn() } as unknown as AuditService, config = { get: () => undefined } as unknown as ConfigService;
    const settings = { assertFields: async () => {}, getOperational: async () => ops, getOrganisation: async () => ({ country: 'NG', currency: 'NGN', tradingName: 'Horizon Dispatch' }), normalisePhone: SettingsService.prototype.normalisePhone };
    const crew = { assertAssignable: async () => undefined, get: async () => ({ fullName: 'Musa Bello', registrationNumber: 'LND-482-XA' }), markOnTrip: async () => undefined, markAvailable: async () => undefined };
    const none = { tell: async () => undefined } as any;
    shipments = new ShipmentsService(db, db.getRepository(Shipment), db.getRepository(ShipmentLine), db.getRepository(ShipmentEvent), db.getRepository(ShipmentReason), crew as any, crew as any, settings as any, new SequencesService(db), audit, none);
    pod = new PodService(db, db.getRepository(DeliveryLink), db.getRepository(CustodyRecord), shipments, settings as any, config, audit, { raiseShortage: jest.fn() } as any, new ChainService(db.getRepository(ChainLink)), { sms: async () => ({ sent: false }) } as any, new TrackingService(db), none, new RoadService(db, none, audit), { add: async (...a: any[]) => void later.push(a) } as any);
    pages = new RiderPageService(db, pod, config, audit, { tell } as any);
    await db.getRepository(Branch).save({ id: LAG, tenantId: T, code: 'LAG', name: 'Lagos', status: 'active' } as any);
    await db.getRepository(Partner).save({ id: LAG, tenantId: T, code: 'CUS-1', name: 'Ngozi Shoes' } as any);
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await db?.destroy();
  });

  const give = async (driver: Driver, go = true, extra: object = {}) => {
    const s = await shipments.createDirect(user(), { branchId: LAG, customerId: LAG, receiverName: 'Tunde Cole', receiverPhone: '0803 111 2222', address: { line1: '12 Market Road', city: 'Ikeja' }, items: [{ description: 'Shoes', quantity: 2 }], driverId: driver.id, vehicleId: driver === musa ? plate : randomUUID(), ...extra } as any);
    return go ? shipments.dispatch(user(), s.id, undefined) : s;
  };
  /** Their page's key, opened on their own phone. */
  const tokenOf = async (d: Driver) => {
    const token = (await pages.link(user(), d.id, 'all')).url.split('/r/')[1];
    await pages.phone(token, PHONE, 'Chrome on Android');
    return token;
  };
  const open = async (token: string, phone = PHONE) => {
    const x = await pages.page(token, phone);
    if (x.phone !== null) throw new Error(`not their phone: ${x.phone}`);
    return x;
  };

  it('shows what this rider carries and nobody else, under one address, and any delivery on it can be opened', async () => {
    const a = await give(musa), b = await give(musa, false), c = await give(sani);
    const token = await tokenOf(musa), page = await open(token);
    expect(await tokenOf(musa)).toBe(token);
    expect(page).toMatchObject({ rider: 'Musa', business: 'Horizon Dispatch', holds: 0, done: [] });
    expect(page.deliveries.map((d) => d.shipment.number).sort()).toEqual([a.number, b.number].sort());
    expect(page.deliveries[0].shipment.receiverPhone).toBe('+2348031112222');
    await expectError(pod.open(`${token}.${c.id}`), 'LINK_INVALID');
    await expectError(pod.open(`${token}.${randomUUID()}`), 'LINK_INVALID');
    await expectError(pod.open(`${token}.x' OR true --`), 'LINK_INVALID');
    await expectError(pages.page('nobody'), 'LINK_INVALID');
    // The office sends this same address, whichever delivery it starts from.
    expect((await pod.issueLink(user(), a.id, LinkRole.DRIVER)).url).toBe(`http://localhost:3001/r/${token}`);
  });

  it('a delivery that ends while the page is being made is left out, and the others still show', async () => {
    await give(musa);
    const token = await tokenOf(musa), before = (await open(token)).deliveries;
    expect(before.length).toBeGreaterThan(1);
    jest.spyOn(pod, 'open').mockRejectedValueOnce(new NotFoundException({ code: 'LINK_INVALID' }));
    expect((await open(token)).deliveries.map((d) => d.key)).toEqual(before.slice(1).map((d) => d.key));
  });

  it('given to somebody else, a delivery leaves the page and can no longer be opened from it', async () => {
    const s = await give(musa), token = await tokenOf(musa);
    await pod.open(`${token}.${s.id}`);
    await db.getRepository(Shipment).update(s.id, { driverId: sani.id, vehicleId: randomUUID() });
    await expectError(pod.open(`${token}.${s.id}`), 'LINK_INVALID');
    expect((await open(token)).deliveries.map((d) => d.shipment.number)).not.toContain(s.number);
  });

  it('opens on one phone; another one asks, and the office lets it in', async () => {
    const token = (await pages.renew(user(), musa.id, 'all')).url.split('/r/')[1], s = await give(musa), key = `${token}.${s.id}`;
    const guard = new RiderPhoneGuard(db), may = (t: string, phone?: string) => guard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ params: { token: t }, headers: { [PHONE_HEADER]: phone } }) }) } as any);
    // Opening it alone claims nothing: WhatsApp looks at a link too.
    expect(await pages.page(token)).toMatchObject({ rider: 'Musa', phone: 'first' });
    expect(await pages.page(token, PHONE)).toMatchObject({ phone: 'first' });
    await expectError(may(key, PHONE), 'PHONE_FIRST');
    // Two at the same moment: one is first, the other asks.
    const both = await Promise.all([pages.phone(token, PHONE, 'Chrome on Android'), pages.phone(token, HERS, 'Safari on iPhone')]);
    expect(both.map((x) => x.in).sort()).toEqual([false, true]);
    const [mine, other] = both[0].in ? [PHONE, HERS] : [HERS, PHONE];
    expect(await may(key, mine)).toBe(true);
    for (const phone of [other, undefined, '', 'x'.repeat(32)]) await expectError(may(key, phone), 'OTHER_PHONE');
    await expectError(may(token, other), 'OTHER_PHONE');
    const seen = await pages.page(token, other);
    expect(seen).toMatchObject({ phone: 'asked' });
    expect(JSON.stringify(seen)).not.toMatch(/Tunde|Market Road|holds|deliveries/);
    expect(await pages.page(token, 'x'.repeat(32))).toMatchObject({ phone: 'other' });
    // Asking again and again tells the office once.
    await pages.phone(token, other);
    expect(tell).toHaveBeenCalledTimes(1);
    const { ask } = await pages.phones(user(), musa.id, 'all');
    await expectError(pages.decide(user(), musa.id, 'a'.repeat(16), true, 'all'), 'ASK_GONE');
    await expectError(pages.decide({ ...user(), tenantId: randomUUID() }, musa.id, ask!.id, true, 'all'), 'DRIVER_NOT_FOUND');
    await expectError(pages.decide(user(), musa.id, ask!.id, true, [randomUUID()]), 'DRIVER_NOT_FOUND');
    expect(await pages.decide(user(), musa.id, ask!.id, true, 'all')).toMatchObject({ phone: { name: expect.any(String) }, ask: null });
    expect(await may(key, other)).toBe(true);
    await expectError(may(key, mine), 'OTHER_PHONE');
    // A no leaves everything as it was.
    await pages.phone(token, mine);
    await pages.decide(user(), musa.id, (await pages.phones(user(), musa.id, 'all')).ask!.id, false, 'all');
    await expectError(may(key, mine), 'OTHER_PHONE');
    // A new address forgets the phone; links that are not a rider's page pass.
    const fresh = (await pages.renew(user(), musa.id, 'all')).url.split('/r/')[1];
    expect(await pages.page(fresh, other)).toMatchObject({ phone: 'first' });
    await expectError(pages.page(token, other), 'LINK_INVALID');
    expect(await may('d'.repeat(43))).toBe(true);
  });

  it('the database holds no key anybody could open a page with, and a changed INTEGRATIONS_KEY only means a new address', async () => {
    const token = await tokenOf(musa), before = process.env.INTEGRATIONS_KEY;
    expect(JSON.stringify(await db.query('SELECT * FROM rider_pages'))).not.toContain(token);
    try {
      process.env.INTEGRATIONS_KEY = 'another-key';
      expect((await pages.page(token, PHONE)).phone).toBeNull(); // what is out goes on working
      const next = (await pages.link(user(), musa.id, 'all')).url.split('/r/')[1];
      expect(next).toMatch(/^[\w-]{32}$/);
      expect(next).not.toBe(token);
    } finally {
      if (before === undefined) delete process.env.INTEGRATIONS_KEY; else process.env.INTEGRATIONS_KEY = before;
    }
  });

  it('one yes and one position count for everything on the road', async () => {
    const token = await tokenOf(musa), at = { latitude: 6.5, longitude: 3.35 };
    await expectError(pages.position(token, at), 'CONSENT_NEEDED');
    const { consent } = await open(token);
    await pages.agree(token, consent!.version);
    expect((await open(token)).consent).toBeNull();
    await pages.position(token, at);
    const road = await db.getRepository(Shipment).countBy({ tenantId: T, driverId: musa.id, status: 'dispatched' as any });
    expect(road).toBeGreaterThan(0);
    expect(await db.getRepository(VehiclePosition).count()).toBe(road);
  });

  it('an answer that is sent twice counts once, and one that comes later keeps the time it happened', async () => {
    const s = await give(musa, true, { collectGoods: 20000 }), key = `${await tokenOf(musa)}.${s.id}`;
    await db.getRepository(Shipment).update(s.id, { dispatchedAt: new Date(Date.now() - 5 * 3600_000) });
    await pod.sendCode(key);
    const ref = randomUUID(), sent = { ref, ago: 7200, code, paid: { amount: 20000, method: 'cash' as const } };
    const [one, two] = await Promise.all([pod.receive(key, sent), pod.receive(key, sent)]);
    expect(one).toEqual(two);
    expect(await db.query(`SELECT count(*)::int AS open FROM delivery_links WHERE shipment_id = $1 AND used_at IS NULL`, [s.id])).toEqual([{ open: 0 }]);
    expect(await pod.receive(key, sent)).toEqual({ delivered: true, number: s.number, proof: 'code', shortages: 0 });
    expect(await db.getRepository(CashCollection).countBy({ shipmentId: s.id })).toBe(1);
    const now = await shipments.get(T, s.id);
    expect(Math.round((Date.now() - now.deliveredAt!.getTime()) / 60_000)).toBe(120);
    const [e] = await db.query(`SELECT occurred_at AS at FROM shipment_events WHERE shipment_id = $1 AND to_status = 'delivered'`, [s.id]);
    expect(e.at).toEqual(now.deliveredAt);
    const dayOf = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(d);
    const today = dayOf(now.deliveredAt!) === dayOf(new Date()); // just after midnight, two hours ago was yesterday
    expect((await open(await tokenOf(musa)))).toMatchObject({ holds: 20000, done: today ? [{ number: s.number }] : [] });
    await expectError(pod.receive(key, { ...sent, ref: randomUUID() }), 'LINK_INVALID');
  });

  it('never before the goods left, whatever the phone says', async () => {
    const s = await give(musa), key = `${await tokenOf(musa)}.${s.id}`;
    await pod.sendCode(key);
    await pod.receive(key, { ref: randomUUID(), ago: 600_000, code });
    const now = await shipments.get(T, s.id);
    expect(now.deliveredAt).toEqual(now.dispatchedAt);
  });

  it('a wrong code typed without network: with a photo it is delivered, marked and told; without one it is refused', async () => {
    const s = await give(musa), key = `${await tokenOf(musa)}.${s.id}`;
    await pod.sendCode(key);
    const wrong = code === '0000' ? '1111' : '0000';
    await expectError(pod.receive(key, { ref: randomUUID(), ago: 60, code: wrong }), 'CODE_INVALID');
    await expectError(pod.receive(key, { ref: randomUUID(), code: wrong, photo: PHOTO }), 'CODE_INVALID'); // with network it is simply wrong
    later.length = 0;
    expect(await pod.receive(key, { ref: randomUUID(), ago: 60, code: wrong, photo: PHOTO })).toMatchObject({ delivered: true, proof: 'wrong_code' });
    expect(later).toEqual([['pod.no_code', { tenantId: T, shipmentId: s.id, by: null, reason: 'the code was typed without network and is wrong' }, { tenantId: T }]]);
  });

  it("couldn't deliver, sent twice, is one visit, at the time it was", async () => {
    const s = await give(musa), key = `${await tokenOf(musa)}.${s.id}`;
    await db.getRepository(Shipment).update(s.id, { dispatchedAt: new Date(Date.now() - 5 * 3600_000) });
    const { failures } = await pod.open(key), sent = { ref: randomUUID(), ago: 3600, photo: PHOTO, reasonId: failures[0].id };
    await pod.failed(key, sent);
    expect(await pod.failed(key, sent)).toEqual({ failed: true, number: s.number });
    const { visits } = await pod.proof(T, s.id);
    expect(visits).toHaveLength(1);
    expect(Math.round((Date.now() - visits[0].at.getTime()) / 60_000)).toBe(60);
  });

  it('after too many wrong codes neither the page sent again nor a new address gives new tries; a new address ends the old one', async () => {
    const s = await give(musa), token = await tokenOf(musa), key = `${token}.${s.id}`;
    await pod.sendCode(key);
    const wrong = code === '0000' ? '1111' : '0000';
    for (let i = 0; i < 5; i++) await pod.receive(key, { code: wrong }).catch(() => null);
    await pages.page(token); // looking again gives no new tries
    await expectError(pod.receive(key, { code }), 'CODE_ATTEMPTS_EXCEEDED');
    await pod.issueLink(user(), s.id, LinkRole.DRIVER);
    const { url } = await pages.renew(user(), musa.id, 'all');
    await expectError(pod.receive(key, { code }), 'LINK_INVALID');
    await expectError(pages.page(token), 'LINK_INVALID');
    const again = `${url.split('/r/')[1]}.${s.id}`;
    await expectError(pod.receive(again, { code }), 'CODE_ATTEMPTS_EXCEEDED');
    expect(await pod.receive(again, { noCode: 'Too many wrong codes', photo: PHOTO, latitude: 6.6, longitude: 3.35 })).toMatchObject({ delivered: true, proof: 'photo' });
    await expectError(pages.link(user(), musa.id, []), 'DRIVER_NOT_FOUND');
  });
});
