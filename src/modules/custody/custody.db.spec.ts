/**
 * Chain of custody tests against a real Postgres database (separate atlas_test_custody database,
 * emptied on every run; see common/testing/test-db.ts). Your `atlas` database is never touched.
 * Production, transfers, shipments, orders and stock are the real services.
 */
import { NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { GoodsReceipt, StockAdjustment } from '../inventory/entities/documents.entity';
import { Batch, MovementType, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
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
import { ChainLink, Handover, HandoverCount, HandoverStage } from './handover.entity';
import { HandoversService } from './handovers.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const user = (n: number) => ({ userId: `00000000-0000-4000-8000-00000000010${n}`, tenantId: T, email: `staff${n}@chifoods.com` });
const ada = user(1); // maker
const chidi = user(2); // checker
const funke = user(3);
const LAG = '00000000-0000-4000-8000-0000000000b1';
const ABJ = '00000000-0000-4000-8000-0000000000b2';

async function expectError(p: Promise<unknown>, code: string, message?: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code, ...(message && { message }) });
}

describe('Chain of custody (real database)', () => {
  let db: DataSource, stock: StockService, transfers: TransfersService, orders: OrdersService, shipments: ShipmentsService;
  let handovers: HandoversService, chain: ChainService, view: ChainViewService;
  let indomie: Product, lagos: Location, abuja: Location, customer: Partner;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_custody', [
      Handover, HandoverCount, ChainLink, CustodyRecord, GoodsReceipt, StockAdjustment, ProductionReceipt, Transfer, TransferLine, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason,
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
    const settings = { getOperational: async () => ({ proofOfDeliveryRequired: false }), isModuleEnabled: async () => true, getOrganisation: async () => ({ country: 'NG', currency: 'NGN' }), normalisePhone: SettingsService.prototype.normalisePhone };
    const crew = { assertAssignable: async () => undefined, get: async () => ({ fullName: 'Musa Bello', registrationNumber: 'LND-482-XA' }), markOnTrip: async () => undefined, markAvailable: async () => undefined };
    const sequences = new SequencesService(db);
    stock = new StockService(products as any, db.getRepository(Batch), audit);
    const queries = new StockQueriesService(db, db.getRepository(StockMovement), db.getRepository(Batch), locations as any, products as any);
    const production = new ProductionService(db, db.getRepository(ProductionReceipt), stock, locations as any, sequences, audit);
    transfers = new TransfersService(db, db.getRepository(Transfer), db.getRepository(TransferLine), stock, queries, locations as any, products as any, sequences, audit);
    orders = new OrdersService(db, db.getRepository(Order), db.getRepository(OrderLine), db.getRepository(OrderStatusHistory), db.getRepository(PartnerAddress), stock, queries, { get: async (_t: string, id: string) => ({ id, name: 'Lagos', status: 'active' }) } as any, { assertActiveCustomer: async (_t: string, id: string) => db.getRepository(Partner).findOneByOrFail({ id }) } as any, products as any, locations as any, settings as any, sequences, audit);
    shipments = new ShipmentsService(db, db.getRepository(Shipment), db.getRepository(ShipmentLine), db.getRepository(ShipmentEvent), db.getRepository(ShipmentReason), orders, transfers, crew as any, crew as any, stock, locations as any, settings as any, sequences, audit);
    chain = new ChainService(db.getRepository(ChainLink));
    handovers = new HandoversService(db, db.getRepository(Handover), db.getRepository(HandoverCount), production, transfers, shipments, stock, locations as any, chain, sequences, audit);
    view = new ChainViewService(db);

    indomie = await db.getRepository(Product).save({ tenantId: T, sku: 'IND-40', name: 'Indomie 40x70g', unitCode: 'CTN', isBatchTracked: true, hasExpiry: true });
    lagos = await db.getRepository(Location).save({ tenantId: T, branchId: LAG, code: 'LAG-WH1', name: 'Lagos Main Warehouse', type: 'warehouse' as any, status: LocationStatus.ACTIVE });
    abuja = await db.getRepository(Location).save({ tenantId: T, branchId: ABJ, code: 'ABJ-STORE', name: 'Abuja Store', type: 'store' as any, status: LocationStatus.ACTIVE });
    customer = await db.getRepository(Partner).save({ tenantId: T, code: 'CUS-00001', name: 'Mama Ngozi Stores', type: 'business' as any, isCustomer: true, status: 'active' as any });
    await db.getRepository(PartnerAddress).save({ tenantId: T, partnerId: customer.id, type: AddressType.DELIVERY, line1: '12 Market Road', city: 'Ikeja', state: 'Lagos', country: 'NG', isDefault: true });
  });

  afterAll(async () => db?.destroy());

  const onHand = async (location: Location) => (await db.getRepository(StockBalance).find({ where: { tenantId: T, productId: indomie.id, locationId: location.id } })).reduce((t, b) => t + b.onHand, 0);
  const main = (quantity: number) => [{ key: 'main', quantity }];
  let batchId = '';

  it('production: same person cannot check; the checker counts blind; a mismatch blocks until a recount agrees', async () => {
    const h = await handovers.start(ada, {
      stage: HandoverStage.PRODUCTION,
      production: { locationId: lagos.id, productId: indomie.id, quantity: 0, batchNumber: 'P2312', expiresAt: '2027-12-31' } as any,
      lines: main(500),
    });
    expect(h).toMatchObject({ number: 'HND-00001', status: 'awaiting_check', round: 1 });

    await expectError(handovers.count(ada, h.id, main(500), 'checker'), 'SAME_PERSON');
    // The checker sees no figures: not on the lines, not in the maker's count.
    const seen = await handovers.get(chidi, h.id);
    expect(seen.lines[0]).not.toHaveProperty('agreed');
    expect(seen.counts[0]).not.toHaveProperty('lines');

    await expectError(handovers.count(chidi, h.id, main(498), 'checker'), 'COUNTS_DIFFER', "The counts on HND-00001 don't match on line 1. Both of you recount (round 2).");
    expect(await onHand(lagos)).toBe(0); // blocked: nothing moved
    await expectError(handovers.count(funke, h.id, main(500), 'checker'), 'NOT_YOUR_TURN'); // the checker is fixed

    await handovers.count(ada, h.id, main(500), 'maker'); // round 2, maker
    await expectError(handovers.count(ada, h.id, main(500), 'maker'), 'NOT_YOUR_TURN');
    const done = await handovers.count(chidi, h.id, main(500), 'checker'); // round 2, agree
    expect(done).toMatchObject({ status: 'confirmed', round: 2, checkerId: chidi.userId });
    expect(done.lines[0].agreed).toBe(500);
    expect(done.counts).toHaveLength(4);
    expect(await onHand(lagos)).toBe(500);
    batchId = (await db.getRepository(ProductionReceipt).findOneByOrFail({ id: done.resultId! })).batchId!;
  });

  it('transfer: dispatch and receipt each need agreeing counts; the 5 lost on the road show as a gap', async () => {
    const t = await transfers.create(ada, { sourceLocationId: lagos.id, destinationLocationId: abuja.id, lines: [{ productId: indomie.id, batchId, quantity: 60 }] });
    await transfers.confirm(ada, t.id);
    const key = t.lines[0].id;

    const out = await handovers.start(ada, { stage: HandoverStage.TRANSFER_DISPATCH, transferId: t.id, lines: [{ key, quantity: 60 }] });
    await expectError(handovers.start(funke, { stage: HandoverStage.TRANSFER_DISPATCH, transferId: t.id, lines: [{ key, quantity: 60 }] }), 'HANDOVER_ALREADY_OPEN');
    expect((await handovers.list(ada, { sourceId: t.id, page: 1, limit: 20 })).data.map((x) => x.id)).toEqual([out.id]);
    await handovers.count(chidi, out.id, [{ key, quantity: 60 }], 'checker');
    expect((await transfers.get(T, t.id)).status).toBe('dispatched');
    expect(await onHand(lagos)).toBe(440);

    // At Abuja: both count 55. Five didn't arrive: the reason is needed before it can be received.
    const inn = await handovers.start(funke, { stage: HandoverStage.TRANSFER_RECEIVE, transferId: t.id, lines: [{ key, quantity: 55 }] });
    await expectError(handovers.count(chidi, inn.id, [{ key, quantity: 55 }], 'checker'), 'SHORTFALL_REASON_REQUIRED');
    await handovers.count(chidi, inn.id, [{ key, quantity: 55, reason: '5 cartons crushed in transit' }], 'checker');
    expect(await onHand(abuja)).toBe(55);

    const trail = await view.batch(T, batchId);
    expect(trail.steps.map((s) => [s.step, s.quantity])).toEqual([['produced', 500], ['sent', 60], ['received', 55]]);
    expect(trail.gaps).toEqual([expect.objectContaining({ step: 'received', gap: -5, note: '5 cartons crushed in transit' })]);
    expect(trail.steps[0].checked).toMatchObject({ handover: 'HND-00001', rounds: 2, makerId: ada.userId, checkerId: chidi.userId });
  });

  it('shipment loading: confirmed counts dispatch the shipment; the order chain shows each step', async () => {
    const o = await orders.create(ada, { branchId: LAG, customerPartnerId: customer.id, lines: [{ productId: indomie.id, shipFromLocationId: lagos.id, quantity: 40, unitPrice: 9500 }] });
    await orders.confirm(ada, o.id);
    const s = await shipments.create(ada, { orderId: o.id });
    await shipments.assign(ada, s.id, { provision: 'internal' as any, driverId: randomUUID(), vehicleId: randomUUID() });
    const key = s.lines[0].id;

    const h = await handovers.start(ada, { stage: HandoverStage.SHIPMENT_LOADING, shipmentId: s.id, lines: [{ key, quantity: 40 }] });
    await expectError(handovers.count(chidi, h.id, [{ key, quantity: 41 }], 'checker'), 'COUNTS_DIFFER');
    expect((await shipments.get(T, s.id)).status).toBe('assigned');
    await handovers.count(chidi, h.id, [{ key, quantity: 40 }], 'checker');
    await handovers.count(ada, h.id, [{ key, quantity: 40 }], 'maker');
    expect((await shipments.get(T, s.id)).status).toBe('dispatched');
    expect(await onHand(lagos)).toBe(400);

    await shipments.deliver(ada, s.id, { lines: [{ lineId: key, quantity: 38 }] });
    const trail = await view.order(T, o.id);
    expect(trail.lines[0].steps.map((x) => [x.step, x.quantity])).toEqual([['ordered', 40], ['planned', 40], ['loading checked', 40], ['loaded', 40], ['delivered', 38]]);
    expect(trail.gaps).toEqual([expect.objectContaining({ step: 'delivered', gap: -2 })]);
  });

  it('a handover can be cancelled with a reason; nothing moves', async () => {
    const h = await handovers.start(ada, { stage: HandoverStage.PRODUCTION, production: { locationId: lagos.id, productId: indomie.id, quantity: 0, batchNumber: 'P2313', expiresAt: '2027-12-31' } as any, lines: main(10) });
    await expectError(handovers.cancel(ada, h.id, undefined), 'CANCEL_REASON_REQUIRED');
    expect((await handovers.cancel(ada, h.id, 'Wrong batch label')).status).toBe('cancelled');
    await expectError(handovers.count(chidi, h.id, main(10), 'checker'), 'HANDOVER_INVALID_STATUS');
    expect(await onHand(lagos)).toBe(400);
  });

  it('scope: a Lagos-only user does not see Abuja handovers', async () => {
    const all = (await handovers.list(ada, { page: 1, limit: 50 })).total;
    const lagosOnly = (await handovers.list(ada, { page: 1, limit: 50 }, [LAG])).total;
    expect(lagosOnly).toBe(all - 1); // the transfer receipt counted in Abuja
    const mine = await handovers.list(chidi, { page: 1, limit: 50, mine: true });
    expect(mine.data).toHaveLength(0);
  });

  it('the tamper check passes, then catches a record edited directly in the database', async () => {
    const before = await chain.verify(T);
    expect(before).toMatchObject({ ok: true, records: 4 }); // production, dispatch, receipt, loading
    const [first] = await db.getRepository(Handover).find({ where: { number: 'HND-00001' } });
    await db.query(`UPDATE handovers SET lines = jsonb_set(lines, '{0,agreed}', '480') WHERE id = $1`, [first.id]);
    const after = await chain.verify(T);
    expect(after.ok).toBe(false);
    expect(after.problems).toEqual([expect.objectContaining({ recordId: first.id, problem: 'record changed after it was confirmed' })]);
  });
});
