/**
 * Proof of delivery tests against a real Postgres database (separate atlas_test_pod database,
 * emptied on every run; see common/testing/test-db.ts). Your `atlas` database is never touched.
 * Shipments are the real service; drivers and vehicles are small stand-ins.
 */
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
import { DEFAULT_OPERATIONAL_SETTINGS, OperationalSettings, OrganisationSettings } from '../settings/entities/organisation-settings.entity';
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
import { CustodyRecord, DeliveryLink, LinkRole, RiderPage } from './pod.entity';
import { PodService } from './pod.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const ada = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@horizondispatch.com' };
const LAG = '00000000-0000-4000-8000-0000000000b1';
const SIGNATURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function expectError(p: Promise<unknown>, code: string, message?: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code, ...(message && { message }) });
}

describe('Proof of delivery (real database)', () => {
  let db: DataSource, shipments: ShipmentsService, pod: PodService;
  let ops: OperationalSettings = { ...DEFAULT_OPERATIONAL_SETTINGS, tellReceivers: true };
  let lastCode = '';
  const later: any[] = [], sent: any[][] = [];
  const PHOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

  beforeAll(async () => {
    db = await openTestDb('atlas_test_pod', [KnownPlace, ...RIDER_PAY_ENTITIES, OrganisationSettings, ...CONSENT_ENTITIES, ...ROAD_ENTITIES, VehiclePosition, VehicleTrail, ShipmentArrival, DeliveryLink, RiderPage, CustodyRecord, ChainLink, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason, FailedVisit, Branch, Partner, TenantSequence,
    ]);
    await db.query('CREATE TABLE IF NOT EXISTS drivers (id uuid, tenant_id uuid, full_name text)');
    // The dev log line is how the code reaches the tests (no SMS yet).
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((msg: any) => {
      const m = /: (\d{4})$/.exec(String(msg));
      if (m) lastCode = m[1];
    });
    const audit = { record: jest.fn() } as unknown as AuditService;
    const settings = {
      assertFields: async () => {}, getOperational: async () => ops,
      getOrganisation: async () => ({ country: 'NG', currency: 'NGN', tradingName: 'Horizon Dispatch' }),
      normalisePhone: SettingsService.prototype.normalisePhone,
    };
    const crew = { assertAssignable: async () => undefined, get: async () => ({ fullName: 'Musa Bello', registrationNumber: 'LND-482-XA' }), markOnTrip: async () => undefined, markAvailable: async () => undefined };
    const sequences = new SequencesService(db);
    shipments = new ShipmentsService(db, db.getRepository(Shipment), db.getRepository(ShipmentLine), db.getRepository(ShipmentEvent), db.getRepository(ShipmentReason), crew as any, crew as any, settings as any, sequences, audit, { tell: async () => undefined } as any);
    pod = new PodService(db, db.getRepository(DeliveryLink), db.getRepository(CustodyRecord), shipments, settings as any, { get: (k: string) => (k === 'NODE_ENV' ? 'test' : undefined) } as unknown as ConfigService, audit, { raiseShortage: jest.fn() } as any, new ChainService(db.getRepository(ChainLink)), { email: async (...a: any[]) => (sent.push(a), { sent: false }), sms: async (...a: any[]) => (sent.push(a), { sent: false }) } as any, new TrackingService(db), { tell: async () => undefined } as any, new RoadService(db, { tell: async () => undefined } as any, audit), { add: async (...a: any[]) => void later.push(a) } as any);

    await db.getRepository(Branch).save({ id: LAG, tenantId: T, code: 'LAG', name: 'Lagos', status: 'active' } as any);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await db?.destroy();
  });

  /** A delivery of `quantity` bags, already on the road. */
  const dispatched = async (quantity: number) => {
    const s = await shipments.createDirect(ada, { branchId: LAG, receiverName: 'Ngozi', receiverPhone: '0803 111 2222', address: { line1: '12 Market Road', city: 'Ikeja' }, items: [{ description: 'Rice 50kg', quantity }], driverId: randomUUID(), vehicleId: randomUUID() }); // a free crew each time
    return { shipment: await shipments.dispatch(ada, s.id, undefined) };
  };

  it('a rider from outside says which one is next, one at a time; our own rider is never asked', async () => {
    const own = (await dispatched(1)).shipment, mine = await pod.issueLink(ada, own.id, LinkRole.DRIVER);
    expect((await pod.open(mine.token)).going).toBeNull();
    await expectError(pod.goingThere(mine.token, true), 'SHIPMENT_INVALID_STATUS');
    const outside = async () => {
      const { shipment } = await dispatched(1);
      await db.getRepository(Shipment).update(shipment.id, { driverId: null, vehicleId: null, truckDriver: 'Sani Umar', truckDriverPhone: '+2348031112222' } as any);
      return (await pod.issueLink(ada, shipment.id, LinkRole.DRIVER)).token;
    };
    const a = await outside(), b = await outside();
    const both = async () => [(await pod.open(a)).going, (await pod.open(b)).going];
    expect(await both()).toEqual([false, false]);
    await pod.goingThere(a, true);
    expect(await both()).toEqual([true, false]);
    await pod.goingThere(b, true);
    expect(await both()).toEqual([false, true]);
    await pod.goingThere(b, false);
    expect(await both()).toEqual([false, false]);
  });

  it('a link opens only its own shipment; a used or replaced link is refused', async () => {
    const a = await dispatched(5);
    const b = await dispatched(6);
    const linkA = await pod.issueLink(ada, a.shipment.id, LinkRole.RECEIVER);
    const linkB = await pod.issueLink(ada, b.shipment.id, LinkRole.RECEIVER);
    expect((await pod.open(linkA.token)).shipment.number).toBe(a.shipment.number);
    expect((await pod.open(linkB.token)).shipment.number).toBe(b.shipment.number);
    await expectError(pod.open('not-a-real-token'), 'LINK_INVALID');

    const newer = await pod.issueLink(ada, a.shipment.id, LinkRole.RECEIVER); // replaces linkA
    await expectError(pod.open(linkA.token), 'LINK_INVALID');
    expect((await pod.open(newer.token)).lines[0]).toMatchObject({ product: 'Rice 50kg', loaded: 5 });
  });

  it('an expired link is refused', async () => {
    const { shipment } = await dispatched(2);
    const link = await pod.issueLink(ada, shipment.id, LinkRole.RECEIVER);
    await db.getRepository(DeliveryLink).update({ id: link.linkId }, { expiresAt: new Date(Date.now() - 1000) });
    await expectError(pod.open(link.token), 'LINK_INVALID');
  });

  it('code proof: a wrong code is refused and counted; 5 wrong codes lock it; the right code delivers', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, tellReceivers: true };
    const { shipment } = await dispatched(10);
    const link = await pod.issueLink(ada, shipment.id, LinkRole.RECEIVER);
    await expectError(pod.receive(link.token, {}), 'CODE_REQUIRED');
    expect(await pod.sendCode(link.token)).toMatchObject({ sent: false, to: '+234****222' });
    const right = lastCode, wrong = right === '0000' ? '1111' : '0000';
    await expectError(pod.receive(link.token, { code: wrong }), 'CODE_INVALID', 'That code is wrong. 4 tries left.');
    for (let i = 0; i < 3; i++) await pod.receive(link.token, { code: wrong }).catch(() => null);
    await expectError(pod.receive(link.token, { code: wrong }), 'CODE_ATTEMPTS_EXCEEDED');
    await expectError(pod.receive(link.token, { code: lastCode }), 'CODE_ATTEMPTS_EXCEEDED'); // locked even with the right code
    expect((await shipments.get(T, shipment.id)).status).toBe('dispatched');

    expect((await pod.open(link.token)).codeLocked).toBe(true);
    const fresh = await pod.issueLink(ada, shipment.id, LinkRole.RECEIVER); // a new link gives no new tries: nobody can guess their way in
    await expectError(pod.sendCode(fresh.token), 'CODE_ATTEMPTS_EXCEEDED');
    await expectError(pod.receive(fresh.token, { code: right }), 'CODE_ATTEMPTS_EXCEEDED');
    // Only a photo with the place finishes it, and it is marked and told.
    await expectError(pod.receive(fresh.token, { noCode: 'Too many wrong codes', photo: PHOTO }), 'POSITION_REQUIRED');
    expect(await pod.receive(fresh.token, { noCode: 'Too many wrong codes', photo: PHOTO, latitude: 6.6, longitude: 3.35 })).toMatchObject({ delivered: true, proof: 'photo' });
    expect(later.splice(0).map((x) => x[0])).toEqual(['pod.code_locked', 'pod.no_code']);
    expect((await shipments.get(T, shipment.id)).status).toBe('delivered');
    await expectError(pod.open(fresh.token), 'LINK_INVALID'); // used up
  });

  it('wrong codes count for the delivery: over two links, and five at the same time', async () => {
    const a = (await dispatched(10)).shipment, first = await pod.issueLink(ada, a.id, LinkRole.RECEIVER);
    await pod.sendCode(first.token);
    const right = lastCode, wrong = right === '0000' ? '1111' : '0000';
    for (let i = 0; i < 3; i++) await pod.receive(first.token, { code: wrong }).catch(() => null);
    const second = await pod.issueLink(ada, a.id, LinkRole.RECEIVER);
    await expectError(pod.receive(second.token, { code: wrong }), 'CODE_INVALID', 'That code is wrong. 1 try left.');
    await expectError(pod.receive(second.token, { code: wrong }), 'CODE_ATTEMPTS_EXCEEDED');
    await expectError(pod.receive(second.token, { code: right }), 'CODE_ATTEMPTS_EXCEEDED');

    const b = (await dispatched(10)).shipment, link = await pod.issueLink(ada, b.id, LinkRole.RECEIVER);
    await pod.sendCode(link.token);
    const other = lastCode === '0000' ? '1111' : '0000';
    await Promise.all(Array.from({ length: 12 }, () => pod.receive(link.token, { code: other }).catch(() => null)));
    expect((await db.getRepository(DeliveryLink).findOneByOrFail({ id: link.linkId })).codeAttempts).toBe(5);
    expect(later.splice(0).map((x) => x[0])).toEqual(['pod.code_locked', 'pod.code_locked']);
  });

  it('sends the code again to the client, and gives receivers no link, while the business tells clients', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS };
    const { shipment } = await dispatched(1);
    await expectError(pod.issueLink(ada, shipment.id, LinkRole.RECEIVER), 'RECEIVERS_NOT_TOLD');
    const link = await pod.issueLink(ada, shipment.id, LinkRole.DRIVER);
    await expectError(pod.sendCode(link.token), 'NO_CLIENT');
    const ngozi = await db.getRepository(Partner).save({ tenantId: T, code: 'C-CODE', name: 'Ngozi Shoes', phone: '+2348031110000', email: 'ngozi@example.com' } as any);
    await db.getRepository(Shipment).update(shipment.id, { customerPartnerId: ngozi.id });
    sent.length = 0; lastCode = '';
    expect(await pod.sendCode(link.token)).toEqual({ sent: false, to: 'the client', who: 'client' });
    expect(sent.map((x) => x[1]).sort()).toEqual(['+2348031110000', 'ngozi@example.com']);
    expect(sent.find((x) => x[1] === '+2348031110000')![2]).toBe(`Code for ${shipment.number}: ${lastCode}, share it with your customer. The rider is there and needs it.`);
    expect(await pod.receive(link.token, { code: lastCode })).toMatchObject({ delivered: true, proof: 'code' });
  });

  it('never says the code on the link, and gives each delivery its own', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, tellReceivers: true };
    const codes = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const { shipment } = await dispatched(1);
      const link = await pod.issueLink(ada, shipment.id, LinkRole.DRIVER);
      await pod.sendCode(link.token);
      codes.add(lastCode);
      expect(JSON.stringify([await pod.open(link.token), await pod.proof(T, shipment.id), await shipments.get(T, shipment.id)])).not.toMatch(new RegExp(`"${lastCode}"`));
    }
    expect(codes.size).toBeGreaterThan(1);
  });

  it('no code: a photo and a reason instead, and the owners and the receiver hear it', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, tellReceivers: true };
    const { shipment } = await dispatched(1);
    const link = await pod.issueLink(ada, shipment.id, LinkRole.DRIVER);
    await expectError(pod.receive(link.token, { noCode: 'Their phone is off' }), 'PHOTO_REQUIRED');
    await expectError(pod.receive(link.token, { photo: PHOTO }), 'CODE_REQUIRED');
    later.length = 0;
    expect(await pod.receive(link.token, { noCode: 'Their phone is off', photo: PHOTO })).toMatchObject({ delivered: true, proof: 'photo' });
    expect(later).toEqual([['pod.no_code', { tenantId: T, shipmentId: shipment.id, by: null, reason: 'Their phone is off' }, { tenantId: T }]]);
    expect((await pod.proof(T, shipment.id)).custody[0]).toMatchObject({ proofMethod: 'photo', photo: PHOTO, note: 'No code: Their phone is off' });
    const flag = async (id: string) => (await db.query(`SELECT kind, note, latitude::float8 AS latitude, ended_at AS "endedAt" FROM road_events WHERE shipment_id = $1`, [id]))[0];
    expect(await flag(shipment.id)).toEqual({ kind: 'no_code', note: `${shipment.number}: Their phone is off. The phone didn't say where it was.`, latitude: null, endedAt: null });
    // Where the phone was a moment ago counts, when the rider shares it.
    const next = (await dispatched(1)).shipment;
    await db.getRepository(Shipment).update(next.id, { destinationAddress: { line1: '12 Market Road', latitude: 6.6, longitude: 3.35 } as any });
    await db.getRepository(VehiclePosition).save({ tenantId: T, shipmentId: next.id, vehicleId: null, latitude: 6.62, longitude: 3.35, accuracyM: 20, seenAt: new Date() } as any);
    await pod.receive((await pod.issueLink(ada, next.id, LinkRole.DRIVER)).token, { noCode: "They can't find it", photo: PHOTO });
    expect(await flag(next.id)).toMatchObject({ note: `${next.number}: They can't find it. The rider was 2.2 km from the address.`, latitude: 6.62 });
    expect((await pod.proof(T, next.id)).custody[0]).toMatchObject({ latitude: 6.62, longitude: 3.35 });
  });

  it('asks for a photo every time when the business wants one, but never of what waited on the phone', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, deliveryCode: false, photoAlways: true };
    const bring = async (body: object) => pod.receive((await pod.issueLink(ada, (await dispatched(1)).shipment.id, LinkRole.DRIVER)).token, body);
    await expectError(bring({}), 'PHOTO_REQUIRED');
    expect(await bring({ photo: PHOTO })).toMatchObject({ delivered: true });
    expect(await bring({ ref: randomUUID(), ago: 600 })).toMatchObject({ delivered: true });
  });

  it('remembers the place from the phone of the rider, not from the receiver\'s own phone', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, tellReceivers: true, proofOfDeliveryRequired: false, deliveryCode: false };
    const spot = { latitude: 6.51, longitude: 3.37 }, known = () => db.getRepository(KnownPlace).find({ where: { tenantId: T } });
    const bring = async (role: LinkRole, place: object, sharing = false) => {
      const { shipment } = await dispatched(1);
      await db.getRepository(Shipment).update(shipment.id, { destinationAddress: { line1: 'Opposite the yellow church', city: 'Yaba' } as any });
      if (sharing) await db.getRepository(VehiclePosition).save({ tenantId: T, shipmentId: shipment.id, vehicleId: null, ...spot, accuracyM: 20, seenAt: new Date() } as any);
      await pod.receive((await pod.issueLink(ada, shipment.id, role)).token, place);
    };
    await bring(LinkRole.RECEIVER, spot);
    await bring(LinkRole.DRIVER, {});
    expect(await known()).toEqual([]);
    await bring(LinkRole.DRIVER, spot);
    await bring(LinkRole.DRIVER, {}, true); // no place of its own, but the phone was sharing where it is
    expect(await known()).toMatchObject([{ line1: 'Opposite the yellow church', ...spot, times: 2, source: 'rider' }]);
  });

  it("couldn't deliver: the reason, how far the rider stood from the address, and a photo", async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, tellReceivers: true };
    const { shipment } = await dispatched(1);
    await db.getRepository(Shipment).update(shipment.id, { destinationAddress: { line1: '12 Market Road', city: 'Ikeja', latitude: 6.6, longitude: 3.35 } as any });
    const driver = await pod.issueLink(ada, shipment.id, LinkRole.DRIVER), receiver = await pod.issueLink(ada, shipment.id, LinkRole.RECEIVER);
    const { failures } = await pod.open(driver.token);
    expect(failures.map((r) => r.name)).toContain('Nobody was there');
    expect((await pod.open(receiver.token)).failures).toEqual([]);
    const reasonId = failures.find((r) => r.name === 'Nobody was there')!.id;
    await expectError(pod.failed(receiver.token, { reasonId }), 'DRIVER_LINK_ONLY');
    await expectError(pod.failed(driver.token, { reasonId: randomUUID() }), 'REASON_NOT_FOUND');
    await expectError(pod.failed(driver.token, { reasonId }), 'PHOTO_REQUIRED');
    expect(failures.filter((r) => r.photo).map((r) => r.name).sort()).toEqual(['Address not found', 'Nobody was there', 'Phone switched off']);
    for (const r of failures.filter((x) => x.photo)) await expectError(pod.failed(driver.token, { reasonId: r.id }), 'PHOTO_REQUIRED');
    await pod.failed(driver.token, { reasonId, note: 'Knocked twice', photo: PHOTO, latitude: 6.601, longitude: 3.35 });
    expect((await shipments.get(T, shipment.id)).status).toBe('delivery_failed');
    const { visits } = await pod.proof(T, shipment.id);
    expect(visits).toEqual([expect.objectContaining({ reason: 'Nobody was there', note: 'Knocked twice', byRider: true, metres: 111, photo: PHOTO, came: null })]);
    await expectError(pod.failed(driver.token, { reasonId, photo: PHOTO }), 'SHIPMENT_INVALID_STATUS');
  });

  it('signature proof needs a name and signature', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, tellReceivers: true, proofMethod: 'signature', proofOfDeliveryRequired: true, deliveryCode: false };
    const { shipment } = await dispatched(3);
    const link = await pod.issueLink(ada, shipment.id, LinkRole.RECEIVER);
    await expectError(pod.receive(link.token, { receiverName: 'Ngozi' }), 'SIGNATURE_REQUIRED');
    expect(await pod.receive(link.token, { receiverName: 'Ngozi Okafor', signature: SIGNATURE })).toMatchObject({ delivered: true, proof: 'signature' });
    const proof = await pod.proof(T, shipment.id);
    expect(proof.custody[0]).toMatchObject({ kind: 'delivered', receiverName: 'Ngozi Okafor', proofMethod: 'signature', signature: SIGNATURE });
  });

  it('staff are blocked without proof when required; allowed when the setting is off', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, tellReceivers: true, proofOfDeliveryRequired: true, deliveryCode: false };
    const { shipment } = await dispatched(1);
    await expectError(shipments.deliver(ada, shipment.id, {}), 'PROOF_REQUIRED');
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, tellReceivers: true, proofOfDeliveryRequired: false, deliveryCode: false };
    expect((await shipments.deliver(ada, shipment.id, {})).status).toBe('delivered');
    // and a link needs no code then
    const next = await dispatched(1);
    const link = await pod.issueLink(ada, next.shipment.id, LinkRole.RECEIVER);
    expect(await pod.receive(link.token, {})).toMatchObject({ delivered: true, proof: 'none' });
  });

  it('a shortage needs a reason and shows the difference; more than loaded is refused', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, tellReceivers: true, proofOfDeliveryRequired: false, deliveryCode: false };
    const { shipment } = await dispatched(20);
    const line = shipment.lines[0];
    const link = await pod.issueLink(ada, shipment.id, LinkRole.RECEIVER);
    await expectError(pod.receive(link.token, { lines: [{ lineId: line.id, quantity: 21 }] }), 'RECEIVED_EXCEEDS_LOADED');
    await expectError(pod.receive(link.token, { lines: [{ lineId: line.id, quantity: 18 }] }), 'SHORTAGE_REASON_REQUIRED', 'Line 1: 18 received of 20 loaded. Give a reason.');
    expect(await pod.receive(link.token, { lines: [{ lineId: line.id, quantity: 18, reason: '2 bags torn' }] })).toMatchObject({ shortages: 1 });
    const proof = await pod.proof(T, shipment.id);
    expect(proof.hasShortage).toBe(true);
    expect(proof.lines[0]).toMatchObject({ loaded: 20, received: 18, difference: -2 });
  });

  it('driver confirms loading; custody records never change and a correction adds a linked one', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, tellReceivers: true, proofOfDeliveryRequired: false, deliveryCode: false };
    const { shipment } = await dispatched(4);
    const driverLink = await pod.issueLink(ada, shipment.id, LinkRole.DRIVER);
    const receiverLink = await pod.issueLink(ada, shipment.id, LinkRole.RECEIVER);
    await expectError(pod.confirmLoading(receiverLink.token, {}), 'DRIVER_LINK_ONLY');
    expect((await pod.open(driverLink.token)).checked).toBe(false);
    await pod.confirmLoading(driverLink.token, { latitude: 6.4541, longitude: 3.3947 });
    expect((await pod.open(driverLink.token)).checked).toBe(true);
    // The same rider gets the same link again, so they still counted.
    expect((await pod.open((await pod.issueLink(ada, shipment.id, LinkRole.DRIVER)).token)).checked).toBe(true);
    const [loading] = (await pod.proof(T, shipment.id)).custody;
    expect(loading).toMatchObject({ kind: 'loading_confirmed', actorType: 'delivery_link', latitude: 6.4541 });
    expect(loading.lines[0].quantity).toBe(4);

    const fix = await pod.correct(ada, shipment.id, loading.id, { lines: [{ lineId: shipment.lines[0].id, quantity: 3 }], note: 'Recount at the gate: 3 bags' });
    const custody = (await pod.proof(T, shipment.id)).custody;
    expect(custody.map((c) => c.kind)).toEqual(['loading_confirmed', 'correction']);
    expect(custody[0].lines[0].quantity).toBe(4); // the original is unchanged
    expect(fix.correctsId).toBe(loading.id);
  });

  it("saves the driver's position on the road only, one row per shipment", async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, tellReceivers: true, proofOfDeliveryRequired: false, deliveryCode: false };
    const { shipment } = await dispatched(2);
    const driver = await pod.issueLink(ada, shipment.id, LinkRole.DRIVER);
    const receiver = await pod.issueLink(ada, shipment.id, LinkRole.RECEIVER);
    await expectError(pod.position(receiver.token, { latitude: 6.5, longitude: 3.4 }), 'DRIVER_LINK_ONLY');
    await expectError(pod.position('not-a-real-token', { latitude: 6.5, longitude: 3.4 }), 'LINK_INVALID');
    // Nothing is taken before the driver ticked the box, and each link asks for itself.
    expect((await pod.open(receiver.token)).consent).toBeNull();
    const { consent } = await pod.open(driver.token);
    expect(consent).toMatchObject({ kind: 'location', version: 0 });
    await expectError(pod.position(driver.token, { latitude: 6.5, longitude: 3.4 }), 'CONSENT_NEEDED');
    await expectError(pod.agree(receiver.token, 0), 'DRIVER_LINK_ONLY');
    await expectError(pod.agree(driver.token, 7), 'CONSENT_CHANGED');
    await pod.agree(driver.token, consent!.version);
    await pod.agree(driver.token, consent!.version);
    expect((await pod.open(driver.token)).consent).toBeNull();
    expect(await db.getRepository(Consent).findBy({ tenantId: T })).toEqual([expect.objectContaining({ tenantId: T, kind: 'location', version: 0, userId: null })]);
    await pod.position(driver.token, { latitude: 6.5, longitude: 3.4, accuracy: 11.6 });
    await pod.position(driver.token, { latitude: 6.6, longitude: 3.5 });
    const rows = await db.getRepository(VehiclePosition).findBy({ shipmentId: shipment.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tenantId: T, vehicleId: shipment.vehicleId, latitude: 6.6, longitude: 3.5, accuracyM: null });

    await shipments.deliver(ada, shipment.id, {});
    const link = await db.getRepository(DeliveryLink).findOneByOrFail({ id: driver.linkId });
    await expectError(pod.position(driver.token, { latitude: 6.7, longitude: 3.5 }), link.usedAt ? 'LINK_INVALID' : 'SHIPMENT_INVALID_STATUS');
  });
});
