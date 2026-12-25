/**
 * Chain of custody tests against a real Postgres database (separate atlas_test_custody database,
 * emptied on every run; see common/testing/test-db.ts). Your `atlas` database is never touched.
 * Production, transfers, shipments, orders and stock are the real services.
 */
import { WAYBILL_ENTITIES } from '../waybills/waybill.entity';
import { NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { GoodsReceipt, StockAdjustment } from '../inventory/entities/documents.entity';
import { Batch, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { StockQueriesService } from '../inventory/stock-queries.service';
import { StockService } from '../inventory/stock.service';
import { Location, LocationStatus } from '../locations/entities/location.entity';
import { Order, OrderLine, OrderStatusHistory } from '../orders/order.entity';
import { OrdersService } from '../orders/orders.service';
import { AddressType, Partner, PartnerAddress } from '../partners/entities/partner.entity';
import { CustodyRecord } from '../pod/pod.entity';
import { ProductionReceipt } from '../production/production-receipt.entity';
import { ProductionService } from '../production/production.service';
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { SettingsService } from '../settings/settings.service';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { Transfer, TransferLine } from '../transfers/transfer.entity';
import { TransfersService } from '../transfers/transfers.service';
import { ChainViewService } from './chain-view.service';
import { ChainService } from './chain.service';
import { ChainLink } from './chain.entity';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const ada = { userId: '00000000-0000-4000-8000-000000000101', tenantId: T, email: 'ada@chifoods.com' };
const LAG = '00000000-0000-4000-8000-0000000000b1';
const ABJ = '00000000-0000-4000-8000-0000000000b2';

/** Prices aren't fixed here; protection.db.spec.ts tests that. */
const noDiscounts = { priced: async () => undefined, stops: async () => false, ask: async () => undefined } as any;

describe('Chain of custody (real database)', () => {
  let db: DataSource, stock: StockService, transfers: TransfersService, orders: OrdersService, shipments: ShipmentsService;
  let production: ProductionService, chain: ChainService, view: ChainViewService;
  let indomie: Product, lagos: Location, abuja: Location, customer: Partner;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_custody', [...WAYBILL_ENTITIES, 
      ChainLink, CustodyRecord, GoodsReceipt, StockAdjustment, ProductionReceipt, Transfer, TransferLine, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason,
      Order, OrderLine, OrderStatusHistory, Partner, PartnerAddress, Batch, StockMovement, StockBalance, Product, ProductCategory, Unit, Location, TenantSequence,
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
    const settings = { getOperational: async () => ({ proofOfDeliveryRequired: false, }), isModuleEnabled: async () => true, getOrganisation: async () => ({ country: 'NG', currency: 'NGN' }), normalisePhone: SettingsService.prototype.normalisePhone };
    const crew = { assertAssignable: async () => undefined, get: async () => ({ fullName: 'Musa Bello', registrationNumber: 'LND-482-XA' }), markOnTrip: async () => undefined, markAvailable: async () => undefined };
    const sequences = new SequencesService(db);
    stock = new StockService(products as any, db.getRepository(Batch), audit);
    const queries = new StockQueriesService(db, db.getRepository(StockMovement), db.getRepository(Batch), locations as any, products as any);
    production = new ProductionService(db, db.getRepository(ProductionReceipt), stock, locations as any, sequences, audit, { plan: async () => null, used: async () => null, noteDifference: async () => undefined } as any);
    transfers = new TransfersService(stock, locations as any, products as any, sequences);
    orders = new OrdersService(db, db.getRepository(Order), db.getRepository(OrderLine), db.getRepository(OrderStatusHistory), db.getRepository(PartnerAddress), stock, queries, { get: async (_t: string, id: string) => ({ id, name: 'Lagos', status: 'active' }) } as any, { assertActiveCustomer: async (_t: string, id: string) => db.getRepository(Partner).findOneByOrFail({ id }) } as any, products as any, locations as any, settings as any, sequences, audit, noDiscounts);
    shipments = new ShipmentsService(db, db.getRepository(Shipment), db.getRepository(ShipmentLine), db.getRepository(ShipmentEvent), db.getRepository(ShipmentReason), orders, crew as any, crew as any, stock, locations as any, settings as any, sequences, audit, { tell: async () => undefined } as any);
    chain = new ChainService(db.getRepository(ChainLink));
    view = new ChainViewService(db);

    indomie = await db.getRepository(Product).save({ tenantId: T, sku: 'IND-40', name: 'Indomie 40x70g', unitCode: 'CTN', isBatchTracked: true, hasExpiry: true });
    lagos = await db.getRepository(Location).save({ tenantId: T, branchId: LAG, code: 'LAG-WH1', name: 'Lagos Main Warehouse', type: 'warehouse' as any, status: LocationStatus.ACTIVE });
    abuja = await db.getRepository(Location).save({ tenantId: T, branchId: ABJ, code: 'ABJ-STORE', name: 'Abuja Store', type: 'store' as any, status: LocationStatus.ACTIVE });
    customer = await db.getRepository(Partner).save({ tenantId: T, code: 'CUS-00001', name: 'Mama Ngozi Stores', type: 'business' as any, isCustomer: true, status: 'active' as any });
    await db.getRepository(PartnerAddress).save({ tenantId: T, partnerId: customer.id, type: AddressType.DELIVERY, line1: '12 Market Road', city: 'Ikeja', state: 'Lagos', country: 'NG', isDefault: true });
  });

  afterAll(async () => db?.destroy());

  const onHand = async (location: Location) => (await db.getRepository(StockBalance).find({ where: { tenantId: T, productId: indomie.id, locationId: location.id } })).reduce((t, b) => t + b.onHand, 0);
  const making = (quantity: number, batchNumber: string) => production.create(ada, { locationId: lagos.id, productId: indomie.id, quantity, batchNumber, expiresAt: '2027-12-31' } as any);
  const link = (type: string, record: any) => db.transaction((m) => chain.append(m, T, type as any, record));

  it('a batch from making it to another warehouse: the 5 lost on the road show as a gap', async () => {
    const batchId = (await making(500, 'P2312')).batchId!;
    const id = await db.transaction((m) => transfers.sendNow(m, ada, { sourceLocationId: lagos.id, destinationLocationId: abuja.id, lines: [{ productId: indomie.id, batchId, quantity: 60 }] }));
    const line = await db.getRepository(TransferLine).findOneByOrFail({ transferId: id });
    await db.transaction((m) => transfers.receiveIn(m, ada, id, [{ lineId: line.id, quantity: 55, shortfallReason: '5 cartons crushed in transit' }]));
    expect([await onHand(lagos), await onHand(abuja)]).toEqual([440, 55]);

    const trail = await view.batch(T, batchId);
    expect(trail.steps.map((s) => [s.step, s.quantity])).toEqual([['produced', 500], ['sent', 60], ['received', 55]]);
    expect(trail.gaps).toEqual([expect.objectContaining({ step: 'received', gap: -5, note: '5 cartons crushed in transit' })]);
  });

  it('an order shows each step, and what was short at the door', async () => {
    const o = await orders.create(ada, { branchId: LAG, customerPartnerId: customer.id, lines: [{ productId: indomie.id, shipFromLocationId: lagos.id, quantity: 40, unitPrice: 9500 }] });
    await orders.confirm(ada, o.id);
    const s = await shipments.create(ada, { orderId: o.id });
    await shipments.assign(ada, s.id, { provision: 'internal' as any, driverId: randomUUID(), vehicleId: randomUUID() });
    await shipments.dispatch(ada, s.id, undefined);
    await shipments.deliver(ada, s.id, { lines: [{ lineId: s.lines[0].id, quantity: 38 }] });
    const trail = await view.order(T, o.id);
    expect(trail.lines[0].steps.map((x) => [x.step, x.quantity])).toEqual([['ordered', 40], ['planned', 40], ['loaded', 40], ['delivered', 38]]);
    expect(trail.gaps).toEqual([expect.objectContaining({ step: 'delivered', gap: -2 })]);
  });

  it('the tamper check passes, then catches a record edited directly in the database, and one that is gone', async () => {
    const records = [];
    for (const quantity of [40, 38, 12]) {
      const r = await db.getRepository(CustodyRecord).save({ tenantId: T, shipmentId: randomUUID(), kind: 'delivered', actorType: 'user', lines: [{ shipmentLineId: randomUUID(), quantity }] } as any);
      await link('custody_record', r);
      records.push(r as any);
    }
    expect(await chain.verify(T)).toEqual({ ok: true, records: 3, problems: [] });
    // A link from before, of a kind that is no longer kept: only its place counts.
    await db.query(`UPDATE custody_chain SET record_type = 'handover' WHERE record_id = $1`, [records[2].id]);
    expect(await chain.verify(T)).toMatchObject({ ok: true });

    await db.query(`UPDATE custody_records SET lines = jsonb_set(lines, '{0,quantity}', '39') WHERE id = $1`, [records[1].id]);
    expect((await chain.verify(T)).problems).toEqual([expect.objectContaining({ recordId: records[1].id, problem: 'record changed after it was confirmed' })]);
    await db.query(`DELETE FROM custody_records WHERE id = $1`, [records[1].id]);
    expect((await chain.verify(T)).problems).toEqual([expect.objectContaining({ recordId: records[1].id, problem: 'record missing' })]);
    await db.query(`DELETE FROM custody_chain WHERE record_id = $1`, [records[1].id]);
    expect((await chain.verify(T)).problems).toEqual([expect.objectContaining({ recordId: records[2].id, problem: 'chain broken (a link was removed or reordered)' })]);
  });
});
