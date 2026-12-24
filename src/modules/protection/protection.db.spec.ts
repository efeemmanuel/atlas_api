/** Theft protection against a real Postgres database (atlas_test_protection): real stock ledger, real roles, real counts and orders. */
import { NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { AccessService } from '../access/access.service';
import { Role } from '../access/entities/role.entity';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { Branch } from '../branches/entities/branch.entity';
import { COUNT_ENTITIES, StockCount } from '../counts/count.entity';
import { CountsService } from '../counts/counts.service';
import { CountersService } from '../custody/counters.service';
import { AdjustmentsService } from '../inventory/adjustments.service';
import { AdjustmentReason, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine } from '../inventory/entities/documents.entity';
import { Batch, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { StockQueriesService } from '../inventory/stock-queries.service';
import { StockService } from '../inventory/stock.service';
import { Location } from '../locations/entities/location.entity';
import { Notice } from '../notices/notice.entity';
import { NoticesService } from '../notices/notices.service';
import { DiscountsService } from '../orders/discounts.service';
import { Order, OrderLine, OrderStatusHistory } from '../orders/order.entity';
import { OrdersService } from '../orders/orders.service';
import { PhoneChange } from '../partners/entities/phone-change.entity';
import { Partner, PartnerAddress } from '../partners/entities/partner.entity';
import { PhonesService } from '../partners/phones.service';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { PlatformRole } from '../platform/entities/platform-role.entity';
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { STAFF_ENTITIES, StaffProfile } from '../staff/staff.entity';
import { WorkplaceService } from '../staff/workplace.service';
import { LossesService } from './losses.service';
import { PROTECTION_ENTITIES, SurpriseCount } from './protection.entity';
import { ProtectionService } from './protection.service';
import { SurpriseService } from './surprise.service';

jest.setTimeout(60_000);
const code = (c: string) => ({ response: { code: c } });
const JPG = (x: string) => { const buffer = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(x)]); return { buffer, size: buffer.length }; };
const KEEPER = ['inventory.view', 'inventory.adjust', 'losses.confirm', 'counts.fill'];

describe('Theft protection (real database)', () => {
  let db: DataSource, losses: LossesService, stock: StockService, orders: OrdersService, discounts: DiscountsService, phones: PhonesService, surprises: SurpriseService, protection: ProtectionService, counts: CountsService;
  let T: string, LAG: string, ABJ: string, lagos: string, abuja: string, reasons: Record<string, string>, rice: Product, garri: Product, n = 0;
  let amaka: string, kemi: string, musa: string, ngozi: string, tunde: string, chidi: string;
  let rules: Record<string, unknown> = {};
  const texts: { to: string; text: string }[] = [], jobs: { kind: string; payload: any }[] = [];
  const repo = (e: any) => db.getRepository<any>(e);
  const as = (userId: string) => ({ userId, tenantId: T, email: 'someone@example.com' }) as any;
  const person = async (fullName: string, permissions: string[] | 'all', branchIds?: string[]) => {
    const id = (await repo(User).save({ tenantId: T, fullName, email: `p${++n}@example.com`, passwordHash: 'x', status: 'active' })).id as string;
    const role = await repo(Role).save({ tenantId: T, name: `Role ${n}`, isSystem: permissions === 'all', permissions: permissions === 'all' ? [] : permissions });
    await repo(RoleAssignment).save({ tenantId: T, userId: id, roleId: role.id, scopeType: branchIds ? 'branches' : 'tenant', branchIds: branchIds ?? [] });
    return id;
  };
  const balance = async (p = rice) => { const [b] = await db.query('SELECT on_hand::float AS h, reserved::float AS r FROM stock_balances WHERE product_id = $1 AND location_id = $2', [p.id, lagos]); return [b?.h ?? 0, b?.r ?? 0]; };
  const notices = async (userId: string) => (await repo(Notice).find({ where: { userId }, order: { createdAt: 'ASC' } })).map((x: Notice) => x.title);
  const report = (by: string, more: Record<string, unknown> = {}) => losses.report(as(by), { type: 'damage', reasonId: reasons.damage, locationId: lagos, lines: [{ productId: rice.id, quantity: 5 }], photoIds: [], ...more } as any, 'all') as Promise<any>;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_protection', [Tenant, OrganisationSettings, PlatformAdmin, PlatformRole, User, Role, RoleAssignment, Branch, Location, Product, ProductCategory, Unit, Batch, StockBalance, StockMovement, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine, AdjustmentReason, TenantSequence, Notice, Order, OrderLine, OrderStatusHistory, Partner, PartnerAddress, PhoneChange, ...STAFF_ENTITIES, ...COUNT_ENTITIES, ...PROTECTION_ENTITIES]);
    T = (await repo(Tenant).save({ name: 'Eze Foods', slug: 'eze-foods', country: 'NG' })).id;
    await db.query(`INSERT INTO organisation_settings (tenant_id, trading_name, country, currency, timezone, date_format, language) VALUES ($1, 'Eze Foods', 'NG', 'NGN', 'Africa/Lagos', 'DD/MM/YYYY', 'en')`, [T]);
    const settings: any = { getOrganisation: async () => ({ timezone: 'Africa/Lagos', country: 'NG', currency: 'NGN' }), isModuleEnabled: async (_t: string, key: string) => key !== 'staff', getOperational: async () => ({ ...rules }) };
    const audit = { record: async () => undefined } as unknown as AuditService;
    const products: any = { get: async (tenantId: string, id: string) => repo(Product).findOneByOrFail({ id, tenantId }), findUnit: async (tenantId: string, unit: string) => repo(Unit).findOneByOrFail({ tenantId, code: unit }) };
    products.assertActiveProduct = products.get;
    const place = async (tenantId: string, id: string, scope: 'all' | string[] = 'all') => { const l = await repo(Location).findOne({ where: { id, tenantId } }); if (!l || (scope !== 'all' && !scope.includes(l.branchId))) throw new NotFoundException({ code: 'LOCATION_NOT_FOUND' }); return l; };
    const locations: any = { get: place, assertActiveLocation: place };
    const access = new AccessService(repo(Role), repo(RoleAssignment), repo(User), repo(Branch), repo(Tenant), settings, audit, repo(PlatformAdmin));
    const seq = new SequencesService(db);
    const told = new NoticesService(db, { emailLater: async () => ({ sent: true }) } as any, { get: () => undefined } as any);
    const later: any = { add: async (kind: string, payload: any) => void jobs.push({ kind, payload }) };
    stock = new StockService(products, repo(Batch), audit);
    const adjustments = new AdjustmentsService(db, repo(StockAdjustment), repo(StockAdjustmentLine), repo(AdjustmentReason), stock, locations, products, seq, audit);
    counts = new CountsService(db, access, settings, locations, adjustments, new WorkplaceService(db, access, settings), told, seq, audit);
    losses = new LossesService(db, access, settings, adjustments, stock, seq, told, audit);
    surprises = new SurpriseService(db, settings, counts, new CountersService(db, settings), told);
    protection = new ProtectionService(db, settings, told, surprises);
    discounts = new DiscountsService(db, settings, access, told, audit);
    phones = new PhonesService(db, settings, told, { sms: async (_t: string, to: string, text: string) => { texts.push({ to, text }); return { sent: true }; } } as any, later, audit);
    const queries = new StockQueriesService(db, repo(StockMovement), repo(Batch), locations, products);
    orders = new OrdersService(db, repo(Order), repo(OrderLine), repo(OrderStatusHistory), repo(PartnerAddress), stock, queries, { get: async (_t: string, id: string) => ({ id, name: 'Lagos', status: 'active' }) } as any, { assertActiveCustomer: async (_t: string, id: string) => repo(Partner).findOneByOrFail({ id }) } as any, products, locations, settings, seq, audit, discounts);
  });
  afterAll(() => db?.destroy());

  beforeEach(async () => {
    for (const t of ['surprise_counts', 'loss_photos', 'loss_report_lines', 'loss_reports', 'phone_changes', 'order_status_history', 'order_lines', 'orders', 'partner_addresses', 'partners', 'stock_count_events', 'stock_count_lines', 'stock_counts', 'stock_adjustment_lines', 'stock_adjustments', 'adjustment_reasons', 'stock_movements', 'stock_balances', 'batches', 'products', 'units', 'locations', 'staff_profiles', 'branches', 'notices', 'role_assignments', 'roles', 'users', 'tenant_sequences']) await db.query(`DELETE FROM ${t}`);
    rules = { lossReports: true }; texts.length = 0; jobs.length = 0;
    await db.query(`UPDATE organisation_settings SET settings = '{}'`);
    [LAG, ABJ] = await Promise.all(['LAG', 'ABJ'].map(async (c) => (await repo(Branch).save({ tenantId: T, code: c, name: c })).id));
    [lagos, abuja] = await Promise.all([[LAG, 'Ikeja'], [ABJ, 'Wuse']].map(async ([branchId, name]) => (await repo(Location).save({ tenantId: T, branchId, code: name.toUpperCase(), name, type: 'warehouse' })).id));
    await repo(Unit).save({ tenantId: T, code: 'BAG', name: 'Bag', allowsDecimals: false });
    rice = await repo(Product).save({ tenantId: T, sku: 'RICE', name: 'Rice', unitCode: 'BAG', price: 1000 }); garri = await repo(Product).save({ tenantId: T, sku: 'GARRI', name: 'Garri', unitCode: 'BAG' });
    const saved = await repo(AdjustmentReason).save([['damage', 'Broken'], ['loss', 'Missing'], ['found', 'Found'], ['count', 'Count']].map(([type, name]) => ({ tenantId: T, type, name })));
    reasons = Object.fromEntries(saved.map((r: any) => [r.type, r.id]));
    amaka = await person('Amaka Eze', 'all'); kemi = await person('Kemi Ade', [...KEEPER, 'losses.approve', 'counts.view', 'counts.approve'], [LAG]);
    musa = await person('Musa Bello', KEEPER, [LAG]); ngozi = await person('Ngozi Obi', KEEPER, [LAG]);
    tunde = await person('Tunde Ojo', ['inventory.view', 'losses.approve', 'counts.approve'], [ABJ]); chidi = await person('Chidi Eze', ['inventory.view'], [ABJ]);
    for (const p of [rice, garri]) await db.transaction((m) => stock.apply(m, as(amaka), [{ productId: p.id, locationId: lagos, batchId: null, quantity: 100, type: 'adjustment' as any, sourceType: 'test', sourceId: '00000000-0000-4000-8000-000000000001' }]));
  });

  describe('damage and losses', () => {
    it('holds the goods, and changes stock only when somebody else approves', async () => {
      const r = await report(musa);
      expect(r).toMatchObject({ number: 'LSS-00001', status: 'to_approve', reportedBy: 'Musa Bello', you: { confirm: false, decide: false } });
      expect(await balance()).toEqual([100, 5]);
      await expect(losses.decide(as(musa), r.id, { approve: true })).rejects.toMatchObject(code('LOSS_OWN_REPORT'));
      await expect(losses.decide(as(ngozi), r.id, { approve: true })).rejects.toMatchObject(code('LOSS_NOT_DECIDER'));
      const done: any = await losses.decide(as(kemi), r.id, { approve: true });
      expect(done).toMatchObject({ status: 'approved', decidedBy: 'Kemi Ade', adjustment: { number: 'ADJ-00001' } });
      expect(await balance()).toEqual([95, 0]);
      expect(await notices(amaka)).toContain('LSS-00001: a loss was approved');
      await expect(losses.decide(as(amaka), r.id, { approve: true })).rejects.toMatchObject(code('LOSS_WRONG_STEP'));
    });
    it('refused or taken back: the goods are free again', async () => {
      const a = await report(musa);
      await losses.decide(as(kemi), a.id, { approve: false, note: 'They are fine' });
      expect(await balance()).toEqual([100, 0]);
      expect(await notices(musa)).toEqual(['LSS-00001 was refused']);
      rules = { lossReports: true, lossWitness: true };
      const b = await report(musa);
      await expect(losses.cancel(as(ngozi), b.id)).rejects.toMatchObject(code('LOSS_NOT_YOURS'));
      await losses.cancel(as(musa), b.id);
      expect(await balance()).toEqual([100, 0]);
      const c = await report(musa);
      await losses.confirm(as(ngozi), c.id, { agrees: true });
      await expect(losses.cancel(as(musa), c.id)).rejects.toMatchObject(code('LOSS_WRONG_STEP'));
    });
    it('a second person looks first, never whoever reported it, and never decides after', async () => {
      rules = { lossReports: true, lossWitness: true };
      const r = await report(musa);
      expect(r).toMatchObject({ status: 'to_confirm' });
      expect(r.waitingFor.sort()).toEqual(['Amaka Eze', 'Kemi Ade', 'Ngozi Obi']);
      await expect(losses.confirm(as(musa), r.id, { agrees: true })).rejects.toMatchObject(code('LOSS_OWN_REPORT'));
      await expect(losses.decide(as(amaka), r.id, { approve: true })).rejects.toMatchObject(code('LOSS_WRONG_STEP'));
      await losses.confirm(as(kemi), r.id, { agrees: false, note: 'Only two are broken' });
      expect(await notices(amaka)).toContain('Two people disagree about LSS-00001');
      await expect(losses.decide(as(kemi), r.id, { approve: true })).rejects.toMatchObject(code('LOSS_OWN_REPORT'));
      expect((await losses.get(as(amaka), r.id)).you).toMatchObject({ decide: true, alone: false });
    });
    it('outside the branch: neither its manager nor somebody who works there may decide', async () => {
      rules = { lossReports: true, lossOutside: true };
      const r = await report(musa);
      expect(r.waitingFor).toEqual(['Amaka Eze', 'Tunde Ojo']);
      await expect(losses.decide(as(kemi), r.id, { approve: true })).rejects.toMatchObject(code('LOSS_OUTSIDE_ONLY'));
      await repo(StaffProfile).save({ tenantId: T, userId: tunde, branchId: LAG });
      await expect(losses.decide(as(tunde), r.id, { approve: true })).rejects.toBeDefined();
      await db.query('DELETE FROM staff_profiles');
      rules = { lossReports: true }; // loosened meanwhile: this report keeps its rule
      await expect(losses.decide(as(kemi), r.id, { approve: true })).rejects.toMatchObject(code('LOSS_OUTSIDE_ONLY'));
      expect((await losses.decide(as(tunde), r.id, { approve: true })).status).toBe('approved');
    });
    it('an owner decides about their own only when nobody else can', async () => {
      const a = await report(amaka);
      await expect(losses.decide(as(amaka), a.id, { approve: true })).rejects.toMatchObject(code('LOSS_OWN_REPORT'));
      await db.query(`UPDATE users SET status = 'deactivated' WHERE id = ANY($1)`, [[kemi]]);
      expect((await losses.get(as(amaka), a.id)).you).toMatchObject({ decide: true, alone: true });
    });
    it('a photo is asked for, must be a picture, and proves one loss only', async () => {
      rules = { lossReports: true, lossPhoto: true };
      await expect(report(musa)).rejects.toMatchObject(code('LOSS_PHOTO_REQUIRED'));
      await expect(losses.addPhoto(as(musa), { buffer: Buffer.from('<svg/>'), size: 6 })).rejects.toMatchObject(code('LOSS_PHOTO_INVALID'));
      const p = await losses.addPhoto(as(musa), JPG('one')), twin = await losses.addPhoto(as(musa), JPG('one'));
      await expect(report(ngozi, { photoIds: [p.id] })).rejects.toMatchObject(code('LOSS_PHOTO_NOT_FOUND'));
      const r = await report(musa, { photoIds: [p.id] });
      expect(r.photos).toEqual([p.id]);
      expect((await losses.photo(as(kemi), r.id, p.id)).data.length).toBe(7);
      await expect(losses.photo(as(chidi), r.id, p.id)).rejects.toMatchObject(code('LOSS_NOT_FOUND'));
      await expect(losses.addPhoto(as(ngozi), JPG('one'))).rejects.toMatchObject(code('LOSS_PHOTO_USED'));
      await expect(report(musa, { photoIds: [twin.id] })).rejects.toMatchObject(code('LOSS_PHOTO_USED'));
      expect(await balance()).toEqual([100, 5]);
    });
    it("can't report more than is free, or a count that agrees; counts and finds work both ways", async () => {
      await expect(report(musa, { lines: [{ productId: rice.id, quantity: 101 }] })).rejects.toMatchObject(code('LOSS_NOT_ENOUGH'));
      await expect(report(musa, { type: 'count', reasonId: reasons.count, lines: [{ productId: rice.id, countedQuantity: 100 }] })).rejects.toMatchObject(code('NOTHING_DIFFERS'));
      const c = await report(musa, { type: 'count', reasonId: reasons.count, lines: [{ productId: rice.id, countedQuantity: 98 }, { productId: garri.id, countedQuantity: 103 }] });
      expect(c.lines.map((l: any) => l.change)).toEqual([-2, 3]);
      await losses.decide(as(kemi), c.id, { approve: true });
      expect([await balance(), await balance(garri)]).toEqual([[98, 0], [103, 0]]);
      const f = await report(musa, { type: 'found', reasonId: reasons.found });
      expect(await balance()).toEqual([98, 0]);
      await losses.decide(as(kemi), f.id, { approve: true });
      expect(await balance()).toEqual([103, 0]);
    });
    it('the list shows your branches and what waits for you', async () => {
      const r = await report(musa);
      expect((await losses.list(as(kemi), { show: 'mine', page: 1, limit: 20 })).data).toMatchObject([{ id: r.id, goods: [{ product: 'Rice', change: -5 }] }]);
      expect((await losses.list(as(musa), { page: 1, limit: 20 })).total).toBe(1);
      expect((await losses.list(as(chidi), { page: 1, limit: 20 })).total).toBe(0);
      await expect(losses.get(as(chidi), r.id)).rejects.toMatchObject(code('LOSS_NOT_FOUND'));
      expect(await losses.summary(as(kemi))).toMatchObject({ open: 1, mine: 1 });
    });
    it('two people deciding at once: stock moves once', async () => {
      const r = await report(musa);
      const all = await Promise.allSettled([losses.decide(as(kemi), r.id, { approve: true }), losses.decide(as(amaka), r.id, { approve: true })]);
      expect(all.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(await balance()).toEqual([95, 0]);
    });
  });

  describe('surprise counts', () => {
    const noon = (day: string) => new Date(`${day}T11:30:00Z`);
    const setRule = (per: number) => db.query(`UPDATE organisation_settings SET settings = $1`, [JSON.stringify({ surpriseCounts: per, surpriseProducts: 1 })]);
    it('draws moments in working hours, once a month, only where there is stock', async () => {
      await setRule(4);
      await surprises.tick(new Date('2027-02-01T05:00:00Z')); await surprises.tick(new Date('2027-02-01T05:05:00Z'));
      const all: SurpriseCount[] = await repo(SurpriseCount).find();
      expect(all).toHaveLength(4);
      for (const s of all) {
        expect(s).toMatchObject({ locationId: lagos, month: '2027-02', status: 'planned' });
        const lagosHour = (s.dueAt.getUTCHours() + 1) % 24;
        expect(lagosHour).toBeGreaterThanOrEqual(8); expect(lagosHour).toBeLessThan(16); expect(s.dueAt.getUTCDay()).not.toBe(0);
      }
      expect(new Set(all.map((s) => s.dueAt.toISOString().slice(0, 10))).size).toBe(4);
    });
    it('starts a blind count for one person here; nobody but an owner cancels it; the owners hear when it is late', async () => {
      await setRule(1);
      await repo(SurpriseCount).save({ tenantId: T, locationId: lagos, month: '2027-02', dueAt: noon('2027-02-03') });
      await surprises.tick(noon('2027-02-02'));
      expect(await repo(StockCount).count()).toBe(0);
      await surprises.tick(noon('2027-02-03')); await surprises.tick(noon('2027-02-03'));
      const [c, ...more]: StockCount[] = await repo(StockCount).find();
      expect(more).toHaveLength(0);
      expect(c).toMatchObject({ surprise: true, blind: true, locationId: lagos, createdBy: null });
      expect([amaka, kemi, musa, ngozi]).toContain(c.counterIds[0]);
      expect(await notices(c.counterIds[0])).toContain('Surprise count at Ikeja: please count now');
      expect((await counts.get(as(amaka), c.id)).canCancel).toBe(true);
      await surprises.tick(new Date(Date.now() + 5 * 3600_000)); await surprises.tick(new Date(Date.now() + 5 * 3600_000));
      expect((await notices(amaka)).filter((x: string) => x.includes("isn't done"))).toHaveLength(1);
    });
    it('goods missing: only somebody from outside the branch approves, and the owners hear it', async () => {
      rules = { lossReports: true, lossOutside: true };
      const s = await counts.startSurprise(T, { id: lagos, branchId: LAG, name: 'Ikeja' }, [rice.id], ngozi);
      await repo(SurpriseCount).save({ tenantId: T, locationId: lagos, month: '2027-02', dueAt: new Date(), status: 'started', countId: s.id });
      const sheet: any = await counts.get(as(ngozi), s.id);
      await counts.save(as(ngozi), s.id, [{ id: sheet.lines[0].id, counted: 96 }] as any);
      await counts.submit(as(ngozi), s.id, {} as any);
      await expect(counts.approve(as(kemi), s.id)).rejects.toMatchObject(code('COUNT_OUTSIDE_ONLY'));
      await surprises.tick(); await surprises.tick();
      expect((await notices(amaka)).filter((x: string) => x === 'Goods are missing in the surprise count at Ikeja')).toHaveLength(1);
      await counts.approve(as(tunde), s.id);
      expect(await balance()).toEqual([96, 0]);
    });
    it('when only the owner is left, the owner is asked', async () => {
      await setRule(1);
      await db.query(`UPDATE users SET status = 'deactivated' WHERE id = ANY($1)`, [[kemi, musa, ngozi]]);
      await db.query(`UPDATE roles SET permissions = '[]'`);
      await repo(SurpriseCount).save({ tenantId: T, locationId: lagos, month: '2027-02', dueAt: noon('2027-02-03') });
      await surprises.tick(noon('2027-02-03'));
      expect((await repo(StockCount).find())[0].counterIds).toEqual([amaka]);
    });
  });

  describe('fixed prices', () => {
    let customer: Partner, seller: string, boss: string;
    beforeEach(async () => {
      rules = { fixedPrices: true };
      customer = await repo(Partner).save({ tenantId: T, code: 'CUS-1', name: 'Mama Ngozi Stores', type: 'business', isCustomer: true, status: 'active' });
      await repo(PartnerAddress).save({ tenantId: T, partnerId: customer.id, type: 'delivery', line1: '12 Market Road', city: 'Ikeja', state: 'Lagos', country: 'NG', isDefault: true });
      seller = await person('Bisi Ola', ['orders.create', 'orders.discount'], [LAG]); boss = await person('Halima Sani', ['orders.discount'], [LAG]);
    });
    const dto = (unitPrice: number, p = rice) => ({ branchId: LAG, customerId: customer.id, lines: [{ productId: p.id, quantity: 2, unitPrice, shipFromLocationId: lagos }] }) as any;
    const status = async (id: string) => (await repo(Order).findOneByOrFail({ id })).discountStatus;
    it('at the price or above it goes on; below it waits for somebody else', async () => {
      const ok = await orders.create(as(seller), dto(1000));
      expect((await orders.confirm(as(seller), ok.id)).status).toBe('confirmed');
      const low = await orders.create(as(seller), dto(900));
      expect(await status(low.id)).toBe('waiting');
      expect(await notices(boss)).toEqual([`${low.number} sells below the price`]);
      expect(await notices(seller)).toEqual([]);
      await expect(orders.confirm(as(boss), low.id)).rejects.toMatchObject(code('DISCOUNT_WAITING'));
      await expect(discounts.decide(as(seller), low.id, true, null, 'all')).rejects.toMatchObject(code('OWN_DISCOUNT'));
      await discounts.decide(as(boss), low.id, true, null, 'all');
      expect((await orders.confirm(as(seller), low.id)).status).toBe('confirmed');
    });
    it('approval is for these lines only: another price asks again, another field does not', async () => {
      const o = await orders.create(as(seller), dto(900));
      await discounts.decide(as(boss), o.id, true, null, 'all');
      await orders.update(as(seller), o.id, { lines: dto(900).lines, notes: 'Call first' } as any);
      expect(await status(o.id)).toBe('approved');
      await orders.update(as(seller), o.id, { lines: dto(800).lines } as any);
      expect(await status(o.id)).toBe('waiting');
      await discounts.decide(as(boss), o.id, false, 'Too low', 'all');
      await expect(orders.confirm(as(seller), o.id)).rejects.toMatchObject(code('DISCOUNT_REFUSED'));
      await orders.update(as(seller), o.id, { lines: dto(1000).lines } as any);
      expect((await orders.confirm(as(seller), o.id)).status).toBe('confirmed');
    });
    it('no price counts as below it, and a price that went up is seen at the end', async () => {
      const g = await orders.create(as(seller), dto(5000, garri));
      expect(await status(g.id)).toBe('waiting');
      const o = await orders.create(as(seller), dto(1000));
      await repo(Product).update({ id: rice.id }, { price: 1200 });
      await expect(orders.confirm(as(seller), o.id)).rejects.toMatchObject(code('DISCOUNT_WAITING'));
      expect(await status(o.id)).toBe('waiting');
      const seen: any = await discounts.about(as(boss), await orders.get(T, o.id));
      expect(seen).toMatchObject({ status: 'waiting', canDecide: true, pricedBy: 'Bisi Ola' });
    });
    it('switched off, nothing waits', async () => {
      rules = {};
      const o = await orders.create(as(seller), dto(1));
      expect((await orders.confirm(as(seller), o.id)).status).toBe('confirmed');
    });
  });

  describe("the customer's number", () => {
    const OLD = '+2348030000001', NEW = '+2348030000002', DRIVER = '+2348030000009';
    let c: Partner;
    beforeEach(async () => { rules = { codeToCustomer: true }; c = await repo(Partner).save({ tenantId: T, code: 'CUS-1', name: 'Mama Ngozi Stores', type: 'business', isCustomer: true, status: 'active', phone: OLD }); });
    const change = async (by: string, from: string | null, to: string | null) => { await phones.changed(as(by), c.id, from, to); await repo(Partner).update({ id: c.id }, { phone: to }); };
    const goesTo = (wanted: string | null) => phones.codeNumber(T, c.id, wanted);
    it("a number typed on the order is ignored unless it is the customer's", async () => {
      expect([await goesTo(DRIVER), await goesTo(null), await goesTo(OLD)]).toEqual([OLD, OLD, OLD]);
    });
    it('changed: the old one is used for a day, both sides are told, and only another owner may say it is right', async () => {
      await change(kemi, OLD, NEW);
      expect(await goesTo(NEW)).toBe(OLD);
      await phones.tellAbout(jobs[0].payload.id);
      expect(texts).toEqual([{ to: OLD, text: expect.stringContaining('ending 02') }]);
      expect(await notices(amaka)).toEqual(['The phone number of Mama Ngozi Stores was changed']);
      const id = (await phones.list(as(kemi), c.id)).data[0].id;
      await expect(phones.confirm(as(kemi), c.id, id)).rejects.toMatchObject(code('PHONE_CONFIRM_OWNER_ONLY'));
      await phones.confirm(as(amaka), c.id, id);
      expect(await goesTo(NEW)).toBe(NEW);
    });
    it('changing twice, or removing it first, does not get around it', async () => {
      await change(kemi, OLD, DRIVER); await change(kemi, DRIVER, NEW);
      expect(await goesTo(NEW)).toBe(OLD);
      await db.query('DELETE FROM phone_changes'); await repo(Partner).update({ id: c.id }, { phone: OLD });
      await change(kemi, OLD, null); await change(kemi, null, NEW);
      expect(await goesTo(NEW)).toBe(OLD);
    });
    it('after a day the new one counts; the first number ever is fine at once', async () => {
      await change(kemi, OLD, NEW);
      await db.query(`UPDATE phone_changes SET trusted_from = now() - interval '1 minute'`);
      expect(await goesTo(NEW)).toBe(NEW);
      await db.query('DELETE FROM phone_changes'); await repo(Partner).update({ id: c.id }, { phone: null });
      expect(await goesTo(DRIVER)).toBeNull();
      await change(kemi, null, NEW);
      expect(await goesTo(null)).toBe(NEW);
    });
    it('another number at a new address is not trusted either', async () => {
      await phones.changed(as(kemi), c.id, null, DRIVER);
      await repo(PartnerAddress).save({ tenantId: T, partnerId: c.id, type: 'delivery', line1: '1 Road', city: 'Ikeja', state: 'Lagos', country: 'NG', contactPhone: DRIVER, isDefault: true });
      expect(await goesTo(DRIVER)).toBe(OLD);
    });
  });

  it('the owners hear when a rule is loosened, and see where people are missing', async () => {
    await protection.rulesChanged(T, kemi, { lossOutside: { from: true, to: false }, surpriseCounts: { from: 4, to: 2 }, lossPhoto: { from: false, to: true } });
    expect((await repo(Notice).findOneByOrFail({ userId: amaka })).detail).toBe('Kemi Ade switched off or lowered: Approved outside the branch, Surprise counts (4 to 2).');
    await protection.rulesChanged(T, amaka, { fixedPrices: { from: true, to: false } });
    expect(await repo(Notice).count({ where: { userId: amaka } })).toBe(1);
    rules = { lossReports: true, lossOutside: true, fixedPrices: true };
    await db.query(`UPDATE users SET status = 'deactivated' WHERE id = ANY($1)`, [[amaka, tunde]]);
    const { branches, unpriced } = await protection.readiness(T);
    expect(unpriced).toBe(1);
    expect(branches.find((b) => b.id === LAG)).toMatchObject({ witnesses: ['Kemi Ade', 'Musa Bello', 'Ngozi Obi'], deciders: [], problems: ['Nobody outside this branch may approve damage and losses.', 'Nobody may approve discounts here.'] });
  });
});
