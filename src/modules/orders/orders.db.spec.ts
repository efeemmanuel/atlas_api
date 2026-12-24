/**
 * Order tests against a real Postgres database (separate atlas_test_orders database,
 * emptied on every run; see common/testing/test-db.ts). Your `atlas` database is never touched.
 */
import { NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { Batch, BatchStatus, MovementType, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { StockQueriesService } from '../inventory/stock-queries.service';
import { StockService } from '../inventory/stock.service';
import { Location, LocationStatus } from '../locations/entities/location.entity';
import { AddressType, Partner, PartnerAddress } from '../partners/entities/partner.entity';
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { SettingsService } from '../settings/settings.service';
import { Order, OrderLine, OrderStatusHistory } from './order.entity';
import { OrdersService } from './orders.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const ada = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@chifoods.com' };
const LAG = '00000000-0000-4000-8000-0000000000b1';
const ABJ = '00000000-0000-4000-8000-0000000000b2';

async function expectError(p: Promise<unknown>, code: string, message?: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code, ...(message && { message }) });
}

/** Prices aren't fixed here; protection.db.spec.ts tests that. */
const noDiscounts = { priced: async () => undefined, stops: async () => false, ask: async () => undefined } as any;

describe('Orders (real database)', () => {
  let db: DataSource, stock: StockService, orders: OrdersService;
  let indomie: Product, rice: Product, wh: Location, customer: Partner;
  let inventoryOn = true;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_orders', [Order, OrderLine, OrderStatusHistory, Partner, PartnerAddress, Batch, StockMovement, StockBalance, Product, ProductCategory, Unit, Location, TenantSequence]);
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
    const branches = {
      get: async (_t: string, id: string, scope: 'all' | string[] = 'all') => {
        if (scope !== 'all' && !scope.includes(id)) throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
        return { id, name: id === LAG ? 'Lagos' : 'Abuja', status: 'active' };
      },
    };
    const partners = {
      get: async (_t: string, id: string) => db.getRepository(Partner).findOneByOrFail({ id }),
      assertActiveCustomer: async (_t: string, id: string) => {
        const p = await db.getRepository(Partner).findOneByOrFail({ id });
        if (p.status !== 'active') throw new UnprocessableEntityException({ code: 'PARTNER_INACTIVE' });
        return p;
      },
    };
    const settings = {
      isModuleEnabled: async () => inventoryOn,
      getOrganisation: async () => ({ country: 'NG', currency: 'NGN' }),
      normalisePhone: SettingsService.prototype.normalisePhone,
    };
    stock = new StockService(products as any, db.getRepository(Batch), audit);
    const queries = new StockQueriesService(db, db.getRepository(StockMovement), db.getRepository(Batch), locations as any, products as any);
    orders = new OrdersService(db, db.getRepository(Order), db.getRepository(OrderLine), db.getRepository(OrderStatusHistory), db.getRepository(PartnerAddress), stock, queries, branches as any, partners as any, products as any, locations as any, settings as any, new SequencesService(db), audit, noDiscounts);

    indomie = await db.getRepository(Product).save({ tenantId: T, sku: 'IND-40', name: 'Indomie 40x70g', unitCode: 'CTN', isBatchTracked: true, hasExpiry: true });
    rice = await db.getRepository(Product).save({ tenantId: T, sku: 'RICE-50', name: 'Rice 50kg', unitCode: 'BAG', isBatchTracked: false, hasExpiry: false });
    wh = await db.getRepository(Location).save({ tenantId: T, branchId: LAG, code: 'LAG-WH1', name: 'Lagos Main Warehouse', type: 'warehouse' as any, status: LocationStatus.ACTIVE });
    customer = await db.getRepository(Partner).save({ tenantId: T, code: 'CUS-00001', name: 'Mama Ngozi Stores', type: 'business' as any, isCustomer: true, status: 'active' as any });
    await db.getRepository(PartnerAddress).save({ tenantId: T, partnerId: customer.id, type: AddressType.DELIVERY, line1: '12 Market Road', city: 'Ikeja', state: 'Lagos', country: 'NG', isDefault: true, contactName: 'Ngozi', contactPhone: '+2348031112222' });

    const old = await db.getRepository(Batch).save({ tenantId: T, productId: indomie.id, batchNumber: 'OLD', expiresAt: '2026-01-31' });
    const soon = await db.getRepository(Batch).save({ tenantId: T, productId: indomie.id, batchNumber: 'SOON', expiresAt: '2027-02-28' });
    const later = await db.getRepository(Batch).save({ tenantId: T, productId: indomie.id, batchNumber: 'LATER', expiresAt: '2027-09-30' });
    const bad = await db.getRepository(Batch).save({ tenantId: T, productId: indomie.id, batchNumber: 'BAD', expiresAt: '2027-01-15', status: BatchStatus.RECALLED });
    const add = (productId: string, batchId: string | null, quantity: number) => ({ productId, locationId: wh.id, batchId, quantity, type: MovementType.OPENING, sourceType: 'test', sourceId: ada.userId });
    await db.transaction((m) => stock.apply(m, ada, [add(rice.id, null, 50), add(indomie.id, old.id, 10), add(indomie.id, soon.id, 10), add(indomie.id, later.id, 30), add(indomie.id, bad.id, 10)]));
  });

  afterAll(async () => db?.destroy());

  const riceLeft = async () => {
    const b = await db.getRepository(StockBalance).findOneByOrFail({ tenantId: T, productId: rice.id, locationId: wh.id });
    return { onHand: b.onHand, available: b.onHand - b.reserved };
  };
  const draft = (lines: any[], extra: object = {}) => orders.create(ada, { branchId: LAG, customerPartnerId: customer.id, lines, ...extra });

  it('copies the address, works out totals, and checks the delivery window', async () => {
    await expectError(draft([{ productId: rice.id, quantity: 1, unitPrice: 1 }], { expectedDeliveryFrom: '2026-12-29', expectedDeliveryTo: '2026-12-27' }), 'DELIVERY_WINDOW_INVALID');
    await expectError(draft([{ productId: rice.id, quantity: 1, unitPrice: 1 }]), 'SHIP_FROM_REQUIRED', 'Line 1: choose the warehouse this ships from.');
    const o = await draft([{ productId: rice.id, shipFromLocationId: wh.id, quantity: 3, unitPrice: 45000.5 }], { customerReference: 'PO-7781' });
    expect(o).toMatchObject({ number: 'ORD-00001', status: 'draft', currency: 'NGN', subtotal: 135001.5, total: 135001.5, deliveryContactName: 'Ngozi' });
    expect(o.deliveryAddress).toMatchObject({ line1: '12 Market Road', city: 'Ikeja' });
    await db.getRepository(PartnerAddress).update({ partnerId: customer.id }, { line1: '99 New Street' });
    expect((await orders.get(T, o.id)).deliveryAddress.line1).toBe('12 Market Road'); // the copy didn't change
    await orders.cancel(ada, o.id, 'Test');
  });

  it('confirming reserves stock: available falls, on-hand stays; cancelling releases it', async () => {
    const o = await draft([{ productId: rice.id, shipFromLocationId: wh.id, quantity: 20, unitPrice: 45000 }]);
    await orders.confirm(ada, o.id);
    expect(await riceLeft()).toEqual({ onHand: 50, available: 30 });
    await expectError(orders.update(ada, o.id, { note: 'x' }), 'ORDER_NOT_DRAFT');
    await expectError(orders.cancel(ada, o.id, undefined), 'CANCEL_REASON_REQUIRED');
    await orders.cancel(ada, o.id, 'Customer changed their mind');
    expect(await riceLeft()).toEqual({ onHand: 50, available: 50 });
    expect((await orders.get(T, o.id)).history.map((h) => h.toStatus)).toEqual(['draft', 'confirmed', 'cancelled']);
  });

  it('takes batches first expiry first, skipping expired and recalled ones', async () => {
    const o = await draft([{ productId: indomie.id, shipFromLocationId: wh.id, quantity: 25, unitPrice: 9500 }]);
    const confirmed = await orders.confirm(ada, o.id);
    const batches = await db.getRepository(Batch).find({ where: { tenantId: T } });
    const name = (id: string | null) => batches.find((b) => b.id === id)?.batchNumber;
    expect(confirmed.lines[0].allocations.map((a) => [name(a.batchId), a.quantity])).toEqual([['SOON', 10], ['LATER', 15]]);

    const tooMuch = await draft([{ productId: indomie.id, shipFromLocationId: wh.id, quantity: 20, unitPrice: 9500 }]);
    await expectError(orders.confirm(ada, tooMuch.id), 'STOCK_INSUFFICIENT', 'Line 1: only 15 CTN of Indomie 40x70g available at Lagos Main Warehouse; order needs 20.');
    await orders.cancel(ada, o.id, 'Test');
    await orders.cancel(ada, tooMuch.id, 'Test');
  });

  it('two orders racing for the last 10 units: one confirms, one is refused', async () => {
    await db.transaction((m) => stock.apply(m, ada, [{ productId: rice.id, locationId: wh.id, batchId: null, quantity: -40, type: MovementType.ISSUE, sourceType: 'test', sourceId: ada.userId }]));
    const a = await draft([{ productId: rice.id, shipFromLocationId: wh.id, quantity: 10, unitPrice: 1 }]);
    const b = await draft([{ productId: rice.id, shipFromLocationId: wh.id, quantity: 10, unitPrice: 1 }]);
    const results = await Promise.allSettled([orders.confirm(ada, a.id), orders.confirm(ada, b.id)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as any).reason.getResponse().code).toBe('STOCK_INSUFFICIENT');
    expect(await riceLeft()).toEqual({ onHand: 10, available: 0 });
  });

  it('moves to processing, partially fulfilled, fulfilled; and refuses cancelling after a delivery', async () => {
    const o = (await orders.list(T, { page: 1, limit: 50, status: 'confirmed' as any })).data[0];
    const [line] = (await orders.get(T, o.id)).lines;
    await db.transaction((m) => orders.recordShipped(m, ada, o.id, [{ lineId: line.id, quantity: 10 }]));
    expect((await orders.get(T, o.id)).status).toBe('processing');
    await db.transaction((m) => orders.recordDelivered(m, ada, o.id, [{ lineId: line.id, quantity: 4 }]));
    expect((await orders.get(T, o.id)).status).toBe('partially_fulfilled');
    await expectError(orders.cancel(ada, o.id, 'Too late'), 'ORDER_HAS_DELIVERIES');
    await db.transaction((m) => orders.recordDelivered(m, ada, o.id, [{ lineId: line.id, quantity: 6 }]));
    const done = await orders.get(T, o.id);
    expect(done.status).toBe('fulfilled');
    expect(done.history.map((h) => h.toStatus)).toEqual(['draft', 'confirmed', 'processing', 'partially_fulfilled', 'fulfilled']);
    await expectError(orders.cancel(ada, o.id, 'x'), 'ORDER_INVALID_STATUS', `${o.number} is fulfilled and can't be cancelled.`);
  });

  it('with Inventory off, confirms with no stock check', async () => {
    inventoryOn = false;
    const o = await draft([{ productId: rice.id, quantity: 999, unitPrice: 1 }]);
    expect((await orders.confirm(ada, o.id)).status).toBe('confirmed');
    expect((await orders.availability(T, o.id)).inventoryOn).toBe(false);
    inventoryOn = true;
  });

  it('a Lagos-only user sees only Lagos orders', async () => {
    const all = (await orders.list(T, { page: 1, limit: 100 })).total;
    expect((await orders.list(T, { page: 1, limit: 100 }, [LAG])).total).toBe(all);
    expect((await orders.list(T, { page: 1, limit: 100 }, [ABJ])).total).toBe(0);
    const any = (await orders.list(T, { page: 1, limit: 1 })).data[0];
    await expectError(orders.get(T, any.id, [ABJ]), 'ORDER_NOT_FOUND');
    await expectError(orders.create(ada, { branchId: LAG, customerPartnerId: customer.id, lines: [{ productId: rice.id, shipFromLocationId: wh.id, quantity: 1, unitPrice: 1 }] }, [ABJ]), 'BRANCH_NOT_FOUND');
  });
});
