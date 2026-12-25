/**
 * Inventory tests against a real Postgres database, because row locking and transactions
 * can't be faked in memory.
 *
 * Uses a separate database, atlas_test (created if missing, emptied on every run; see common/testing/test-db.ts).
 * Your `atlas` database is never touched.
 */
import { NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { openTestDb } from '../../common/testing/test-db';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { Location, LocationStatus } from '../locations/entities/location.entity';
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { AdjustmentsService } from './adjustments.service';
import { AdjustmentReason, AdjustmentType, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine } from './entities/documents.entity';
import { Batch, StockBalance, StockMovement } from './entities/stock.entity';
import { ReceiptsService } from './receipts.service';
import { StockQueriesService } from './stock-queries.service';
import { StockService, today } from './stock.service';
import { MovementType } from './entities/stock.entity';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const ada = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@chifoods.com' };
const LAG_BRANCH = '00000000-0000-4000-8000-0000000000b1';
const ABJ_BRANCH = '00000000-0000-4000-8000-0000000000b2';

async function expectError(p: Promise<unknown>, code: string, message?: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code, ...(message && { message }) });
}

describe('Inventory (real database)', () => {
  let db: DataSource;
  let stock: StockService, queries: StockQueriesService, receipts: ReceiptsService, adjustments: AdjustmentsService;
  let indomie: Product, rice: Product, lagos: Location, abuja: Location;

  beforeAll(async () => {
    db = await openTestDb('atlas_test', [Batch, StockMovement, StockBalance, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine, AdjustmentReason, Product, ProductCategory, Unit, Location, TenantSequence]);

    const audit = { record: jest.fn() } as unknown as AuditService;
    const units: Record<string, boolean> = { CTN: false, KG: true };
    const products = {
      get: async (_t: string, id: string) => {
        const p = await db.getRepository(Product).findOne({ where: { id } });
        if (!p) throw new NotFoundException({ code: 'PRODUCT_NOT_FOUND' });
        return p;
      },
      assertActiveProduct: async (_t: string, id: string) => (await db.getRepository(Product).findOneByOrFail({ id })),
      findUnit: async (_t: string, code: string) => ({ code, allowsDecimals: units[code] }),
    };
    const locations = {
      get: async (_t: string, id: string, scope: 'all' | string[] = 'all') => {
        const l = await db.getRepository(Location).findOneByOrFail({ id });
        if (scope !== 'all' && !scope.includes(l.branchId)) throw new NotFoundException({ code: 'LOCATION_NOT_FOUND' });
        return l;
      },
      assertActiveLocation: async (t: string, id: string, scope: 'all' | string[] = 'all') => locations.get(t, id, scope),
    };
    const partners = { assertActiveSupplier: async () => ({}) };
    const sequences = new SequencesService(db);

    stock = new StockService(products as any, db.getRepository(Batch), audit);
    queries = new StockQueriesService(db, db.getRepository(StockMovement), db.getRepository(Batch), locations as any, products as any);
    receipts = new ReceiptsService(db, db.getRepository(GoodsReceipt), db.getRepository(GoodsReceiptLine), stock, locations as any, partners as any, sequences, audit);
    adjustments = new AdjustmentsService(db, db.getRepository(StockAdjustment), db.getRepository(StockAdjustmentLine), db.getRepository(AdjustmentReason), stock, locations as any, products as any, sequences, audit);

    const P = db.getRepository(Product);
    indomie = await P.save(P.create({ tenantId: T, sku: 'IND-40', name: 'Indomie 40x70g', unitCode: 'CTN', isBatchTracked: true, hasExpiry: true, reorderLevel: 20 }));
    rice = await P.save(P.create({ tenantId: T, sku: 'RICE-50', name: 'Rice 50kg', unitCode: 'KG', isBatchTracked: false, hasExpiry: false }));
    const L = db.getRepository(Location);
    lagos = await L.save(L.create({ tenantId: T, branchId: LAG_BRANCH, code: 'LAG-WH1', name: 'Lagos Main Warehouse', type: 'warehouse' as any, status: LocationStatus.ACTIVE }));
    abuja = await L.save(L.create({ tenantId: T, branchId: ABJ_BRANCH, code: 'ABJ-WH1', name: 'Abuja Warehouse', type: 'warehouse' as any, status: LocationStatus.ACTIVE }));
  });

  afterAll(async () => db?.destroy());

  const receive = async (location: Location, lines: any[]) => {
    const r = await receipts.create(ada, { locationId: location.id, lines });
    return receipts.post(ada, r.id);
  };
  const onHand = async (product: Product, location: Location, batchNumber?: string) => {
    const rows = (await queries.stock(T, { page: 1, limit: 200, productId: product.id, locationId: location.id, includeEmpty: true })).data;
    return rows.filter((r) => !batchNumber || r.batchNumber === batchNumber).reduce((t, r) => t + (r.onHand ?? 0), 0);
  };
  const reason = async (name: string) => (await adjustments.listReasons(T)).find((r) => r.name === name)!.id;

  it('checks batch rules on receipts', async () => {
    await expectError(receipts.create(ada, { locationId: lagos.id, lines: [{ productId: indomie.id, quantity: 10 }] }), 'BATCH_REQUIRED', 'Indomie 40x70g is batch-tracked. Enter a batch number.');
    await expectError(receipts.create(ada, { locationId: lagos.id, lines: [{ productId: indomie.id, quantity: 10, batchNumber: 'B1' }] }), 'EXPIRY_REQUIRED');
    await expectError(receipts.create(ada, { locationId: lagos.id, lines: [{ productId: indomie.id, quantity: 1.5, batchNumber: 'B1', expiresAt: '2027-06-30' }] }), 'QUANTITY_INVALID');
    await expectError(receipts.create(ada, { locationId: lagos.id, lines: [{ productId: rice.id, quantity: 5, batchNumber: 'X' }] }), 'BATCH_NOT_TRACKED');
  });

  it('posts a receipt once, refuses edits after, and refuses a batch with a different expiry', async () => {
    const r = await receipts.create(ada, { locationId: lagos.id, lines: [{ productId: indomie.id, quantity: 100, batchNumber: 'B2311', expiresAt: '2027-06-30' }, { productId: rice.id, quantity: 250.5 }] });
    expect(r).toMatchObject({ number: 'GRN-00001', status: 'draft' });
    expect(await onHand(indomie, lagos)).toBe(0);
    await receipts.post(ada, r.id);
    await expectError(receipts.post(ada, r.id), 'RECEIPT_NOT_DRAFT', 'GRN-00001 is already posted and can\'t be edited.');
    await expectError(receipts.update(ada, r.id, { note: 'x' }), 'RECEIPT_NOT_DRAFT');
    expect(await onHand(indomie, lagos)).toBe(100);
    expect(await onHand(rice, lagos)).toBe(250.5);

    const bad = await receipts.create(ada, { locationId: lagos.id, lines: [{ productId: indomie.id, quantity: 5, batchNumber: 'B2311', expiresAt: '2027-07-30' }] });
    await expectError(receipts.post(ada, bad.id), 'BATCH_DETAILS_MISMATCH', 'Batch B2311 already exists with expiry 30 Jun 2027, not 30 Jul 2027.');
  });

  it('one step in, one step to put it right, for whoever keeps no separate records', async () => {
    const r = await receipts.cameIn(ada, { locationId: lagos.id, lines: [{ productId: rice.id, quantity: 7 }] });
    expect(r.status).toBe('posted');
    const reasonId = await adjustments.usualReason(ada.tenantId, 'damage' as any);
    expect((await adjustments.listReasons(ada.tenantId)).find((x) => x.id === reasonId)?.name).toBe('Damaged');
    await adjustments.create(ada, { locationId: lagos.id, type: 'damage' as any, reasonId, lines: [{ productId: rice.id, quantity: 7 }] });
  });

  it('adjusts by count, damage and found, and never goes below zero', async () => {
    const batch = (await queries.listBatches(T, { page: 1, limit: 10, productId: indomie.id })).data.find((b) => b.batchNumber === 'B2311')!;
    await expectError(adjustments.create(ada, { locationId: lagos.id, type: AdjustmentType.DAMAGE, lines: [{ productId: indomie.id, batchId: batch.id, quantity: 1 }] }), 'ADJUSTMENT_REASON_REQUIRED');

    const count = await adjustments.create(ada, { locationId: lagos.id, type: AdjustmentType.COUNT, reasonId: await reason('Stock count'), lines: [{ productId: indomie.id, batchId: batch.id, countedQuantity: 96 }] });
    expect(count.lines[0]).toMatchObject({ countedQuantity: 96, quantityChange: -4 });
    await adjustments.create(ada, { locationId: lagos.id, type: AdjustmentType.FOUND, reasonId: await reason('Found'), lines: [{ productId: indomie.id, batchId: batch.id, quantity: 2 }] });
    expect(await onHand(indomie, lagos)).toBe(98);

    await expectError(
      adjustments.create(ada, { locationId: lagos.id, type: AdjustmentType.DAMAGE, reasonId: await reason('Damaged'), lines: [{ productId: indomie.id, batchId: batch.id, quantity: 99 }] }),
      'NEGATIVE_STOCK_NOT_ALLOWED',
      'This adjustment would take Indomie 40x70g below zero at Lagos Main Warehouse.',
    );
    expect(await onHand(indomie, lagos)).toBe(98); // nothing saved
  });

  it('refuses voiding a receipt whose stock has already left, and voids one that hasnt', async () => {
    const r = await receive(abuja, [{ productId: rice.id, quantity: 30 }]);
    await adjustments.create(ada, { locationId: abuja.id, type: AdjustmentType.LOSS, reasonId: await reason('Theft or loss'), lines: [{ productId: rice.id, quantity: 10 }] });
    await expectError(receipts.void(ada, r.id, 'wrong'), 'VOID_WOULD_GO_NEGATIVE', `Can't void ${r.number}: 10 of its units have already left the warehouse.`);

    const ok = await receive(abuja, [{ productId: rice.id, quantity: 5 }]);
    expect((await receipts.void(ada, ok.id, 'Typed twice')).status).toBe('voided');
    await expectError(receipts.void(ada, ok.id, undefined), 'RECEIPT_ALREADY_VOIDED');
    expect(await onHand(rice, abuja)).toBe(20);
  });

  it('gives each location one set of opening balances', async () => {
    const fresh = await db.getRepository(Location).save(db.getRepository(Location).create({ tenantId: T, branchId: LAG_BRANCH, code: 'LAG-STORE', name: 'Lagos Store', type: 'store' as any, status: LocationStatus.ACTIVE }));
    await adjustments.opening(ada, { locationId: fresh.id, lines: [{ productId: rice.id, quantity: 40 }] });
    await expectError(adjustments.opening(ada, { locationId: fresh.id, lines: [{ productId: rice.id, quantity: 1 }] }), 'OPENING_BALANCE_EXISTS', 'Lagos Store already has opening balances.');
  });

  it('20 parallel requests for the last 10 units: exactly 10 go out', async () => {
    const shelf = await db.getRepository(Location).save(db.getRepository(Location).create({ tenantId: T, branchId: LAG_BRANCH, code: 'RACE', name: 'Race Shelf', type: 'store' as any, status: LocationStatus.ACTIVE }));
    await receive(shelf, [{ productId: rice.id, quantity: 10 }]);
    const take = () =>
      db.transaction((m) => stock.apply(m, ada, [{ productId: rice.id, locationId: shelf.id, batchId: null, quantity: -1, type: MovementType.ISSUE, sourceType: 'test', sourceId: ada.userId }]));
    const results = await Promise.allSettled(Array.from({ length: 20 }, take));
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const refused = results.filter((r) => r.status === 'rejected').map((r: any) => r.reason.getResponse().code);
    expect(ok).toBe(10);
    expect(refused).toEqual(Array(10).fill('STOCK_INSUFFICIENT'));
    expect(await onHand(rice, shelf)).toBe(0);
  });

  it('suggests batches by first expiry, skipping expired and recalled ones', async () => {
    await receive(lagos, [
      { productId: indomie.id, quantity: 10, batchNumber: 'OLD', expiresAt: '2026-01-31' }, // expired
      { productId: indomie.id, quantity: 10, batchNumber: 'SOON', expiresAt: '2027-02-28' },
      { productId: indomie.id, quantity: 10, batchNumber: 'BAD', expiresAt: '2027-01-15' },
    ]);
    const bad = (await queries.listBatches(T, { page: 1, limit: 20, productId: indomie.id })).data.find((b) => b.batchNumber === 'BAD')!;
    await stock.recall(ada, bad.id, 'Supplier recall');
    await expectError(stock.recall(ada, bad.id, 'again'), 'BATCH_ALREADY_RECALLED');

    const s = await queries.suggestBatch(T, { productId: indomie.id, locationId: lagos.id, quantity: 30 });
    expect(s.suggestions.map((x) => [x.batchNumber, x.take])).toEqual([['SOON', 10], ['B2311', 20]]);
    expect(s.enough).toBe(true);

    const old = await db.getRepository(Batch).findOneByOrFail({ tenantId: T, batchNumber: 'OLD' });
    expect(() => stock.assertBatchUsable(old)).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'BATCH_EXPIRED' }) }));
    await expectError(receive(lagos, [{ productId: indomie.id, quantity: 1, batchNumber: 'BAD', expiresAt: '2027-01-15' }]), 'BATCH_RECALLED');
  });

  it('traces a batch in order and hides other branches', async () => {
    await receive(abuja, [{ productId: indomie.id, quantity: 5, batchNumber: 'SOON', expiresAt: '2027-02-28' }]);
    const soon = (await queries.listBatches(T, { page: 1, limit: 20, productId: indomie.id }, [LAG_BRANCH])).data.find((b) => b.batchNumber === 'SOON')!;
    expect(soon.onHand).toBe(10); // Abuja's 5 not counted for a Lagos-only user
    const trace = await queries.trace(T, soon.id, [LAG_BRANCH]);
    expect(trace.steps.map((s) => [s.type, s.quantity, s.locationName])).toEqual([
      ['receipt', 10, 'Lagos Main Warehouse'],
      ['receipt', 5, 'Another warehouse'],
    ]);
    expect((await queries.stock(T, { page: 1, limit: 200 }, [LAG_BRANCH])).data.every((r) => r.locationName !== 'Abuja Warehouse')).toBe(true);
  });

  it('flags low stock and keeps every balance equal to its ledger', async () => {
    const low = (await queries.stock(T, { page: 1, limit: 200, productId: indomie.id, lowStock: true })).data;
    expect(new Set(low.map((r) => r.locationName))).toEqual(new Set(['Abuja Warehouse'])); // 5 <= reorder level 20
    const check = await queries.verify(T);
    expect(check).toMatchObject({ ok: true, problems: [] });
    expect(check.checkedBalances).toBeGreaterThan(5);
    expect(today()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
