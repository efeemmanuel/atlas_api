/**
 * Transfer tests against a real Postgres database (separate atlas_test_transfers database,
 * emptied on every run; see common/testing/test-db.ts). Your `atlas` database is never touched.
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
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { Transfer, TransferLine } from './transfer.entity';
import { TransfersService } from './transfers.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const ada = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@chifoods.com' };
const LAG = '00000000-0000-4000-8000-0000000000b1';
const ABJ = '00000000-0000-4000-8000-0000000000b2';

async function expectError(p: Promise<unknown>, code: string, message?: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code, ...(message && { message }) });
}

describe('Transfers (real database)', () => {
  let db: DataSource, stock: StockService, queries: StockQueriesService, transfers: TransfersService;
  let indomie: Product, rice: Product, lagos: Location, abuja: Location, b1: Batch, b2: Batch;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_transfers', [Transfer, TransferLine, Batch, StockMovement, StockBalance, Product, ProductCategory, Unit, Location, TenantSequence]);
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
    stock = new StockService(products as any, db.getRepository(Batch), audit);
    queries = new StockQueriesService(db, db.getRepository(StockMovement), db.getRepository(Batch), locations as any, products as any);
    transfers = new TransfersService(stock, locations as any, products as any, new SequencesService(db));

    indomie = await db.getRepository(Product).save({ tenantId: T, sku: 'IND-40', name: 'Indomie 40x70g', unitCode: 'CTN', isBatchTracked: true, hasExpiry: true });
    rice = await db.getRepository(Product).save({ tenantId: T, sku: 'RICE-50', name: 'Rice 50kg', unitCode: 'BAG', isBatchTracked: false, hasExpiry: false });
    lagos = await db.getRepository(Location).save({ tenantId: T, branchId: LAG, code: 'LAG-WH1', name: 'Lagos Main Warehouse', type: 'warehouse' as any, status: LocationStatus.ACTIVE });
    abuja = await db.getRepository(Location).save({ tenantId: T, branchId: ABJ, code: 'ABJ-STORE', name: 'Abuja Store', type: 'store' as any, status: LocationStatus.ACTIVE });
    b1 = await db.getRepository(Batch).save({ tenantId: T, productId: indomie.id, batchNumber: 'B1', expiresAt: '2027-03-31' });
    b2 = await db.getRepository(Batch).save({ tenantId: T, productId: indomie.id, batchNumber: 'B2', expiresAt: '2027-09-30' });

    // Opening stock: Lagos has 100 rice, 60 Indomie in B1, 40 in B2.
    await db.transaction((m) =>
      stock.apply(m, ada, [
        { productId: rice.id, locationId: lagos.id, batchId: null, quantity: 100, type: MovementType.OPENING, sourceType: 'test', sourceId: ada.userId },
        { productId: indomie.id, locationId: lagos.id, batchId: b1.id, quantity: 60, type: MovementType.OPENING, sourceType: 'test', sourceId: ada.userId },
        { productId: indomie.id, locationId: lagos.id, batchId: b2.id, quantity: 40, type: MovementType.OPENING, sourceType: 'test', sourceId: ada.userId },
      ]),
    );
  });

  afterAll(async () => db?.destroy());

  const balance = async (product: Product, location: Location) => {
    const rows = await db.getRepository(StockBalance).find({ where: { tenantId: T, productId: product.id, locationId: location.id } });
    return { onHand: rows.reduce((t, r) => t + r.onHand, 0), reserved: rows.reduce((t, r) => t + r.reserved, 0) };
  };
  const send = (quantity: number, product = indomie, batchId: string | null = b1.id, to = abuja) =>
    db.transaction((m) => transfers.sendNow(m, ada, { sourceLocationId: lagos.id, destinationLocationId: to.id, lines: [{ productId: product.id, batchId: batchId ?? undefined, quantity }] }));
  const receive = (id: string, given: { lineId: string; quantity: number; shortfallReason?: string }[] = []) => db.transaction((m) => transfers.receiveIn(m, ada, id, given));
  const lineOf = (transferId: string) => db.getRepository(TransferLine).findOneByOrFail({ transferId });

  it('refuses the same warehouse, a missing or needless batch, and more than there is; then nothing moves', async () => {
    await expectError(send(1, rice, null, lagos), 'TRANSFER_SAME_LOCATION');
    await expectError(db.transaction((m) => transfers.sendNow(m, ada, { sourceLocationId: lagos.id, destinationLocationId: abuja.id, lines: [{ productId: indomie.id, quantity: 5 }] })), 'BATCH_REQUIRED');
    await expectError(send(1, rice, b1.id), 'BATCH_NOT_TRACKED');
    await expectError(send(61), 'STOCK_INSUFFICIENT');
    expect(await balance(indomie, lagos)).toEqual({ onHand: 100, reserved: 0 });
    expect(await db.getRepository(Transfer).count()).toBe(0);
  });

  it('goods promised to an order can not leave this way', async () => {
    const held = [{ productId: indomie.id, locationId: lagos.id, batchId: b1.id, quantity: 60 }];
    await db.transaction((m) => stock.reserve(m, ada, held));
    await expectError(send(10), 'STOCK_INSUFFICIENT', 'Only 0 CTN of Indomie 40x70g available at Lagos Main Warehouse. You need 10.');
    await db.transaction((m) => stock.release(m, ada, held));
  });

  it('send 60, receive 55: source -60, destination +55, loss 5', async () => {
    const id = await send(60);
    expect(await db.getRepository(Transfer).findOneByOrFail({ id })).toMatchObject({ status: 'dispatched', number: expect.stringMatching(/^TRF-/) });
    expect(await balance(indomie, lagos)).toEqual({ onHand: 40, reserved: 0 });

    const lineId = (await lineOf(id)).id;
    await expectError(receive(id, [{ lineId, quantity: 65 }]), 'RECEIVE_EXCEEDS_DISPATCHED');
    await expectError(receive(id, [{ lineId, quantity: 55 }]), 'SHORTFALL_REASON_REQUIRED', 'Line 1: received 55 of 60. Give a reason for the 5 missing.');
    await receive(id, [{ lineId, quantity: 55, shortfallReason: '5 crushed' }]);
    expect(await lineOf(id)).toMatchObject({ quantityReceived: 55, shortfallReason: '5 crushed' });
    expect(await balance(indomie, abuja)).toEqual({ onHand: 55, reserved: 0 });

    const moves = await db.getRepository(StockMovement).find({ where: { sourceId: id }, order: { createdAt: 'ASC' } });
    expect(moves.map((m) => [m.type, m.quantity])).toEqual([['transfer_out', -60], ['transfer_in', 60], ['transit_loss', -5]]);
  });

  it('a double-clicked receive is applied once', async () => {
    const id = await send(10, rice, null);
    const results = await Promise.allSettled([receive(id), receive(id)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as any).reason.getResponse().code).toBe('TRANSFER_INVALID_STATUS');
    expect(await balance(rice, abuja)).toEqual({ onHand: 10, reserved: 0 });
  });

  it('keeps every balance equal to its ledger', async () => {
    expect(await queries.verify(T)).toMatchObject({ ok: true, problems: [] });
  });
});
