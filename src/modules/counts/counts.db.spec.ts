/** Stock counts against a real Postgres database (atlas_test_counts): real stock ledger, real roles, real line managers. */
import { NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { FileFormatParam } from '../../common/bulk/bulk-routes';
import { parseCsv, parseXlsx, writeCsv } from '../../common/bulk/spreadsheet';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { AccessService } from '../access/access.service';
import { Role } from '../access/entities/role.entity';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { Branch } from '../branches/entities/branch.entity';
import { AdjustmentsService } from '../inventory/adjustments.service';
import { AdjustmentReason, AdjustmentType, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine } from '../inventory/entities/documents.entity';
import { Batch, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { StockService } from '../inventory/stock.service';
import { Location } from '../locations/entities/location.entity';
import { Notice } from '../notices/notice.entity';
import { NoticesService } from '../notices/notices.service';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { PlatformRole } from '../platform/entities/platform-role.entity';
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { STAFF_ENTITIES, StaffProfile } from '../staff/staff.entity';
import { WorkplaceService } from '../staff/workplace.service';
import { COUNT_ENTITIES, StockCount, StockCountLine } from './count.entity';
import { CountFilesService } from './count-files.service';
import { CountsService } from './counts.service';

jest.setTimeout(60_000);
const code = (c: string) => ({ response: { code: c } });
const COUNTER = ['counts.fill'], STARTER = ['counts.view', 'counts.start', 'counts.fill', 'counts.export', 'locations.view'], APPROVER = ['counts.view', 'counts.approve'];

describe('Stock counts (real database)', () => {
  let db: DataSource, counts: CountsService, files: CountFilesService, stock: StockService, adjustments: AdjustmentsService;
  let T: string, OTHER: string, LAG: string, ABJ: string, lagos: string, abuja: string, n = 0, staffOn = false;
  let amaka: string, kemi: string, ngozi: string, halima: string, tunde: string, stranger: string;
  let rice: Product, garri: Product, milk: Product, oil: Product, batchA: string, batchB: string, grains: string;
  const audited: any[] = [], mail: string[] = [];
  const repo = (e: any) => db.getRepository<any>(e);
  const as = (userId: string, tenantId = T) => ({ userId, tenantId, email: 'someone@example.com' }) as any;
  const person = async (fullName: string, permissions: string[] | 'all', branchIds?: string[], tenantId = T) => {
    const id = (await repo(User).save({ tenantId, fullName, email: `${fullName.split(' ')[0].toLowerCase()}${++n}@example.com`, passwordHash: 'x', status: 'active' })).id as string;
    const role = await repo(Role).save({ tenantId, name: `Role ${n}`, isSystem: permissions === 'all', permissions: permissions === 'all' ? [] : permissions });
    await repo(RoleAssignment).save({ tenantId, userId: id, roleId: role.id, scopeType: branchIds ? 'branches' : 'tenant', branchIds: branchIds ?? [] });
    return id;
  };
  const onHand = async (productId: string, batchId: string | null = null, locationId = lagos) => Number((await db.query('SELECT on_hand FROM stock_balances WHERE product_id = $1 AND location_id = $2 AND batch_id IS NOT DISTINCT FROM $3', [productId, locationId, batchId]))[0]?.on_hand ?? 0);
  const move = (productId: string, quantity: number, batchId: string | null = null, locationId = lagos) =>
    db.transaction((m) => stock.apply(m, as(amaka), [{ productId, locationId, batchId, quantity, type: 'adjustment' as any, sourceType: 'test', sourceId: '00000000-0000-4000-8000-000000000001' }]));
  const start = (by = amaka, more = {}) => counts.start(as(by), { locationId: lagos, scope: 'all', counterIds: [], blind: true, ...more } as any) as Promise<any>;
  const line = (sheet: any, p: Product, batchId: string | null = null) => sheet.lines.find((l: any) => l.productId === p.id && l.batchId === batchId).id;
  const count = async (by: string, sheet: any, what: [Product, number | null, (string | null)?][]) => counts.save(as(by), sheet.id, what.map(([p, counted, b]) => ({ id: line(sheet, p, b ?? null), counted })));
  /** Rice 100, garri 40, milk A 12 and B 8; everything counted by Ngozi. */
  const countAll = async (sheet: any, by = ngozi, r = 97) => count(by, sheet, [[rice, r], [garri, 40], [milk, 12, batchA], [milk, 9, batchB]]);
  const notices = async (userId: string) => (await repo(Notice).find({ where: { userId }, order: { createdAt: 'ASC' } })).map((x: Notice) => x.title);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_counts', [Tenant, PlatformAdmin, PlatformRole, User, Role, RoleAssignment, Branch, Location, Product, ProductCategory, Unit, Batch, StockBalance, StockMovement, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine, AdjustmentReason, TenantSequence, Notice, ...STAFF_ENTITIES, ...COUNT_ENTITIES]);
    [T, OTHER] = await Promise.all(['Eze Foods', 'Okoro Riders'].map(async (name) => (await repo(Tenant).save({ name, slug: name.toLowerCase().replace(' ', '-'), country: 'NG' })).id));
    const settings: any = { getOrganisation: async () => ({ timezone: 'Africa/Lagos' }), isModuleEnabled: async () => staffOn, getOperational: async () => ({}) };
    const audit = { record: async (e: any) => { audited.push(e); } } as unknown as AuditService;
    const products: any = {
      get: async (tenantId: string, id: string) => { const p = await repo(Product).findOne({ where: { id, tenantId } }); if (!p) throw new NotFoundException({ code: 'PRODUCT_NOT_FOUND' }); return p; },
      findUnit: async (tenantId: string, unit: string) => repo(Unit).findOneByOrFail({ tenantId, code: unit }),
    };
    products.assertActiveProduct = products.get;
    const place = async (tenantId: string, id: string, scope: 'all' | string[] = 'all') => { const l = await repo(Location).findOne({ where: { id, tenantId } }); if (!l || (scope !== 'all' && !scope.includes(l.branchId))) throw new NotFoundException({ code: 'LOCATION_NOT_FOUND' }); return l; };
    const locations: any = { get: place, assertActiveLocation: place };
    const access = new AccessService(repo(Role), repo(RoleAssignment), repo(User), repo(Branch), repo(Tenant), settings, audit, repo(PlatformAdmin));
    const seq = new SequencesService(db);
    stock = new StockService(products, repo(Batch), audit);
    adjustments = new AdjustmentsService(db, repo(StockAdjustment), repo(StockAdjustmentLine), repo(AdjustmentReason), stock, locations, products, seq, audit);
    const told = new NoticesService(db, { emailLater: async (_t: string, _to: string, subject: string) => { mail.push(subject); return { sent: true }; } } as any, { get: () => undefined } as any);
    counts = new CountsService(db, access, settings, locations, adjustments, new WorkplaceService(db, access, settings), told, seq, audit);
    files = new CountFilesService(counts, access, audit);
  });
  afterAll(() => db?.destroy());

  beforeEach(async () => {
    for (const t of ['stock_count_events', 'stock_count_lines', 'stock_counts', 'stock_adjustment_lines', 'stock_adjustments', 'adjustment_reasons', 'stock_movements', 'stock_balances', 'batches', 'products', 'product_categories', 'units', 'locations', 'branches', 'staff_absences', 'staff_profiles', 'notices', 'role_assignments', 'roles', 'users', 'tenant_sequences']) await db.query(`DELETE FROM ${t}`);
    staffOn = false; mail.length = 0; audited.length = 0;
    [LAG, ABJ] = await Promise.all(['LAG', 'ABJ'].map(async (c) => (await repo(Branch).save({ tenantId: T, code: c, name: c })).id));
    [lagos, abuja] = await Promise.all([[LAG, 'Ikeja'], [ABJ, 'Wuse']].map(async ([branchId, name]) => (await repo(Location).save({ tenantId: T, branchId, code: name.toUpperCase(), name, type: 'warehouse' })).id));
    await repo(Unit).save([{ tenantId: T, code: 'BAG', name: 'Bag', allowsDecimals: false }, { tenantId: T, code: 'KG', name: 'Kilogram', allowsDecimals: true }]);
    grains = (await repo(ProductCategory).save({ tenantId: T, name: 'Grains' })).id;
    const product = (sku: string, name: string, more = {}) => repo(Product).save({ tenantId: T, sku, name, unitCode: 'BAG', ...more });
    rice = await product('RICE', 'Rice', { categoryId: (await repo(ProductCategory).save({ tenantId: T, name: 'Long grain', parentId: grains })).id }); garri = await product('GARRI', 'Garri', { unitCode: 'KG', categoryId: grains }); milk = await product('MILK', 'Milk', { isBatchTracked: true }); oil = await product('OIL', 'Palm oil');
    batchA = (await repo(Batch).save({ tenantId: T, productId: milk.id, batchNumber: 'A1' })).id; batchB = (await repo(Batch).save({ tenantId: T, productId: milk.id, batchNumber: 'B2' })).id;
    amaka = await person('Amaka Eze', 'all'); kemi = await person('Kemi Ade', APPROVER, [LAG]); ngozi = await person('Ngozi Obi', COUNTER, [LAG]); halima = await person('Halima Sani', COUNTER, [LAG]); tunde = await person('Tunde Ojo', APPROVER, [ABJ]); stranger = await person('Bola Okoro', 'all', undefined, OTHER);
    await move(rice.id, 100); await move(garri.id, 40); await move(milk.id, 12, batchA); await move(milk.id, 8, batchB); await move(rice.id, 5, null, abuja);
  });

  describe('starting', () => {
    it('fills the sheet with what is there, and tells whoever counts', async () => {
      const s = await start(amaka, { counterIds: [ngozi], name: 'Month end', dueOn: '2027-01-31' });
      expect(s).toMatchObject({ number: 'CNT-00001', status: 'counting', location: { name: 'Ikeja' }, counters: ['Ngozi Obi'], totals: { lines: 4, counted: 0 } });
      expect(s.lines.map((l: any) => [l.product, l.batch])).toEqual([['Garri', null], ['Rice', null], ['Milk', 'A1'], ['Milk', 'B2']]);
      expect(await notices(ngozi)).toEqual(['Stock to count: Month end']);
      expect(mail).toEqual(['Stock to count: Month end']);
    });
    it('one category, or chosen products even with no stock', async () => {
      const g = await start(amaka, { scope: 'categories', categoryIds: [grains] });
      expect(g.lines.map((l: any) => l.product)).toEqual(['Garri', 'Rice']);
      expect((await start(amaka, { scope: 'products', productIds: [oil.id, milk.id] })).lines).toHaveLength(3);
    });
    it('refuses what does not fit', async () => {
      await start(amaka, { scope: 'categories', categoryIds: [grains] });
      await expect(start()).rejects.toMatchObject(code('COUNT_OVERLAPS'));
      expect((await start(amaka, { locationId: abuja })).lines).toHaveLength(1);
      await expect(start(amaka, { scope: 'categories', categoryIds: [T] })).rejects.toMatchObject(code('NOTHING_TO_COUNT'));
      await expect(start(amaka, { counterIds: [tunde] })).rejects.toMatchObject(code('PERSON_CANNOT_COUNT'));
      await expect(start(ngozi)).rejects.toMatchObject(code('PERMISSION_DENIED'));
      await expect(counts.start(as(stranger, OTHER), { locationId: lagos, scope: 'all', counterIds: [] } as any)).rejects.toMatchObject(code('LOCATION_NOT_FOUND'));
    });
    it('two sheets started at once cannot both take a product', async () => {
      const both = await Promise.allSettled([start(), start()]);
      expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    });
    it('offers only people who may count there', async () => {
      expect((await counts.people(as(amaka), lagos)).data.map((p) => p.name)).toEqual(['Amaka Eze', 'Halima Sani', 'Ngozi Obi']);
      expect((await counts.people(as(amaka), lagos, 'ngo')).data).toHaveLength(1);
    });
  });

  describe('counting', () => {
    it('saves lines without touching stock, and keeps what the system said at that moment', async () => {
      const s = await start();
      expect(await count(ngozi, s, [[rice, 97]])).toMatchObject({ saved: 1, totals: { lines: 4, counted: 1 } });
      await move(rice.id, -10);
      await count(ngozi, s, [[rice, 97]]); // the same figure again changes nothing
      expect(await repo(StockCountLine).findOneBy({ id: line(s, rice) })).toMatchObject({ counted: 97, expected: 100, countedBy: ngozi });
      await count(halima, s, [[rice, 88]]);
      expect(await repo(StockCountLine).findOneBy({ id: line(s, rice) })).toMatchObject({ counted: 88, expected: 90, countedBy: halima });
      await count(halima, s, [[rice, null]]);
      expect(await repo(StockCountLine).findOneBy({ id: line(s, rice) })).toMatchObject({ counted: null, expected: null, countedBy: null });
      expect(await onHand(rice.id)).toBe(90);
    });
    it('zero is a count', async () => {
      const s = await start();
      expect((await count(ngozi, s, [[rice, 0]])).totals.counted).toBe(1);
    });
    it('a blind sheet never gives away the figures, in the answer or the file', async () => {
      const s = await start(); await countAll(s);
      const seen = await counts.get(as(ngozi), s.id);
      expect(seen).toMatchObject({ seesSystem: false, canFill: true });
      expect(seen.lines.every((l) => l.expected === null && l.onHand === null && l.difference === null)).toBe(true);
      expect(seen.totals).toEqual({ lines: 4, counted: 4, recount: 0 });
      expect((await counts.get(as(kemi), s.id)).seesSystem).toBe(false);
      expect(parseCsv((await files.sheet(as(ngozi), s.id, FileFormatParam.CSV)).buffer.toString()).headers).toEqual(['line', 'sku', 'product', 'batch', 'expires', 'unit', 'counted', 'note']);
      const list = await counts.list(as(kemi), { sort: 'newest', page: 1, limit: 20 } as any);
      expect(list.data[0]).toMatchObject({ lines: 4, counted: 4, different: null });
    });
    it('an open sheet shows them', async () => {
      const s = await start(amaka, { blind: false }); await countAll(s);
      expect((await counts.get(as(ngozi), s.id)).totals).toMatchObject({ matched: 2, short: 1, over: 1 });
    });
    it('only those asked, only whole bags, only lines of this sheet', async () => {
      const s = await start(amaka, { counterIds: [ngozi] });
      await expect(count(halima, s, [[rice, 1]])).rejects.toMatchObject(code('COUNT_NOT_FOUND'));
      await expect(count(amaka, s, [[rice, 1]])).rejects.toMatchObject(code('NOT_COUNTER'));
      await expect(count(ngozi, s, [[rice, 1.5]])).rejects.toMatchObject(code('QUANTITY_INVALID'));
      await count(ngozi, s, [[garri, 1.5]]);
      await expect(counts.save(as(ngozi), s.id, [{ id: rice.id, counted: 1 }])).rejects.toMatchObject(code('LINE_NOT_FOUND'));
      await expect(counts.get(as(stranger, OTHER), s.id)).rejects.toMatchObject(code('COUNT_NOT_FOUND'));
      await expect(counts.get(as(tunde), s.id)).rejects.toMatchObject(code('COUNT_NOT_FOUND'));
      expect((await counts.list(as(tunde), { sort: 'newest', page: 1, limit: 20 } as any)).total).toBe(0);
    });
    it('something found on the shelf can be added, and taken off again', async () => {
      const s = await start();
      const more = await counts.addLine(as(ngozi), s.id, { productId: oil.id });
      expect(more.lines.at(-1)).toMatchObject({ product: 'Palm oil', added: true });
      await expect(counts.addLine(as(ngozi), s.id, { productId: oil.id })).rejects.toMatchObject(code('ALREADY_ON_SHEET'));
      await expect(counts.addLine(as(ngozi), s.id, { productId: milk.id })).rejects.toMatchObject(code('BATCH_REQUIRED'));
      await expect(counts.removeLine(as(ngozi), s.id, line(s, rice))).rejects.toMatchObject(code('ONLY_ADDED_LINES'));
      expect((await counts.removeLine(as(ngozi), s.id, line(more, oil))).lines).toHaveLength(4);
    });
  });

  describe('maker and checker', () => {
    it('nothing changes until somebody else approves; then the ledger, the balance and the count agree', async () => {
      const s = await start(); await countAll(s);
      const sent = await counts.submit(as(ngozi), s.id, {});
      expect(sent).toMatchObject({ status: 'submitted', canDecide: false, canTakeBack: true, seesSystem: false, waitingFor: expect.arrayContaining(['Amaka Eze', 'Kemi Ade']) });
      expect(await onHand(rice.id)).toBe(100);
      await expect(counts.approve(as(ngozi), s.id)).rejects.toMatchObject(code('OWN_COUNT'));
      await expect(counts.approve(as(tunde), s.id)).rejects.toMatchObject(code('COUNT_NOT_FOUND'));
      const done = await counts.approve(as(kemi), s.id, 'Fine');
      expect(done).toMatchObject({ status: 'approved', decidedBy: 'Kemi Ade', adjustment: { number: 'ADJ-00001' }, totals: { matched: 2, short: 1, over: 1 } });
      expect([await onHand(rice.id), await onHand(garri.id), await onHand(milk.id, batchA), await onHand(milk.id, batchB)]).toEqual([97, 40, 12, 9]);
      const off = await db.query('SELECT 1 FROM stock_balances b WHERE b.on_hand <> (SELECT coalesce(sum(m.quantity), 0) FROM stock_movements m WHERE m.product_id = b.product_id AND m.location_id = b.location_id AND m.batch_id IS NOT DISTINCT FROM b.batch_id)');
      expect(off).toEqual([]);
      expect(done.history.map((h) => h.what)).toEqual(['started', 'submitted', 'approved']);
      expect(audited.map((a) => a.action).filter((a) => a.startsWith('stock_count'))).toEqual(['stock_count.started', 'stock_count.submitted', 'stock_count.approved']);
      expect(await notices(ngozi)).toEqual(['CNT-00001 is approved']);
      await expect(counts.approve(as(kemi), s.id)).rejects.toMatchObject(code('COUNT_NOT_SUBMITTED'));
      await expect(counts.cancel(as(amaka), s.id, 'Too late')).rejects.toMatchObject(code('COUNT_CLOSED'));
    });
    it('goods that move between the count and the approval are not lost', async () => {
      const s = await start(); await countAll(s); await counts.submit(as(ngozi), s.id, {});
      await move(rice.id, -20); await move(garri.id, 5);
      expect((await counts.get(as(kemi), s.id)).lines.find((l) => l.productId === rice.id)).toMatchObject({ expected: 100, counted: 97, difference: -3, onHand: 80 });
      await counts.approve(as(kemi), s.id);
      expect([await onHand(rice.id), await onHand(garri.id)]).toEqual([77, 45]);
    });
    it('everything matched: approved with no adjustment', async () => {
      const s = await start(); await count(ngozi, s, [[rice, 100], [garri, 40], [milk, 12, batchA], [milk, 8, batchB]]); await counts.submit(as(ngozi), s.id, {});
      expect((await counts.approve(as(kemi), s.id)).adjustment).toBeNull();
      expect(await repo(StockAdjustment).count()).toBe(0);
    });
    it('stock held for orders is protected, and nothing is half done', async () => {
      const s = await start(); await countAll(s, ngozi, 10); await counts.submit(as(ngozi), s.id, {});
      await db.query('UPDATE stock_balances SET reserved = 50 WHERE product_id = $1 AND location_id = $2', [rice.id, lagos]);
      await expect(counts.approve(as(kemi), s.id)).rejects.toMatchObject(code('HELD_FOR_ORDERS'));
      expect(await onHand(milk.id, batchB)).toBe(8);
      expect(await repo(StockCount).findOneBy({ id: s.id })).toMatchObject({ status: 'submitted', adjustmentId: null });
    });
    it('sent back: only those lines again, with what was counted before', async () => {
      const s = await start(); await countAll(s); await counts.submit(as(ngozi), s.id, {});
      const back: any = await counts.recount(as(kemi), s.id, { lineIds: [line(s, rice)], note: 'Look behind the door' });
      expect(back).toMatchObject({ status: 'counting', recounts: 1, totals: { lines: 4, counted: 3, recount: 1 } });
      expect(await notices(ngozi)).toEqual(['Please count again: 1 line of CNT-00001']);
      await expect(counts.submit(as(ngozi), s.id, { partial: true })).rejects.toMatchObject(code('RECOUNT_FIRST'));
      await count(halima, s, [[rice, 100]]);
      expect((await counts.get(as(halima), s.id)).lines.find((l) => l.productId === rice.id)!.earlier).toMatchObject([{ counted: 97, expected: null, by: 'Ngozi Obi' }]);
      await counts.submit(as(halima), s.id, {});
      await counts.approve(as(kemi), s.id);
      expect(await onHand(rice.id)).toBe(100);
    });
    it('someone whose earlier count was sent back still cannot approve it', async () => {
      const s = await start(); await countAll(s, amaka); await counts.submit(as(amaka), s.id, {});
      await counts.recount(as(kemi), s.id, { lineIds: s.lines.map((l: any) => l.id), note: 'All again' });
      await countAll(s); await counts.submit(as(ngozi), s.id, {});
      await expect(counts.approve(as(amaka), s.id)).rejects.toMatchObject(code('OWN_COUNT'));
    });
    it('a business where nobody else could decide can still approve its own', async () => {
      await db.query('UPDATE users SET status = $1 WHERE id = $2', ['deactivated', kemi]);
      const s = await start(); await countAll(s, amaka);
      expect(await counts.submit(as(amaka), s.id, {})).toMatchObject({ canDecide: true, alone: true });
      expect((await counts.approve(as(amaka), s.id)).status).toBe('approved');
    });
    it('unfinished sheets need a clear yes, and leave the rest as it is', async () => {
      const s = await start();
      await expect(counts.submit(as(ngozi), s.id, { partial: true })).rejects.toMatchObject(code('NOTHING_COUNTED'));
      await count(ngozi, s, [[rice, 90]]);
      await expect(counts.submit(as(ngozi), s.id, {})).rejects.toMatchObject(code('COUNT_NOT_FINISHED'));
      await counts.submit(as(ngozi), s.id, { partial: true });
      await expect(count(ngozi, s, [[rice, 91]])).rejects.toMatchObject(code('COUNT_NOT_OPEN'));
      await counts.approve(as(kemi), s.id);
      expect([await onHand(rice.id), await onHand(garri.id)]).toEqual([90, 40]);
    });
    it('taken back by whoever sent it, cancelled by whoever may start', async () => {
      const s = await start(); await countAll(s); await counts.submit(as(ngozi), s.id, {});
      await expect(counts.takeBack(as(halima), s.id)).rejects.toMatchObject({ response: { code: expect.stringMatching(/COUNT_NOT_FOUND|NOT_YOURS/) } });
      expect((await counts.takeBack(as(ngozi), s.id)).status).toBe('counting');
      await expect(counts.cancel(as(kemi), s.id, 'No need')).rejects.toMatchObject(code('NOT_DECIDER'));
      await counts.cancel(as(amaka), s.id, 'Wrong warehouse');
      expect((await start()).number).toBe('CNT-00002');
    });
    it('approve and recount at the same moment: only one wins', async () => {
      const s = await start(); await countAll(s); await counts.submit(as(ngozi), s.id, {});
      const both = await Promise.allSettled([counts.approve(as(kemi), s.id), counts.approve(as(amaka), s.id), counts.recount(as(amaka), s.id, { lineIds: [line(s, rice)], note: 'Again' })]);
      expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(await repo(StockAdjustment).count()).toBeLessThanOrEqual(1);
    });
  });

  describe('line managers', () => {
    it('a line manager decides without the permission, and hears about it first', async () => {
      staffOn = true;
      const musa = await person('Musa Bello', ['dashboard.view']);
      await repo(StaffProfile).save({ tenantId: T, userId: ngozi, managerId: musa });
      const s = await start(); await countAll(s); await counts.submit(as(ngozi), s.id, {});
      expect(await notices(musa)).toEqual(['CNT-00001 is counted and waits for you']);
      expect(await notices(kemi)).toEqual([]);
      expect(await counts.summary(as(musa))).toMatchObject({ decide: 1 });
      expect((await counts.list(as(musa), { show: 'decide', sort: 'newest', page: 1, limit: 20 } as any)).data).toHaveLength(1);
      expect((await counts.approve(as(musa), s.id)).status).toBe('approved');
      expect((await counts.list(as(musa), { sort: 'newest', page: 1, limit: 20 } as any)).data).toMatchObject([{ status: 'approved', different: 2 }]);
      staffOn = false;
    });
  });

  describe('lists and files', () => {
    it('counts what waits for each person', async () => {
      const s = await start(); await countAll(s);
      expect(await counts.summary(as(ngozi))).toMatchObject({ total: 1, counting: 1, mine: 1, decide: 0, accuracy: null });
      await counts.submit(as(ngozi), s.id, {});
      expect(await counts.summary(as(kemi))).toMatchObject({ submitted: 1, decide: 1, mine: 0 });
      await counts.approve(as(kemi), s.id);
      expect(await counts.summary(as(kemi), LAG)).toMatchObject({ approved: 1, accuracy: 50, linesChecked: 4 });
      expect(await counts.summary(as(kemi), ABJ)).toMatchObject({ total: 0 });
      for (const q of [{ q: 'cnt-0' }, { q: 'ikeja' }, { show: 'approved' }, { locationId: lagos }, { branchId: LAG }, { from: '2020-01-01', to: '2099-01-01' }, { sort: 'differences' }, { sort: 'due' }]) expect((await counts.list(as(kemi), { sort: 'newest', page: 1, limit: 20, ...q } as any)).total).toBe(1);
      expect((await counts.list(as(kemi), { q: 'zzz', sort: 'newest', page: 1, limit: 20 } as any)).total).toBe(0);
    });
    it('a sheet filled in with Excel comes back; bad lines say why, good ones are kept', async () => {
      const s = await start();
      const out = await files.sheet(as(ngozi), s.id, FileFormatParam.XLSX);
      const { rows } = await parseXlsx(out.buffer);
      expect(rows).toHaveLength(4);
      const heads = ['Line', 'SKU', 'Product', 'Counted', 'Note'];
      const back = (cells: string[][]) => files.bring(as(ngozi), s.id, { originalname: 'count.csv', buffer: writeCsv(heads, cells.map((c) => Object.fromEntries(heads.map((h, i) => [h, c[i] ?? ''])))) });
      const r = await back([['1', 'GARRI', 'Garri', '39.5', 'One bag torn'], ['2', 'RICE', 'Rice', '1,097'], ['3', 'MILK', 'Milk', 'many'], ['4', 'RICE', 'Rice', '4'], ['4', 'MILK', 'Milk', '']]);
      expect(r).toMatchObject({ saved: 2, problems: [{ row: 4 }, { row: 5 }], sheet: { totals: { counted: 2 } } });
      expect(r.sheet.lines[0]).toMatchObject({ counted: 39.5, note: 'One bag torn' });
      expect(r.sheet.lines[1].counted).toBe(1097);
      await expect(files.bring(as(ngozi), s.id, { originalname: 'x.pdf', buffer: Buffer.from('x') })).rejects.toMatchObject(code('FILE_INVALID'));
      await expect(files.bring(as(ngozi), s.id, { originalname: 'x.xlsx', buffer: Buffer.from('x') })).rejects.toMatchObject(code('FILE_INVALID'));
      await expect(files.bring(as(kemi), s.id, { originalname: 'x.csv', buffer: Buffer.from('x') })).rejects.toMatchObject(code('NOT_COUNTER'));
    });
    it('the list and a closed sheet need the export permission, and each file is recorded', async () => {
      const s = await start(); await countAll(s); await counts.submit(as(ngozi), s.id, {}); await counts.approve(as(kemi), s.id);
      await expect(files.list(as(kemi), FileFormatParam.CSV, {})).rejects.toMatchObject(code('PERMISSION_DENIED'));
      await expect(files.sheet(as(kemi), s.id, FileFormatParam.CSV)).rejects.toMatchObject(code('PERMISSION_DENIED'));
      const f = parseCsv((await files.list(as(amaka), FileFormatParam.CSV, { format: 'csv', show: 'approved' })).buffer.toString());
      expect(f.rows).toMatchObject([{ number: 'CNT-00001', status: 'Approved', differences: '2', decided_by: 'Kemi Ade' }]);
      expect(audited.at(-1)).toMatchObject({ action: 'export.downloaded', details: { name: 'Stock counts', rows: 1 } });
    });
    it('a direct count still works in the ledger for the adjustment screen', async () => {
      await adjustments.create(as(amaka), { type: AdjustmentType.COUNT, locationId: lagos, reasonId: (await adjustments.listReasons(T))[0].id, lines: [{ productId: rice.id, countedQuantity: 90 }] } as any);
      expect(await onHand(rice.id)).toBe(90);
    });
  });
});
