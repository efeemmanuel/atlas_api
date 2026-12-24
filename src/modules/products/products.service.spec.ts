/**
 * ProductsService and bulk product import tests, using small in-memory repositories.
 */
import { HttpException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { FindOperator } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { BulkJobStatus, BulkRowStatus } from '../../common/bulk/bulk-job.entity';
import { BulkJobsService } from '../../common/bulk/bulk-jobs.service';
import { BulkProductsService } from './bulk/bulk-products.service';
import { ProductStatus } from './entities/product.entity';
import { ProductsService } from './products.service';

function matches(row: any, where: any = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v instanceof FindOperator) {
      const val = String((v as any).value).replace(/\\/g, '').toLowerCase();
      if (v.type === 'ilike') {
        const cell = String(row[k] ?? '').toLowerCase();
        return val.startsWith('%') ? cell.includes(val.slice(1, -1)) : cell === val;
      }
      if (v.type === 'in') return (v as any).value.includes(row[k]);
      throw new Error(`unsupported operator ${v.type}`);
    }
    return row[k] === v;
  });
}

class FakeRepo {
  count = async ({ where }: any) => (await this.find({ where } as any)).length;
  rows: any[] = [];
  constructor(private readonly defaults: object = {}) {}
  create = (d: any) => ({ ...this.defaults, ...d });
  save = async (d: any) => {
    if (!d.id) { d.id = randomUUID(); this.rows.push(d); }
    return d;
  };
  insert = async (rows: any[]) => rows.forEach((r) => this.rows.push({ id: randomUUID(), errorCode: null, errorMessage: null, ...r }));
  find = async (o: any = {}) => this.filter(o.where).sort((a, b) => (a.rowNumber ?? 0) - (b.rowNumber ?? 0));
  findOne = async (o: any) => this.filter(o.where)[0] ?? null;
  exists = async (o: any) => this.filter(o.where).length > 0;
  findAndCount = async (o: any) => { const r = this.filter(o.where); return [r, r.length]; };
  update = async (where: any, patch: any) => { const hits = this.filter(where); hits.forEach((r) => Object.assign(r, patch)); return { affected: hits.length }; };
  delete = async (where: any) => { const hits = this.filter(where); this.rows = this.rows.filter((r) => !hits.includes(r)); };
  private filter(where: any) {
    const ors = Array.isArray(where) ? where : [where];
    return this.rows.filter((r) => ors.some((w) => matches(r, w)));
  }
}

async function expectError(p: Promise<unknown>, code: string) {
  const err = await p.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getResponse()).toMatchObject({ code });
}

const ada = { userId: 'u-ada', tenantId: 't-1', email: 'ada@chifoods.com' };
const kofi = { userId: 'u-kofi', tenantId: 't-2', email: 'kofi@haulage.com.gh' };
const indomie = { sku: 'IND-40', name: 'Indomie 40-pack', unitCode: 'CTN' };

describe('ProductsService', () => {
  let products: FakeRepo, categories: FakeRepo, units: FakeRepo;
  let service: ProductsService;

  beforeEach(() => {
    products = new FakeRepo({ status: ProductStatus.ACTIVE });
    categories = new FakeRepo({ isActive: true });
    units = new FakeRepo();
    service = new ProductsService(products as any, categories as any, units as any, { record: jest.fn() } as unknown as AuditService);
  });

  it('refuses a duplicate SKU in the same business but allows it in another', async () => {
    await service.create(ada, indomie);
    await expectError(service.create(ada, { ...indomie, name: 'Copy' }), 'SKU_TAKEN');
    await expect(service.create(kofi, indomie)).resolves.toMatchObject({ tenantId: 't-2', sku: 'IND-40' });
  });

  it('needs batch tracking for expiry, on create and on edit', async () => {
    await expectError(service.create(ada, { ...indomie, hasExpiry: true }), 'EXPIRY_NEEDS_BATCH');
    const p = await service.create(ada, { ...indomie, isBatchTracked: true, hasExpiry: true });
    await expectError(service.update(ada, p.id, { isBatchTracked: false }), 'EXPIRY_NEEDS_BATCH');
    await expect(service.update(ada, p.id, { isBatchTracked: false, hasExpiry: false })).resolves.toMatchObject({ isBatchTracked: false });
  });

  it('refuses an inactive product for new orders', async () => {
    const p = await service.create(ada, indomie);
    await expect(service.assertActiveProduct('t-1', p.id)).resolves.toBeTruthy();
    await service.deactivate(ada, p.id);
    await expectError(service.assertActiveProduct('t-1', p.id), 'PRODUCT_INACTIVE');
    await expectError(service.deactivate(ada, p.id), 'PRODUCT_ALREADY_INACTIVE');
  });

  it('checks units: standard ones always exist, own codes are unique', async () => {
    await expectError(service.create(ada, { ...indomie, unitCode: 'BAG50' }), 'UNIT_NOT_FOUND');
    await service.createUnit(ada, { code: 'BAG50', name: 'Bag (50kg)' });
    await expect(service.create(ada, { ...indomie, unitCode: 'BAG50' })).resolves.toBeTruthy();
    await expectError(service.createUnit(ada, { code: 'CTN', name: 'My carton' }), 'UNIT_CODE_TAKEN');
    expect((await service.listUnits('t-1')).map((u) => u.code)).toEqual(['CTN', 'PCS', 'KG', 'L', 'BAG50']);
    expect((await service.listUnits('t-2')).map((u) => u.code)).toEqual(['CTN', 'PCS', 'KG', 'L']);
  });

  it('changes and removes own units, but not standard ones or ones in use', async () => {
    await service.createUnit(ada, { code: 'BAG', name: 'Bga', allowsDecimals: true });
    expect(await service.updateUnit(ada, 'bag', { name: 'Bag' })).toMatchObject({ code: 'BAG', name: 'Bag', allowsDecimals: true });
    await expectError(service.updateUnit(kofi, 'BAG', { name: 'X' }), 'UNIT_NOT_FOUND'); // another business
    await expectError(service.updateUnit(ada, 'CTN', { name: 'X' }), 'UNIT_STANDARD');
    await expectError(service.removeUnit(ada, 'CTN'), 'UNIT_STANDARD');
    await service.create(ada, { ...indomie, unitCode: 'BAG' });
    await expectError(service.updateUnit(ada, 'BAG', { allowsDecimals: false }), 'UNIT_IN_USE');
    await expectError(service.removeUnit(ada, 'BAG'), 'UNIT_IN_USE');
    await service.createUnit(ada, { code: 'TIN', name: 'Tin' });
    await service.removeUnit(ada, 'TIN');
    expect((await service.listUnits('t-1')).map((u) => u.code)).toEqual(['CTN', 'PCS', 'KG', 'L', 'BAG']);
  });

  it('a category filter includes its sub-categories', async () => {
    const food = await service.createCategory(ada, { name: 'Food' });
    const noodles = await service.createCategory(ada, { name: 'Noodles', parentId: food.id });
    await service.create(ada, { ...indomie, categoryId: noodles.id });
    await service.create(ada, { sku: 'SOAP', name: 'Soap', unitCode: 'PCS' });
    expect((await service.list('t-1', { page: 1, limit: 20, categoryId: food.id } as any)).data.map((p) => p.sku)).toEqual(['IND-40']);
  });

  it("checks category names and won't put a category inside itself", async () => {
    const food = await service.createCategory(ada, { name: 'Food' });
    const noodles = await service.createCategory(ada, { name: 'Noodles', parentId: food.id });
    await expectError(service.createCategory(ada, { name: 'noodles' }), 'CATEGORY_NAME_TAKEN');
    await expectError(service.updateCategory(ada, food.id, { parentId: noodles.id }), 'CATEGORY_PARENT_INVALID');
    await expectError(service.updateCategory(ada, food.id, { parentId: food.id }), 'CATEGORY_PARENT_INVALID');
    await expectError(service.create(kofi, { ...indomie, categoryId: food.id }), 'CATEGORY_NOT_FOUND'); // another business
  });

  it("searches by name or SKU and can't see another business's products", async () => {
    const p = await service.create(ada, indomie);
    await service.create(ada, { sku: 'OIL-5L', name: 'Vegetable oil 5L', unitCode: 'PCS' });
    expect((await service.list('t-1', { search: 'ind', page: 1, limit: 20 })).data.map((x) => x.sku)).toEqual(['IND-40']);
    await expectError(service.get('t-2', p.id), 'PRODUCT_NOT_FOUND');
  });

  describe('bulk import', () => {
    let jobs: FakeRepo, rows: FakeRepo, bulk: BulkProductsService;
    const header = 'sku,name,description,category,unit,barcode,batch_tracked,has_expiry,reorder_level,weight_kg,volume_m3\n';
    const file = (text: string) => ({ originalname: 'products.csv', buffer: Buffer.from(header + text, 'utf8') });

    beforeEach(async () => {
      jobs = new FakeRepo({ status: BulkJobStatus.READY, successCount: 0, failedCount: 0 });
      rows = new FakeRepo();
      bulk = new BulkProductsService(new BulkJobsService(jobs as any, rows as any, { record: jest.fn() } as unknown as AuditService, { add: jest.fn() } as any), service);
      await service.createCategory(ada, { name: 'Noodles' });
      await service.create(ada, indomie);
    });

    it('a file of 500 with 5 bad rows creates 495 and reports the 5', async () => {
      const bad: Record<number, string> = {
        10: 'P-10,,,,CTN,,,,,,',                 // no name
        20: 'P-20,Twenty,,Drinks,CTN,,,,,,',    // unknown category
        30: 'P-30,Thirty,,,BOX,,,,,,',          // unknown unit
        40: 'P-40,Forty,,,CTN,,no,yes,,,',       // expiry without batch
        50: 'IND-40,Clash,,,CTN,,,,,,',          // SKU already exists
      };
      const lines = Array.from({ length: 500 }, (_, i) => bad[i] ?? `P-${i},Product ${i},,noodles,ctn,,yes,yes,10,1.5,`);
      const job = await bulk.upload(ada, file(lines.join('\n')));
      expect(job).toMatchObject({ totalRows: 500, validRows: 495 });
      const invalid = await bulk.listRows('t-1', job.id, BulkRowStatus.INVALID);
      expect(invalid.map((r) => [r.rowNumber, r.errorCode])).toEqual([
        [12, 'ROW_INVALID'], [22, 'CATEGORY_NOT_FOUND'], [32, 'UNIT_NOT_FOUND'], [42, 'EXPIRY_NEEDS_BATCH'], [52, 'SKU_TAKEN'],
      ]);

      await jobs.update({ id: job.id }, { status: BulkJobStatus.RUNNING });
      await bulk.run(ada, job);
      expect(await bulk.get('t-1', job.id)).toMatchObject({ status: BulkJobStatus.COMPLETED, successCount: 495, failedCount: 0 });
      expect(await service.findBySku('t-1', 'P-1')).toMatchObject({ unitCode: 'CTN', isBatchTracked: true, reorderLevel: 10, weightKg: 1.5 });
    });

    it('flags a duplicate SKU in the file and bad yes/no or number values', async () => {
      const job = await bulk.upload(ada, file('A-1,One,,,CTN,,,,,,\na-1,Again,,,CTN,,,,,,\nA-2,Two,,,CTN,,maybe,,,,\nA-3,Three,,,CTN,,,,lots,,'));
      const invalid = await bulk.listRows('t-1', job.id, BulkRowStatus.INVALID);
      expect(invalid.map((r) => r.errorCode)).toEqual(['ROW_DUPLICATE_IN_FILE', 'ROW_YES_NO_INVALID', 'ROW_NUMBER_INVALID']);
    });

    it("an employees job can't be opened as a products job", async () => {
      jobs.rows.push({ id: 'emp-job', tenantId: 't-1', type: 'employees', status: BulkJobStatus.READY });
      await expectError(bulk.get('t-1', 'emp-job'), 'BULK_JOB_NOT_FOUND');
    });
  });
});
