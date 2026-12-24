/**
 * Offline sync tests against a real Postgres database (separate atlas_test_sync database).
 * Receipts, adjustments and transfers are the real services; shipments and delivery links are stubs
 * (their rules are tested in their own modules) so the sync behaviour itself is what's checked here.
 */
import { ConflictException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { AccessErrors } from '../access/access.errors';
import { AdjustmentsService } from '../inventory/adjustments.service';
import { AdjustmentReason, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine } from '../inventory/entities/documents.entity';
import { Batch, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { ReceiptsService } from '../inventory/receipts.service';
import { StockQueriesService } from '../inventory/stock-queries.service';
import { StockService } from '../inventory/stock.service';
import { DeliveryLink, LinkRole } from '../pod/pod.entity';
import { Location, LocationStatus } from '../locations/entities/location.entity';
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { Shipment, ShipmentLine, ShipmentReason } from '../shipments/shipment.entity';
import { Transfer, TransferLine } from '../transfers/transfer.entity';
import { TransfersService } from '../transfers/transfers.service';
import { ReferenceService } from './reference.service';
import { SyncAction } from './sync-action.entity';
import { SyncService } from './sync.service';

const T = '00000000-0000-4000-8000-0000000000aa';
const LAG = '00000000-0000-4000-8000-0000000000b1';
const ABJ = '00000000-0000-4000-8000-0000000000b2';
const SHP = '00000000-0000-4000-8000-0000000000c1';
const ada = { userId: '00000000-0000-4000-8000-000000000101', tenantId: T, email: 'ada@chifoods.com' }; // everything, all branches
const kunle = { userId: '00000000-0000-4000-8000-000000000102', tenantId: T, email: 'kunle@chifoods.com' }; // Abuja receiving only
let n = 0;
const key = () => `device-key-${String(++n).padStart(4, '0')}`;
const at = '2026-12-22T23:30:00Z'; // 00:30 on 23 Dec in Lagos

describe('Offline sync (real database)', () => {
  let db: DataSource, sync: SyncService, reference: ReferenceService, transfers: TransfersService;
  let indomie: Product, lagos: Location, abuja: Location;
  let gate = false;
  const shipments = { ready: jest.fn(), inTransit: jest.fn(), fail: jest.fn(), deliver: jest.fn() };
  const pod = { linkForSync: jest.fn(), receive: jest.fn(), confirmLoading: jest.fn() };
  const scopes: Record<string, Record<string, 'all' | string[]>> = {
    [ada.userId]: Object.fromEntries(['inventory.receive', 'inventory.adjust', 'inventory.view', 'transfers.dispatch', 'transfers.receive', 'transfers.view', 'shipments.dispatch', 'shipments.deliver', 'shipments.view'].map((p) => [p, 'all'])),
    [kunle.userId]: { 'inventory.receive': [ABJ], 'inventory.view': [ABJ], 'transfers.view': [ABJ] },
  };
  const access = {
    getAccess: async (_t: string, id: string) => new Map(Object.entries(scopes[id])),
    requireScope: async (u: { userId: string }, p: string) => {
      const s = scopes[u.userId][p];
      if (!s) throw AccessErrors.permissionDenied(p);
      return s;
    },
  };
  const onHand = async (l: Location) => (await db.getRepository(StockBalance).find({ where: { tenantId: T, productId: indomie.id, locationId: l.id } })).reduce((t, b) => t + b.onHand, 0);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_sync', [SyncAction, DeliveryLink, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine, AdjustmentReason, Transfer, TransferLine, Shipment, ShipmentLine, ShipmentReason, Batch, StockMovement, StockBalance, Product, ProductCategory, Unit, Location, TenantSequence]);
    const audit = { record: jest.fn() } as unknown as AuditService;
    const products = {
      get: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      assertActiveProduct: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      findUnit: async (_t: string, code: string) => ({ code, allowsDecimals: false }),
    };
    const locations = {
      get: async (_t: string, id: string, scope: 'all' | string[] = 'all') => {
        const l = await db.getRepository(Location).findOneByOrFail({ id });
        if (scope !== 'all' && !scope.includes(l.branchId)) throw new NotFoundException({ code: 'LOCATION_NOT_FOUND', message: 'Location not found.' });
        return l;
      },
      assertActiveLocation: async (t: string, id: string, scope: 'all' | string[] = 'all') => locations.get(t, id, scope),
    };
    const settings = {
      isModuleEnabled: async () => true,
      getOrganisation: async () => ({ timezone: 'Africa/Lagos' }),
      assertCountsGoThroughApproval: async () => undefined,
      assertNoCheckRequired: async () => {
        if (gate) throw new ConflictException({ code: 'CHECK_REQUIRED', message: 'This step needs a maker and a checker.' });
      },
    };
    const sequences = new SequencesService(db);
    const stock = new StockService(products as any, db.getRepository(Batch), audit);
    const queries = new StockQueriesService(db, db.getRepository(StockMovement), db.getRepository(Batch), locations as any, products as any);
    const receipts = new ReceiptsService(db, db.getRepository(GoodsReceipt), db.getRepository(GoodsReceiptLine), stock, locations as any, { assertActiveSupplier: async () => ({}) } as any, sequences, audit);
    const adjustments = new AdjustmentsService(db, db.getRepository(StockAdjustment), db.getRepository(StockAdjustmentLine), db.getRepository(AdjustmentReason), stock, locations as any, products as any, sequences, audit);
    transfers = new TransfersService(db, db.getRepository(Transfer), db.getRepository(TransferLine), stock, queries, locations as any, products as any, sequences, audit);
    sync = new SyncService(db.getRepository(SyncAction), access as any, settings as any, receipts, adjustments, transfers, shipments as any, pod as any, audit);
    reference = new ReferenceService(db, access as any);

    indomie = await db.getRepository(Product).save({ tenantId: T, sku: 'IND-40', name: 'Indomie Chicken 40-pack', unitCode: 'CTN' });
    lagos = await db.getRepository(Location).save({ tenantId: T, branchId: LAG, code: 'LAG-WH1', name: 'Lagos Main Warehouse', type: 'warehouse' as any, status: LocationStatus.ACTIVE });
    abuja = await db.getRepository(Location).save({ tenantId: T, branchId: ABJ, code: 'ABJ-STORE', name: 'Abuja Store', type: 'store' as any, status: LocationStatus.ACTIVE });
  });

  afterAll(async () => db?.destroy());

  it('a receipt created and posted offline: applied once, dated the day it happened; a retry changes nothing', async () => {
    const k1 = key(), k2 = key();
    const first = await sync.syncUser(ada, 'tab-lagos-01', [
      { key: k1, type: 'goods_receipt.create', happenedAt: at, payload: { locationId: lagos.id, reference: 'DN-4471', lines: [{ productId: indomie.id, quantity: 100 }] } },
    ]);
    expect(first.results[0]).toMatchObject({ status: 'applied', result: { record: 'goods_receipt', status: 'draft' } });
    const receiptId = first.results[0].result!.id as string;
    expect((await db.getRepository(GoodsReceipt).findOneByOrFail({ id: receiptId })).receivedAt).toBe('2026-12-23'); // Lagos day, not UTC

    const post = { key: k2, type: 'goods_receipt.post', happenedAt: at, payload: { id: receiptId } };
    const posted = (await sync.syncUser(ada, 'tab-lagos-01', [post])).results[0];
    expect([posted.status, posted.error?.message]).toEqual(['applied', undefined]);
    expect(await onHand(lagos)).toBe(100);

    // The connection dropped before the reply arrived: the device sends both again.
    const again = await sync.syncUser(ada, 'tab-lagos-01', [{ key: k1, type: 'goods_receipt.create', happenedAt: at, payload: { locationId: lagos.id, lines: [{ productId: indomie.id, quantity: 100 }] } }, post]);
    expect(again.results.map((r) => [r.status, r.firstOutcome])).toEqual([['duplicate', 'applied'], ['duplicate', 'applied']]);
    expect(await db.getRepository(GoodsReceipt).count()).toBe(1);
    expect(await onHand(lagos)).toBe(100);
  });

  it('an offline adjustment that would make stock negative is rejected with the reason; the rest still apply, in order', async () => {
    const [reason] = await db.getRepository(AdjustmentReason).find({ where: { tenantId: T } }).then(async (r) => (r.length ? r : (await sync['adjustments'].listReasons(T))));
    const bad = key();
    const out = await sync.syncUser(ada, 'tab-lagos-01', [
      { key: key(), type: 'stock_adjustment.create', happenedAt: at, payload: { locationId: lagos.id, type: 'damage', reasonId: reason.id, lines: [{ productId: indomie.id, quantity: 30 }] } },
      { key: bad, type: 'stock_adjustment.create', happenedAt: at, payload: { locationId: lagos.id, type: 'loss', reasonId: reason.id, lines: [{ productId: indomie.id, quantity: 500 }] } },
      { key: key(), type: 'stock_adjustment.create', happenedAt: at, payload: { locationId: lagos.id, type: 'count', reasonId: reason.id, lines: [{ productId: indomie.id, countedQuantity: 65 }] } },
    ]);
    expect(out.results.map((r) => [r.status, r.error?.message])).toEqual([['applied', undefined], ['rejected', expect.any(String)], ['applied', undefined]]);
    expect(out.results[1].error).toMatchObject({ code: expect.stringMatching(/STOCK|NEGATIVE/) });
    expect(await onHand(lagos)).toBe(65); // 100 − 30, then counted 65; the 500 loss never touched stock

    const attention = await sync.attention({ tenantId: T, userId: ada.userId });
    expect(attention.map((a) => a.key)).toEqual([bad]);
    await sync.dismiss(ada, bad);
    expect(await sync.attention({ tenantId: T, userId: ada.userId })).toHaveLength(0);
  });

  it('permission, branch scope, payload and maker-checker rules are checked at sync time', async () => {
    const out = await sync.syncUser(kunle, 'phone-abj-01', [
      { key: key(), type: 'stock_adjustment.create', happenedAt: at, payload: { locationId: abuja.id, type: 'found', lines: [] } },
      { key: key(), type: 'goods_receipt.create', happenedAt: at, payload: { locationId: lagos.id, lines: [{ productId: indomie.id, quantity: 5 }] } },
      { key: key(), type: 'goods_receipt.create', happenedAt: at, payload: { locationId: abuja.id, lines: [{ productId: indomie.id, quantity: -5 }] } },
      { key: key(), type: 'goods_receipt.create', happenedAt: at, payload: { locationId: abuja.id, colour: 'red', lines: [{ productId: indomie.id, quantity: 5 }] } },
      { key: key(), type: 'goods_receipt.post', happenedAt: at, payload: {} },
    ]);
    expect(out.results.map((r) => r.error?.code)).toEqual(['PERMISSION_DENIED', 'LOCATION_NOT_FOUND', 'INVALID_PAYLOAD', 'INVALID_PAYLOAD', 'PAYLOAD_ID_REQUIRED']);
    expect(out.applied).toBe(0);

    const t = await transfers.create(ada, { sourceLocationId: lagos.id, destinationLocationId: abuja.id, lines: [{ productId: indomie.id, quantity: 10 }] });
    await transfers.confirm(ada, t.id);
    gate = true;
    const gated = await sync.syncUser(ada, 'tab-lagos-01', [{ key: key(), type: 'transfer.dispatch', happenedAt: at, payload: { id: t.id, lines: [{ lineId: t.lines[0].id, quantity: 10 }] } }]);
    expect(gated.results[0].error).toMatchObject({ code: 'CHECK_REQUIRED' });
    gate = false;
    const ok = await sync.syncUser(ada, 'tab-lagos-01', [{ key: key(), type: 'transfer.dispatch', happenedAt: at, payload: { id: t.id, lines: [{ lineId: t.lines[0].id, quantity: 10 }] } }]);
    expect(ok.results[0]).toMatchObject({ status: 'applied', result: { record: 'transfer', status: 'dispatched' } });
  });

  it('a server fault is not stored: the same key can be retried; a key from someone else is refused', async () => {
    const k = key();
    shipments.ready.mockRejectedValueOnce(new Error('connection reset'));
    const fault = await sync.syncUser(ada, 'tab', [{ key: k, type: 'shipment.ready', happenedAt: at, payload: { id: SHP } }]);
    expect(fault.results[0]).toMatchObject({ status: 'error', error: { code: 'TRY_AGAIN' } });
    shipments.ready.mockResolvedValueOnce({ id: SHP, number: 'SHP-00001', status: 'ready' });
    expect((await sync.syncUser(ada, 'tab', [{ key: k, type: 'shipment.ready', happenedAt: at, payload: { id: SHP } }])).results[0]).toMatchObject({ status: 'applied', result: { number: 'SHP-00001' } });
    expect((await sync.syncUser(kunle, 'phone', [{ key: k, type: 'shipment.ready', happenedAt: at, payload: { id: SHP } }])).results[0].error).toMatchObject({ code: 'KEY_ALREADY_USED' });
  });

  it('delivery links: a code that expired before sync is rejected; a repeat after the link was used gets the stored outcome', async () => {
    pod.linkForSync.mockResolvedValue({ id: '00000000-0000-4000-8000-0000000000d1', tenantId: T });
    const lines = [{ lineId: '00000000-0000-4000-8000-0000000000e1', quantity: 6 }];
    pod.receive.mockRejectedValueOnce(new ConflictException({ code: 'CODE_EXPIRED', message: 'The code has expired. Ask for a new one.' }));
    const late = await sync.syncLink('tok', 'driver-phone', [{ key: key(), type: 'delivery_link.receive', happenedAt: at, payload: { receiverName: 'Bisi Adeyemi', code: '123456', lines } }]);
    expect(late.results[0]).toMatchObject({ status: 'rejected', error: { code: 'CODE_EXPIRED' } });

    const k = key();
    pod.receive.mockResolvedValueOnce({ delivered: true, shipment: { id: SHP, number: 'SHP-00001', status: 'delivered' } });
    const signed = { key: k, type: 'delivery_link.receive', happenedAt: at, payload: { receiverName: 'Bisi Adeyemi', signature: 'data:image/png;base64,iVBORw0KGgo=', lines } };
    expect((await sync.syncLink('tok', 'driver-phone', [signed])).results[0]).toMatchObject({ status: 'applied', result: { status: 'delivered' } });
    expect((await sync.syncLink('tok', 'driver-phone', [signed])).results[0]).toMatchObject({ status: 'duplicate', firstOutcome: 'applied' });
    expect(pod.receive).toHaveBeenCalledTimes(2); // never a third time
    expect((await sync.syncLink('tok', 'x', [{ key: key(), type: 'goods_receipt.create', happenedAt: at, payload: {} }])).results[0].error).toMatchObject({ code: 'WRONG_ACTION_FOR_SENDER' });
    expect(await sync.attentionForLink('tok')).toHaveLength(2);
  });

  it('the office sees link actions of shipments it manages, with names and without codes; others do not', async () => {
    const shipment = await db.getRepository(Shipment).save({ tenantId: T, number: 'SHP-00009', sourceType: 'order', branchId: LAG, createdBy: ada.userId } as any);
    const line = await db.getRepository(ShipmentLine).save({ tenantId: T, shipmentId: shipment.id, lineNumber: 1, productId: indomie.id, quantityPlanned: 8, sourceLocationId: lagos.id } as any);
    const link = await db.getRepository(DeliveryLink).save({ tenantId: T, shipmentId: shipment.id, role: LinkRole.DRIVER, tokenHash: 'h9', expiresAt: new Date(Date.now() + 1e6) });
    pod.linkForSync.mockResolvedValue({ id: link.id, tenantId: T });
    pod.receive.mockRejectedValueOnce(new ConflictException({ code: 'CODE_EXPIRED', message: 'The code has expired. Ask for a new one.' }));
    const k = key();
    await sync.syncLink('tok9', 'phone', [{ key: k, type: 'delivery_link.receive', happenedAt: at, payload: { receiverName: 'Bisi Adeyemi', code: '482913', lines: [{ lineId: line.id, quantity: 6, reason: '2 crushed' }] } }]);

    const mine = (await sync.officeAttention(ada)).find((a) => a.key === k)!;
    expect(mine).toMatchObject({ sentBy: 'driver', reason: 'The code has expired. Ask for a new one.', record: { id: shipment.id, number: 'SHP-00009' }, receiverName: 'Bisi Adeyemi', lines: [{ product: 'Indomie Chicken 40-pack', unit: 'CTN', quantity: 6, reason: '2 crushed' }] });
    expect(JSON.stringify(mine)).not.toContain('482913');

    // Kunle has no shipments permission, then manages Abuja only: this one is Lagos.
    expect((await sync.officeAttention(kunle)).every((a) => a.sentBy === 'me')).toBe(true); // includes payloads that made no sense
    scopes[kunle.userId]['shipments.deliver'] = [ABJ];
    expect((await sync.officeAttention(kunle)).some((a) => a.key === k)).toBe(false);
    await expect(sync.dismiss(kunle, k)).rejects.toMatchObject({ response: { code: 'NOTHING_TO_DISMISS' } });
    scopes[kunle.userId]['shipments.deliver'] = [LAG];
    expect((await sync.officeAttention(kunle)).some((a) => a.key === k)).toBe(true);
    delete scopes[kunle.userId]['shipments.deliver'];

    // A colleague's own rejected action stays theirs.
    expect((await sync.officeAttention(ada)).every((a) => a.sentBy !== 'me' || a.type !== 'goods_receipt.post')).toBe(true);
    await sync.dismiss(ada, k);
    expect((await sync.officeAttention(ada)).some((a) => a.key === k)).toBe(false);
  });

  it('reference data stays inside the user’s branches; sections without permission are left out', async () => {
    const all = await reference.get(ada as any);
    expect(all.locations!.map((l: any) => l.code).sort()).toEqual(['ABJ-STORE', 'LAG-WH1']);
    expect(all.openTransfers).toHaveLength(1);
    const abj = await reference.get(kunle as any);
    expect(abj.locations!.map((l: any) => l.code)).toEqual(['ABJ-STORE']);
    expect(abj.openShipments).toBeNull(); // no shipments permission
    expect(abj.products!.length).toBe(1);
    const later = await reference.get(ada as any, new Date(Date.now() + 60_000).toISOString());
    expect(later.products).toHaveLength(0); // nothing changed since then
  });
});
