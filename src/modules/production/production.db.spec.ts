/**
 * Production tests against a real Postgres database (separate atlas_test_production database,
 * emptied on every run; see common/testing/test-db.ts). Your `atlas` database is never touched.
 */
import { NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { Batch, MovementType, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { StockService } from '../inventory/stock.service';
import { Location, LocationStatus } from '../locations/entities/location.entity';
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { ProductionReceipt } from './production-receipt.entity';
import { ProductionService } from './production.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const ada = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@chifoods.com' };
const IKEJA = '00000000-0000-4000-8000-0000000000b1';
const LAGOS = '00000000-0000-4000-8000-0000000000b2';

async function expectError(p: Promise<unknown>, code: string, message?: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code, ...(message && { message }) });
}

describe('Production (real database)', () => {
  let db: DataSource, stock: StockService, production: ProductionService;
  let juice: Product, factory: Location;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_production', [ProductionReceipt, Batch, StockMovement, StockBalance, Product, ProductCategory, Unit, Location, TenantSequence]);
    const audit = { record: jest.fn() } as unknown as AuditService;
    const products = {
      assertActiveProduct: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      findUnit: async (_t: string, code: string) => ({ code, allowsDecimals: false }),
    };
    const locations = {
      assertActiveLocation: async (_t: string, id: string, scope: 'all' | string[] = 'all') => {
        const l = await db.getRepository(Location).findOneByOrFail({ id });
        if (scope !== 'all' && !scope.includes(l.branchId)) throw new NotFoundException({ code: 'LOCATION_NOT_FOUND' });
        return l;
      },
    };
    stock = new StockService(products as any, db.getRepository(Batch), audit);
    production = new ProductionService(db, db.getRepository(ProductionReceipt), stock, locations as any, new SequencesService(db), audit, { plan: async () => null, noteDifference: async () => undefined } as any);

    juice = await db.getRepository(Product).save({ tenantId: T, sku: 'JUICE-1L', name: 'Orange Juice 1L', unitCode: 'CTN', isBatchTracked: true, hasExpiry: true });
    factory = await db.getRepository(Location).save({ tenantId: T, branchId: IKEJA, code: 'IKJ-FAC', name: 'Ikeja Factory', type: 'factory_floor' as any, status: LocationStatus.ACTIVE });
  });

  afterAll(async () => db?.destroy());

  const onHand = async () => (await db.getRepository(StockBalance).find({ where: { tenantId: T, locationId: factory.id } })).reduce((t, b) => t + b.onHand, 0);
  const make = (extra: object = {}) => production.create(ada, { locationId: factory.id, productId: juice.id, quantity: 500, batchNumber: 'J2312', expiresAt: '2027-06-30', shift: 'Night', ...extra });

  it('checks the date and batch rules', async () => {
    await expectError(make({ producedAt: '2099-01-01' }), 'PRODUCTION_DATE_IN_FUTURE');
    await expectError(make({ batchNumber: undefined }), 'BATCH_REQUIRED');
    await expectError(make({ expiresAt: undefined }), 'EXPIRY_REQUIRED');
  });

  it('recording 500 raises on-hand by 500; voiding lowers it and keeps both records', async () => {
    const r = await make();
    expect(r).toMatchObject({ number: 'PRD-00001', status: 'posted', batchNumber: 'J2312', shift: 'Night' });
    expect(await onHand()).toBe(500);

    await expectError(production.void(ada, r.id, undefined), 'VOID_REASON_REQUIRED');
    expect(await production.void(ada, r.id, 'Wrong product')).toMatchObject({ status: 'voided', voidReason: 'Wrong product' });
    expect(await onHand()).toBe(0);
    await expectError(production.void(ada, r.id, 'again'), 'PRODUCTION_ALREADY_VOIDED', 'PRD-00001 was already voided.');

    const moves = await db.getRepository(StockMovement).find({ where: { sourceId: r.id }, order: { createdAt: 'ASC' } });
    expect(moves.map((m) => [m.type, m.quantity])).toEqual([['production', 500], ['reversal', -500]]);
    expect((await production.list(T, { page: 1, limit: 10 })).total).toBe(1); // still visible
  });

  it('refuses voiding after the stock has left, and a different expiry for the same batch', async () => {
    const r = await make({ quantity: 300 });
    await db.transaction((m) => stock.apply(m, ada, [{ productId: juice.id, locationId: factory.id, batchId: r.batchId, quantity: -200, type: MovementType.ISSUE, sourceType: 'test', sourceId: ada.userId }]));
    await expectError(production.void(ada, r.id, 'mistake'), 'VOID_WOULD_GO_NEGATIVE', `Can't void ${r.number}: 200 of its units have already left Ikeja Factory.`);
    await expectError(make({ expiresAt: '2027-07-30' }), 'BATCH_DETAILS_MISMATCH');
  });

  it("hides a factory's records from users outside its branch", async () => {
    const r = await make({ quantity: 10 });
    await expectError(production.get(T, r.id, [LAGOS]), 'PRODUCTION_NOT_FOUND');
    expect((await production.list(T, { page: 1, limit: 10 }, [LAGOS])).total).toBe(0);
    await expectError(production.create(ada, { locationId: factory.id, productId: juice.id, quantity: 1, batchNumber: 'J2312', expiresAt: '2027-06-30' }, [LAGOS]), 'LOCATION_NOT_FOUND');
  });
});
