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
    transfers = new TransfersService(db, db.getRepository(Transfer), db.getRepository(TransferLine), stock, queries, locations as any, products as any, new SequencesService(db), audit);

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
  const newTransfer = (quantity: number, extra: object = {}) =>
    transfers.create(ada, { sourceLocationId: lagos.id, destinationLocationId: abuja.id, lines: [{ productId: indomie.id, batchId: b1.id, quantity, ...extra }] });

  it('refuses the same location, and needs a batch and first-expiry reason at confirm', async () => {
    await expectError(transfers.create(ada, { sourceLocationId: lagos.id, destinationLocationId: lagos.id, lines: [{ productId: rice.id, quantity: 1 }] }), 'TRANSFER_SAME_LOCATION');
    const noBatch = await transfers.create(ada, { sourceLocationId: lagos.id, destinationLocationId: abuja.id, lines: [{ productId: indomie.id, quantity: 5 }] });
    await expectError(transfers.confirm(ada, noBatch.id), 'BATCH_REQUIRED');
    const later = await newTransfer(5, { batchId: b2.id });
    await expectError(transfers.confirm(ada, later.id), 'BATCH_OVERRIDE_REASON_REQUIRED', 'Indomie 40x70g: batch B1 expires first. Give a reason for choosing a different batch.');
    await transfers.update(ada, later.id, { lines: [{ productId: indomie.id, batchId: b2.id, quantity: 5, batchOverrideReason: 'Abuja asked for the newer stock' }] });
    expect((await transfers.confirm(ada, later.id)).status).toBe('confirmed');
    await expectError(transfers.update(ada, later.id, { note: 'x' }), 'TRANSFER_NOT_DRAFT');
    await transfers.cancel(ada, later.id, 'Test');
    expect(await balance(indomie, lagos)).toEqual({ onHand: 100, reserved: 0 });
  });

  it('confirm reserves; a second transfer for the same stock is refused; cancel releases', async () => {
    const first = await newTransfer(60);
    await transfers.confirm(ada, first.id);
    expect(await balance(indomie, lagos)).toEqual({ onHand: 100, reserved: 60 });

    const second = await newTransfer(10);
    await expectError(transfers.confirm(ada, second.id), 'STOCK_INSUFFICIENT', 'Only 0 CTN of Indomie 40x70g available at Lagos Main Warehouse. You need 10.');
    await expectError(transfers.cancel(ada, first.id, undefined), 'CANCEL_REASON_REQUIRED');
    await transfers.cancel(ada, first.id, 'Plans changed');
    expect(await balance(indomie, lagos)).toEqual({ onHand: 100, reserved: 0 });
    expect((await transfers.confirm(ada, second.id)).status).toBe('confirmed');
    await transfers.cancel(ada, second.id, 'Test');
  });

  it('confirm 60, dispatch 60, receive 55: source -60, destination +55, loss 5, nothing in transit', async () => {
    const t = await newTransfer(60);
    expect(t.lines[0].batchNumber).toBe(b1.batchNumber);
    await transfers.confirm(ada, t.id);
    await expectError(transfers.dispatch(ada, t.id, { lines: [{ lineId: t.lines[0].id, quantity: 70 }] }), 'DISPATCH_EXCEEDS_REQUESTED', 'Line 1: dispatching 70, but only 60 was requested.');
    const sent = await transfers.dispatch(ada, t.id, {});
    expect(sent).toMatchObject({ status: 'dispatched', inTransit: 60 });
    expect(await balance(indomie, lagos)).toEqual({ onHand: 40, reserved: 0 });
    await expectError(transfers.cancel(ada, t.id, 'Too late'), 'TRANSFER_INVALID_STATUS', `${t.number} is dispatched and can't be cancelled. The destination must receive it.`);

    const lineId = t.lines[0].id;
    await expectError(transfers.receive(ada, t.id, { lines: [{ lineId, quantity: 65 }] }, 'all', 'all'), 'RECEIVE_EXCEEDS_DISPATCHED');
    await expectError(transfers.receive(ada, t.id, { lines: [{ lineId, quantity: 55 }] }, 'all', 'all'), 'SHORTFALL_REASON_REQUIRED', 'Line 1: received 55 of 60. Give a reason for the 5 missing.');
    const got = await transfers.receive(ada, t.id, { lines: [{ lineId, quantity: 55, shortfallReason: '5 crushed' }] }, 'all', 'all');
    expect(got).toMatchObject({ status: 'received', inTransit: 0 });
    expect(await balance(indomie, abuja)).toEqual({ onHand: 55, reserved: 0 });

    const moves = await db.getRepository(StockMovement).find({ where: { sourceId: t.id }, order: { createdAt: 'ASC' } });
    expect(moves.map((m) => [m.type, m.quantity])).toEqual([['transfer_out', -60], ['transfer_in', 60], ['transit_loss', -5]]);
  });

  it('dispatching less releases the rest of the reservation', async () => {
    const t = await transfers.create(ada, { sourceLocationId: lagos.id, destinationLocationId: abuja.id, lines: [{ productId: rice.id, quantity: 30 }] });
    await transfers.confirm(ada, t.id);
    await transfers.dispatch(ada, t.id, { lines: [{ lineId: t.lines[0].id, quantity: 20 }] });
    expect(await balance(rice, lagos)).toEqual({ onHand: 80, reserved: 0 });
    await transfers.receive(ada, t.id, {}, 'all', 'all');
    expect(await balance(rice, abuja)).toEqual({ onHand: 20, reserved: 0 });
  });

  it('a Lagos-only user can dispatch from Lagos but cannot receive into Abuja', async () => {
    const t = await transfers.create(ada, { sourceLocationId: lagos.id, destinationLocationId: abuja.id, lines: [{ productId: rice.id, quantity: 10 }] }, [LAG]);
    await transfers.confirm(ada, t.id, [LAG]);
    await transfers.dispatch(ada, t.id, {}, [LAG]);
    await expectError(transfers.receive(ada, t.id, {}, [LAG], [LAG]), 'NOT_DESTINATION_SCOPE', "You can't receive into Abuja Store.");
    // Abuja-only user sees it as incoming and can't dispatch Lagos stock.
    expect((await transfers.list(T, { page: 1, limit: 50, direction: 'incoming' }, [ABJ])).data.map((x) => x.id)).toContain(t.id);
    expect((await transfers.list(T, { page: 1, limit: 50, direction: 'outgoing' }, [ABJ])).data.map((x) => x.id)).not.toContain(t.id);
  });

  it('a double-clicked receive is applied once', async () => {
    const t = (await transfers.list(T, { page: 1, limit: 50, status: 'dispatched' as any })).data[0];
    const before = await balance(rice, abuja);
    const results = await Promise.allSettled([transfers.receive(ada, t.id, {}, [ABJ], [ABJ]), transfers.receive(ada, t.id, {}, [ABJ], [ABJ])]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as any).reason.getResponse().code).toBe('TRANSFER_INVALID_STATUS');
    expect((await balance(rice, abuja)).onHand).toBe(before.onHand + 10);
  });

  it('keeps every balance equal to its ledger', async () => {
    expect(await queries.verify(T)).toMatchObject({ ok: true, problems: [] });
  });
});
