/**
 * Proof of delivery tests against a real Postgres database (separate atlas_test_pod database,
 * emptied on every run; see common/testing/test-db.ts). Your `atlas` database is never touched.
 * Shipments, orders and stock are the real services; drivers and vehicles are small stand-ins.
 */
import { TRIP_ENTITIES } from '../trips/trip.entity';
import { Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { Batch, MovementType, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { StockQueriesService } from '../inventory/stock-queries.service';
import { StockService } from '../inventory/stock.service';
import { Location, LocationStatus } from '../locations/entities/location.entity';
import { Order, OrderLine, OrderStatusHistory } from '../orders/order.entity';
import { OrdersService } from '../orders/orders.service';
import { AddressType, Partner, PartnerAddress } from '../partners/entities/partner.entity';
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { DEFAULT_OPERATIONAL_SETTINGS, OperationalSettings } from '../settings/entities/organisation-settings.entity';
import { SettingsService } from '../settings/settings.service';
import { ROAD_ENTITIES } from '../road/road.entity';
import { RoadService } from '../road/road.service';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { Transfer, TransferLine } from '../transfers/transfer.entity';
import { TransfersService } from '../transfers/transfers.service';
import { ChainService } from '../custody/chain.service';
import { ChainLink } from '../custody/handover.entity';
import { ShipmentArrival, VehiclePosition, VehicleTrail } from '../tracking/position.entity';
import { TrackingService } from '../tracking/tracking.service';
import { Consent, CONSENT_ENTITIES } from '../consent/consent.entity';
import { CustodyRecord, DeliveryLink, LinkRole } from './pod.entity';
import { PodService } from './pod.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const ada = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@chifoods.com' };
const LAG = '00000000-0000-4000-8000-0000000000b1';
const SIGNATURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function expectError(p: Promise<unknown>, code: string, message?: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code, ...(message && { message }) });
}

/** Prices aren't fixed here; protection.db.spec.ts tests that. */
const noDiscounts = { priced: async () => undefined, stops: async () => false, ask: async () => undefined } as any;

describe('Proof of delivery (real database)', () => {
  let db: DataSource, stock: StockService, orders: OrdersService, shipments: ShipmentsService, pod: PodService;
  let rice: Product, lagos: Location, customer: Partner;
  let ops: OperationalSettings = { ...DEFAULT_OPERATIONAL_SETTINGS };
  let lastCode = '';

  beforeAll(async () => {
    db = await openTestDb('atlas_test_pod', [...TRIP_ENTITIES, ...ROAD_ENTITIES, 
      ...CONSENT_ENTITIES, ...ROAD_ENTITIES, VehiclePosition, VehicleTrail, ShipmentArrival, DeliveryLink, CustodyRecord, ChainLink, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason, Order, OrderLine, OrderStatusHistory, Transfer, TransferLine,
      Partner, PartnerAddress, Batch, StockMovement, StockBalance, Product, ProductCategory, Unit, Location, TenantSequence,
    ]);
    await db.query('CREATE TABLE IF NOT EXISTS drivers (id uuid, tenant_id uuid, full_name text)');
    // The dev log line is how the code reaches the tests (no SMS yet).
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((msg: any) => {
      const m = /: (\d{6})$/.exec(String(msg));
      if (m) lastCode = m[1];
    });
    const audit = { record: jest.fn() } as unknown as AuditService;
    const products = {
      get: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      assertActiveProduct: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      findUnit: async (_t: string, code: string) => ({ code, allowsDecimals: false }),
    };
    const locations = {
      get: async (_t: string, id: string, scope: 'all' | string[] = 'all') => {
        const l = await db.getRepository(Location).findOneByOrFail({ id });
        if (scope !== 'all' && !scope.includes(l.branchId)) throw new NotFoundException({ code: 'LOCATION_NOT_FOUND' });
        return l;
      },
      assertActiveLocation: async (t: string, id: string, scope: 'all' | string[] = 'all') => locations.get(t, id, scope),
    };
    const settings = {
      getOperational: async () => ops,
      isModuleEnabled: async () => true,
      getOrganisation: async () => ({ country: 'NG', currency: 'NGN', tradingName: 'Chi Foods' }),
      normalisePhone: SettingsService.prototype.normalisePhone,
    };
    const crew = { assertAssignable: async () => undefined, get: async () => ({ fullName: 'Musa Bello', registrationNumber: 'LND-482-XA' }), markOnTrip: async () => undefined, markAvailable: async () => undefined };
    const sequences = new SequencesService(db);
    stock = new StockService(products as any, db.getRepository(Batch), audit);
    const queries = new StockQueriesService(db, db.getRepository(StockMovement), db.getRepository(Batch), locations as any, products as any);
    orders = new OrdersService(db, db.getRepository(Order), db.getRepository(OrderLine), db.getRepository(OrderStatusHistory), db.getRepository(PartnerAddress), stock, queries, { get: async (_t: string, id: string) => ({ id, name: 'Lagos', status: 'active' }) } as any, { assertActiveCustomer: async (_t: string, id: string) => db.getRepository(Partner).findOneByOrFail({ id }) } as any, products as any, locations as any, settings as any, sequences, audit, noDiscounts);
    const transfers = new TransfersService(db, db.getRepository(Transfer), db.getRepository(TransferLine), stock, queries, locations as any, products as any, sequences, audit);
    shipments = new ShipmentsService(db, db.getRepository(Shipment), db.getRepository(ShipmentLine), db.getRepository(ShipmentEvent), db.getRepository(ShipmentReason), orders, transfers, crew as any, crew as any, stock, locations as any, settings as any, sequences, audit, { tell: async () => undefined } as any);
    pod = new PodService(db, db.getRepository(DeliveryLink), db.getRepository(CustodyRecord), shipments, settings as any, { get: (k: string) => (k === 'NODE_ENV' ? 'test' : undefined) } as unknown as ConfigService, audit, { raiseShortage: jest.fn() } as any, new ChainService(db.getRepository(ChainLink)), { email: async () => ({ sent: false }), sms: async () => ({ sent: false }) } as any, new TrackingService(db), {} as any, { tell: async () => undefined } as any, new RoadService(db, settings as any, { tell: async () => undefined } as any, audit));

    rice = await db.getRepository(Product).save({ tenantId: T, sku: 'RICE-50', name: 'Rice 50kg', unitCode: 'BAG', isBatchTracked: false, hasExpiry: false });
    lagos = await db.getRepository(Location).save({ tenantId: T, branchId: LAG, code: 'LAG-WH1', name: 'Lagos Main Warehouse', type: 'warehouse' as any, status: LocationStatus.ACTIVE });
    customer = await db.getRepository(Partner).save({ tenantId: T, code: 'CUS-00001', name: 'Mama Ngozi Stores', type: 'business' as any, isCustomer: true, status: 'active' as any });
    await db.getRepository(PartnerAddress).save({ tenantId: T, partnerId: customer.id, type: AddressType.DELIVERY, line1: '12 Market Road', city: 'Ikeja', state: 'Lagos', country: 'NG', isDefault: true, contactName: 'Ngozi', contactPhone: '+2348031112222' });
    await db.transaction((m) => stock.apply(m, ada, [{ productId: rice.id, locationId: lagos.id, batchId: null, quantity: 500, type: MovementType.OPENING, sourceType: 'test', sourceId: ada.userId }]));
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await db?.destroy();
  });

  /** A dispatched shipment of `quantity` bags. */
  const dispatched = async (quantity: number) => {
    const o = await orders.create(ada, { branchId: LAG, customerPartnerId: customer.id, lines: [{ productId: rice.id, shipFromLocationId: lagos.id, quantity, unitPrice: 45000 }] });
    await orders.confirm(ada, o.id);
    const s = await shipments.create(ada, { orderId: o.id });
    await shipments.assign(ada, s.id, { provision: 'internal' as any, driverId: randomUUID(), vehicleId: randomUUID() }); // a free crew each time
    await shipments.dispatch(ada, s.id, undefined);
    return { order: o, shipment: await shipments.get(T, s.id) };
  };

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
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, proofMethod: 'code' };
    const { order, shipment } = await dispatched(10);
    const link = await pod.issueLink(ada, shipment.id, LinkRole.RECEIVER);
    await expectError(pod.receive(link.token, {}), 'CODE_REQUIRED');
    expect(await pod.sendCode(link.token)).toMatchObject({ sent: false, to: '+234****222' });
    const wrong = lastCode === '000000' ? '111111' : '000000';
    await expectError(pod.receive(link.token, { code: wrong }), 'CODE_INVALID', 'That code is wrong. 4 tries left.');
    for (let i = 0; i < 3; i++) await pod.receive(link.token, { code: wrong }).catch(() => null);
    await expectError(pod.receive(link.token, { code: wrong }), 'CODE_ATTEMPTS_EXCEEDED');
    await expectError(pod.receive(link.token, { code: lastCode }), 'CODE_ATTEMPTS_EXCEEDED'); // locked even with the right code
    expect((await shipments.get(T, shipment.id)).status).toBe('dispatched');

    await pod.sendCode(link.token); // a new code resets the tries
    expect(await pod.receive(link.token, { code: lastCode })).toMatchObject({ delivered: true, proof: 'code' });
    expect((await shipments.get(T, shipment.id)).status).toBe('delivered');
    expect((await orders.get(T, order.id)).status).toBe('fulfilled');
    await expectError(pod.open(link.token), 'LINK_INVALID'); // used up
  });

  it('signature proof needs a name and signature', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, proofMethod: 'signature' };
    const { shipment } = await dispatched(3);
    const link = await pod.issueLink(ada, shipment.id, LinkRole.RECEIVER);
    await expectError(pod.receive(link.token, { receiverName: 'Ngozi' }), 'SIGNATURE_REQUIRED');
    expect(await pod.receive(link.token, { receiverName: 'Ngozi Okafor', signature: SIGNATURE })).toMatchObject({ delivered: true, proof: 'signature' });
    const proof = await pod.proof(T, shipment.id);
    expect(proof.custody[0]).toMatchObject({ kind: 'delivered', receiverName: 'Ngozi Okafor', proofMethod: 'signature', signature: SIGNATURE });
  });

  it('staff are blocked without proof when required; allowed when the setting is off', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, proofOfDeliveryRequired: true };
    const { shipment } = await dispatched(1);
    await expectError(shipments.deliver(ada, shipment.id, {}), 'PROOF_REQUIRED');
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, proofOfDeliveryRequired: false };
    expect((await shipments.deliver(ada, shipment.id, {})).status).toBe('delivered');
    // and a link needs no code then
    const next = await dispatched(1);
    const link = await pod.issueLink(ada, next.shipment.id, LinkRole.RECEIVER);
    expect(await pod.receive(link.token, {})).toMatchObject({ delivered: true, proof: 'none' });
  });

  it('a shortage needs a reason and shows the difference; more than loaded is refused', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, proofOfDeliveryRequired: false };
    const { order, shipment } = await dispatched(20);
    const line = shipment.lines[0];
    const link = await pod.issueLink(ada, shipment.id, LinkRole.RECEIVER);
    await expectError(pod.receive(link.token, { lines: [{ lineId: line.id, quantity: 21 }] }), 'RECEIVED_EXCEEDS_LOADED');
    await expectError(pod.receive(link.token, { lines: [{ lineId: line.id, quantity: 18 }] }), 'SHORTAGE_REASON_REQUIRED', 'Line 1: 18 received of 20 loaded. Give a reason.');
    expect(await pod.receive(link.token, { lines: [{ lineId: line.id, quantity: 18, reason: '2 bags torn' }] })).toMatchObject({ shortages: 1 });
    const proof = await pod.proof(T, shipment.id);
    expect(proof.hasShortage).toBe(true);
    expect(proof.lines[0]).toMatchObject({ loaded: 20, received: 18, difference: -2 });
    expect((await orders.get(T, order.id)).status).toBe('partially_fulfilled');
  });

  it('driver confirms loading; custody records never change and a correction adds a linked one', async () => {
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, proofOfDeliveryRequired: false };
    const { shipment } = await dispatched(4);
    const driverLink = await pod.issueLink(ada, shipment.id, LinkRole.DRIVER);
    const receiverLink = await pod.issueLink(ada, shipment.id, LinkRole.RECEIVER);
    await expectError(pod.confirmLoading(receiverLink.token, {}), 'DRIVER_LINK_ONLY');
    await pod.confirmLoading(driverLink.token, { latitude: 6.4541, longitude: 3.3947 });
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
    ops = { ...DEFAULT_OPERATIONAL_SETTINGS, proofOfDeliveryRequired: false };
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
    expect(await db.getRepository(Consent).findBy({ linkId: driver.linkId })).toEqual([expect.objectContaining({ tenantId: T, kind: 'location', version: 0, userId: null })]);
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
