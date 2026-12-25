/**
 * Shipment tests against a real Postgres database (separate atlas_test_shipments database,
 * emptied on every run; see common/testing/test-db.ts). Your `atlas` database is never touched.
 * Orders, transfers and stock are the real services; drivers and vehicles are small stand-ins.
 */
import { NotFoundException } from '@nestjs/common';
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
import { SettingsService } from '../settings/settings.service';
import { Transfer, TransferLine } from '../transfers/transfer.entity';
import { TransfersService } from '../transfers/transfers.service';
import { DeliveryLink } from '../pod/pod.entity';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason } from './shipment.entity';
import { ShipmentsService } from './shipments.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const ada = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@chifoods.com' };
const LAG = '00000000-0000-4000-8000-0000000000b1';
const ABJ = '00000000-0000-4000-8000-0000000000b2';
const MUSA = '00000000-0000-4000-8000-0000000000d1';
const EMEKA = '00000000-0000-4000-8000-0000000000d2';
const TRUCK = '00000000-0000-4000-8000-0000000000e1';
const VAN = '00000000-0000-4000-8000-0000000000e2';

async function expectError(p: Promise<unknown>, code: string, message?: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code, ...(message && { message }) });
}

/** Prices aren't fixed here; protection.db.spec.ts tests that. */
const noDiscounts = { priced: async () => undefined, stops: async () => false, ask: async () => undefined } as any;

describe('Shipments (real database)', () => {
  let db: DataSource, stock: StockService, orders: OrdersService, transfers: TransfersService, shipments: ShipmentsService;
  let indomie: Product, rice: Product, lagos: Location, abuja: Location, customer: Partner;
  let proofRequired = false, processes = true;
  const availability: Record<string, string> = { [MUSA]: 'available', [EMEKA]: 'available', [TRUCK]: 'available', [VAN]: 'available' };

  beforeAll(async () => {
    db = await openTestDb('atlas_test_shipments', [
      DeliveryLink, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason, Order, OrderLine, OrderStatusHistory, Transfer, TransferLine,
      Partner, PartnerAddress, Batch, StockMovement, StockBalance, Product, ProductCategory, Unit, Location, TenantSequence,
    ]);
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
    const branches = { get: async (_t: string, id: string) => ({ id, name: 'Lagos', status: 'active' }) };
    const partners = {
      get: async (_t: string, id: string) => db.getRepository(Partner).findOneByOrFail({ id }),
      assertActiveCustomer: async (_t: string, id: string) => db.getRepository(Partner).findOneByOrFail({ id }),
    };
    const settings = { getOperational: async () => ({ proofOfDeliveryRequired: proofRequired }), isModuleEnabled: async (_t: string, key: string) => key !== 'plans' || processes, getOrganisation: async () => ({ country: 'NG', currency: 'NGN' }), normalisePhone: SettingsService.prototype.normalisePhone };
    const crew = (names: Record<string, string>) => ({
      assertAssignable: async () => undefined,
      get: async (_t: string, id: string) => ({ fullName: names[id], registrationNumber: names[id] }),
      markOnTrip: async (_m: unknown, _t: string, id: string) => void (availability[id] = 'on_trip'),
      markAvailable: async (_m: unknown, _t: string, id: string) => void (availability[id] = 'available'),
    });
    const sequences = new SequencesService(db);
    stock = new StockService(products as any, db.getRepository(Batch), audit);
    const queries = new StockQueriesService(db, db.getRepository(StockMovement), db.getRepository(Batch), locations as any, products as any);
    orders = new OrdersService(db, db.getRepository(Order), db.getRepository(OrderLine), db.getRepository(OrderStatusHistory), db.getRepository(PartnerAddress), stock, queries, branches as any, partners as any, products as any, locations as any, settings as any, sequences, audit, noDiscounts);
    transfers = new TransfersService(db, db.getRepository(Transfer), db.getRepository(TransferLine), stock, queries, locations as any, products as any, sequences, audit);
    shipments = new ShipmentsService(
      db, db.getRepository(Shipment), db.getRepository(ShipmentLine), db.getRepository(ShipmentEvent), db.getRepository(ShipmentReason),
      orders, transfers, crew({ [MUSA]: 'Musa Bello', [EMEKA]: 'Emeka Obi' }) as any, crew({ [TRUCK]: 'LND-482-XA', [VAN]: 'KJA-110-BC' }) as any,
      stock, locations as any, settings as any, sequences, audit, { tell: async () => undefined } as any,
    );

    indomie = await db.getRepository(Product).save({ tenantId: T, sku: 'IND-40', name: 'Indomie 40x70g', unitCode: 'CTN', isBatchTracked: true, hasExpiry: true });
    rice = await db.getRepository(Product).save({ tenantId: T, sku: 'RICE-50', name: 'Rice 50kg', unitCode: 'BAG', isBatchTracked: false, hasExpiry: false });
    lagos = await db.getRepository(Location).save({ tenantId: T, branchId: LAG, code: 'LAG-WH1', name: 'Lagos Main Warehouse', type: 'warehouse' as any, status: LocationStatus.ACTIVE });
    abuja = await db.getRepository(Location).save({ tenantId: T, branchId: ABJ, code: 'ABJ-STORE', name: 'Abuja Store', type: 'store' as any, status: LocationStatus.ACTIVE });
    customer = await db.getRepository(Partner).save({ tenantId: T, code: 'CUS-00001', name: 'Mama Ngozi Stores', type: 'business' as any, isCustomer: true, status: 'active' as any });
    await db.getRepository(PartnerAddress).save({ tenantId: T, partnerId: customer.id, type: AddressType.DELIVERY, line1: '12 Market Road', city: 'Ikeja', state: 'Lagos', country: 'NG', isDefault: true, contactName: 'Ngozi', contactPhone: '+2348031112222' });
    const soon = await db.getRepository(Batch).save({ tenantId: T, productId: indomie.id, batchNumber: 'SOON', expiresAt: '2027-02-28' });
    const later = await db.getRepository(Batch).save({ tenantId: T, productId: indomie.id, batchNumber: 'LATER', expiresAt: '2027-09-30' });
    const add = (productId: string, batchId: string | null, quantity: number) => ({ productId, locationId: lagos.id, batchId, quantity, type: MovementType.OPENING, sourceType: 'test', sourceId: ada.userId });
    await db.transaction((m) => stock.apply(m, ada, [add(rice.id, null, 100), add(indomie.id, soon.id, 10), add(indomie.id, later.id, 30)]));
  });

  afterAll(async () => db?.destroy());

  const balance = async (product: Product, location: Location) => {
    const rows = await db.getRepository(StockBalance).find({ where: { tenantId: T, productId: product.id, locationId: location.id } });
    return { onHand: rows.reduce((t, r) => t + r.onHand, 0), reserved: rows.reduce((t, r) => t + r.reserved, 0) };
  };
  const confirmedOrder = async (product: Product, quantity: number, extra: object = {}) => {
    const o = await orders.create(ada, { branchId: LAG, customerPartnerId: customer.id, lines: [{ productId: product.id, shipFromLocationId: lagos.id, quantity, unitPrice: 1000 }], ...extra });
    return orders.confirm(ada, o.id);
  };
  const reason = async (kind: 'delay' | 'failure', name: string) => (await shipments.listReasons(T, kind as any)).find((r) => r.name === name)!.id;
  const internal = (driverId = MUSA, vehicleId = TRUCK) => ({ provision: 'internal' as any, driverId, vehicleId });

  it('dispatch takes stock out of the reserved batches; delivery fulfils the order and frees the crew', async () => {
    const order = await confirmedOrder(indomie, 25);
    expect(await balance(indomie, lagos)).toEqual({ onHand: 40, reserved: 25 });
    await expectError(shipments.create(ada, { orderId: order.id, lines: [{ sourceLineId: order.lines[0].id, quantity: 30 }] }), 'QUANTITY_EXCEEDS_REMAINING', `Line 1: 30 planned, but only 25 CTN left to ship on ${order.number}.`);

    const s = await shipments.create(ada, { orderId: order.id });
    expect(s).toMatchObject({ number: 'SHP-00001', status: 'draft', receiverName: 'Ngozi' });
    expect(s.destinationAddress?.line1).toBe('12 Market Road');
    await expectError(shipments.dispatch(ada, s.id, undefined), 'SHIPMENT_INVALID_STATUS');
    await expectError(shipments.assign(ada, s.id, { provision: 'internal' as any, driverId: MUSA }), 'ASSIGNMENT_INCOMPLETE');
    await expectError(shipments.assign(ada, s.id, { provision: 'external' as any }), 'PROVIDER_REQUIRED');
    await shipments.assign(ada, s.id, internal());
    await shipments.ready(ada, s.id, undefined);
    const sent = await shipments.dispatch(ada, s.id, undefined);
    expect(sent.status).toBe('dispatched');
    expect(sent.lines[0].batches.map((b) => b.quantity)).toEqual([10, 15]); // SOON first, then LATER
    expect(await balance(indomie, lagos)).toEqual({ onHand: 15, reserved: 0 });
    expect(availability[MUSA]).toBe('on_trip');
    expect((await orders.get(T, order.id)).status).toBe('processing');

    await shipments.inTransit(ada, s.id, undefined);
    const done = await shipments.deliver(ada, s.id, {});
    expect(done).toMatchObject({ status: 'delivered', onTime: null });
    expect(availability[MUSA]).toBe('available');
    expect((await orders.get(T, order.id)).status).toBe('fulfilled');
    expect(done.events.map((e) => e.toStatus)).toEqual(['draft', 'assigned', 'ready', 'dispatched', 'in_transit', 'delivered']);
  });

  it('a driver or vehicle cannot be on two open shipments', async () => {
    const o1 = await confirmedOrder(rice, 10);
    const o2 = await confirmedOrder(rice, 10);
    const a = await shipments.create(ada, { orderId: o1.id });
    const b = await shipments.create(ada, { orderId: o2.id });
    await shipments.assign(ada, a.id, internal());
    await expectError(shipments.assign(ada, b.id, internal(MUSA, VAN)), 'DRIVER_BUSY', `Musa Bello is already on ${a.number}.`);
    await expectError(shipments.assign(ada, b.id, internal(EMEKA, TRUCK)), 'VEHICLE_BUSY', `LND-482-XA is already on ${a.number}.`);
    await shipments.cancel(ada, a.id, 'Plan changed'); // cancelling frees them
    expect((await shipments.assign(ada, b.id, internal())).status).toBe('assigned');
    expect(await balance(rice, lagos)).toEqual({ onHand: 100, reserved: 20 }); // cancel kept the order's reservation
    await shipments.cancel(ada, b.id, 'Test');
  });

  it('an order can go in several shipments, never more than is left', async () => {
    const order = await confirmedOrder(rice, 30);
    const first = await shipments.create(ada, { orderId: order.id, lines: [{ sourceLineId: order.lines[0].id, quantity: 20 }] });
    await expectError(shipments.create(ada, { orderId: order.id, lines: [{ sourceLineId: order.lines[0].id, quantity: 15 }] }), 'QUANTITY_EXCEEDS_REMAINING');
    const second = await shipments.create(ada, { orderId: order.id });
    expect(second.lines[0].quantityPlanned).toBe(10);
    await shipments.assign(ada, first.id, { provision: 'external' as any, providerName: 'GIG Logistics', providerReference: 'GIG-55102' });
    await shipments.dispatch(ada, first.id, undefined);
    await shipments.deliver(ada, first.id, {});
    expect((await orders.get(T, order.id)).status).toBe('partially_fulfilled');
    await shipments.cancel(ada, second.id, 'Test');
  });

  it('an order goes with any rider: a name and a phone, no vehicle or driver on record', async () => {
    const order = await confirmedOrder(rice, 2);
    const s = await shipments.sendOrder(ada, order.id, { truckDriver: 'Sani Umar', truckDriverPhone: '08031112222', truckDriverEmail: 'sani@example.com', deliverOn: '2026-12-24' });
    expect(s).toMatchObject({ status: 'assigned', provision: 'external', providerName: 'Sani Umar', truckDriver: 'Sani Umar', truckDriverPhone: '+2348031112222', truckDriverEmail: 'sani@example.com', driverId: null, vehicleId: null, expectedDeliveryTo: '2026-12-24' });
    await expectError(shipments.sendOrder(ada, order.id, { truckDriver: 'Emeka Obi' }), 'SOURCE_NOT_SHIPPABLE');
    // Somebody else carries it now: the first one's phone and email don't stay.
    expect(await shipments.assign(ada, s.id, { provision: 'external' as any, truckDriver: 'Emeka Obi' })).toMatchObject({ truckDriverPhone: null, truckDriverEmail: null });
    await shipments.cancel(ada, s.id, 'Test');
  });

  it('the customer takes the order themselves: out of stock and fulfilled in one step, but never beside a process', async () => {
    const order = await confirmedOrder(rice, 3);
    const before = await balance(rice, lagos);
    await expectError(shipments.collected(ada, order.id), 'THROUGH_PROCESS');
    processes = false;
    await expectError(shipments.collected(ada, order.id, [ABJ]), 'ORDER_NOT_FOUND');
    await shipments.collected(ada, order.id);
    processes = true;
    expect((await orders.get(T, order.id)).status).toBe('fulfilled');
    expect(await balance(rice, lagos)).toEqual({ onHand: before.onHand - 3, reserved: before.reserved - 3 });
  });

  it('the planned leaving time of a draft can be changed and cleared', async () => {
    const order = await confirmedOrder(rice, 1);
    const s = await shipments.create(ada, { orderId: order.id, plannedDispatchAt: '2026-12-24T08:00:00+01:00' });
    expect((await shipments.update(ada, s.id, { plannedDispatchAt: '2026-12-25T08:00:00+01:00' })).plannedDispatchAt).toEqual(new Date('2026-12-25T07:00:00Z'));
    expect((await shipments.update(ada, s.id, { plannedDispatchAt: null as any })).plannedDispatchAt).toBeNull();
    await shipments.cancel(ada, s.id, 'Test');
  });

  it('fail -> retry -> deliver; the failed attempt changes no stock', async () => {
    const order = await confirmedOrder(rice, 5);
    const s = await shipments.create(ada, { orderId: order.id });
    await shipments.assign(ada, s.id, internal());
    await shipments.dispatch(ada, s.id, undefined);
    const after = await balance(rice, lagos);
    await expectError(shipments.fail(ada, s.id, undefined, undefined), 'FAILURE_REASON_REQUIRED');
    await shipments.fail(ada, s.id, await reason('failure', 'Customer unavailable'), 'Shop closed');
    expect(await balance(rice, lagos)).toEqual(after);
    expect(availability[MUSA]).toBe('on_trip');
    await shipments.retry(ada, s.id, undefined);
    expect((await shipments.deliver(ada, s.id, {})).status).toBe('delivered');
    expect(await balance(rice, lagos)).toEqual(after);
  });

  it('a return puts the goods back at the chosen location', async () => {
    const order = await confirmedOrder(rice, 8);
    const s = await shipments.create(ada, { orderId: order.id });
    await shipments.assign(ada, s.id, internal());
    await shipments.dispatch(ada, s.id, undefined);
    const after = await balance(rice, lagos);
    await shipments.fail(ada, s.id, await reason('failure', 'Goods refused'), undefined);
    await expectError(shipments.returnGoods(ada, s.id, undefined, false, undefined), 'RETURN_LOCATION_REQUIRED');
    const back = await shipments.returnGoods(ada, s.id, lagos.id, false, 'Wrong brand');
    expect(back.status).toBe('returned');
    expect(await balance(rice, lagos)).toEqual({ onHand: after.onHand + 8, reserved: after.reserved });
    expect(availability[MUSA]).toBe('available');
    expect((await orders.get(T, order.id)).lines[0].quantityReturned).toBe(8);
  });

  it('a late delivery needs a delay reason and is marked not on time', async () => {
    const order = await confirmedOrder(rice, 2, { expectedDeliveryFrom: '2026-01-05', expectedDeliveryTo: '2026-01-06' });
    const s = await shipments.create(ada, { orderId: order.id });
    await shipments.assign(ada, s.id, internal());
    await shipments.dispatch(ada, s.id, undefined);
    expect((await shipments.list(T, { page: 1, limit: 50, late: true })).data.map((x) => x.id)).toEqual([s.id]);
    await expectError(shipments.deliver(ada, s.id, {}), 'DELAY_REASON_REQUIRED');
    const done = await shipments.deliver(ada, s.id, { delayReasonId: await reason('delay', 'Traffic') });
    expect(done).toMatchObject({ status: 'delivered', onTime: false });
  });

  it('a transfer shipment dispatches the transfer, and the transfer cannot be dispatched on its own', async () => {
    const t = await transfers.create(ada, { sourceLocationId: lagos.id, destinationLocationId: abuja.id, lines: [{ productId: rice.id, quantity: 12 }] });
    await transfers.confirm(ada, t.id);
    const s = await shipments.create(ada, { transferId: t.id });
    expect(s.destinationLocationId).toBe(abuja.id);
    await expectError(shipments.create(ada, { transferId: t.id }), 'TRANSFER_ALREADY_CARRIED');
    await expectError(transfers.dispatch(ada, t.id, {}), 'LINKED_TO_SHIPMENT');
    await shipments.assign(ada, s.id, internal());
    const before = await balance(rice, lagos);
    await shipments.dispatch(ada, s.id, undefined);
    expect((await transfers.get(T, t.id)).status).toBe('dispatched');
    expect(await balance(rice, lagos)).toEqual({ onHand: before.onHand - 12, reserved: before.reserved - 12 });
    await expectError(shipments.returnGoods(ada, s.id, lagos.id, false, undefined), 'SHIPMENT_INVALID_STATUS');
  });

  it('staff cannot record a delivery themselves when proof is required', async () => {
    const order = await confirmedOrder(rice, 1);
    const s = await shipments.create(ada, { orderId: order.id });
    await shipments.assign(ada, s.id, internal(EMEKA, VAN));
    await shipments.dispatch(ada, s.id, undefined);
    proofRequired = true;
    await expectError(shipments.deliver(ada, s.id, {}), 'PROOF_REQUIRED');
    proofRequired = false;
    await shipments.deliver(ada, s.id, {});
  });

  it('a Lagos-only user sees Lagos shipments; another branch sees none', async () => {
    const all = (await shipments.list(T, { page: 1, limit: 100 })).total;
    expect((await shipments.list(T, { page: 1, limit: 100 }, [LAG])).total).toBe(all);
    expect((await shipments.list(T, { page: 1, limit: 100 }, [ABJ])).total).toBe(0);
    const any = (await shipments.list(T, { page: 1, limit: 1 })).data[0];
    expect((await shipments.list(T, { page: 1, limit: 100, q: any.number.toLowerCase() })).data.map((x) => x.id)).toEqual([any.id]);
    expect((await shipments.list(T, { page: 1, limit: 100, q: any.number }, [ABJ])).total).toBe(0);
    await expectError(shipments.get(T, any.id, [ABJ]), 'SHIPMENT_NOT_FOUND');
  });
});
