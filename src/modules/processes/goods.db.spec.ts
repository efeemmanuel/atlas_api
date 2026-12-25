/** Goods of a process against a real Postgres database (atlas_test_goods). Receipts, production, transfers, orders, shipments and adjustments are the real services. */
import { WAYBILL_ENTITIES } from '../waybills/waybill.entity';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { User } from '../auth/entities/user.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { AdjustmentsService } from '../inventory/adjustments.service';
import { AdjustmentReason, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine } from '../inventory/entities/documents.entity';
import { Batch, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { ReceiptsService } from '../inventory/receipts.service';
import { StockQueriesService } from '../inventory/stock-queries.service';
import { StockService } from '../inventory/stock.service';
import { Location, LocationStatus } from '../locations/entities/location.entity';
import { Order, OrderLine, OrderStatusHistory } from '../orders/order.entity';
import { OrdersService } from '../orders/orders.service';
import { AddressType, Partner, PartnerAddress } from '../partners/entities/partner.entity';
import { CustodyRecord } from '../pod/pod.entity';
import { ProductionReceipt } from '../production/production-receipt.entity';
import { ProductionService } from '../production/production.service';
import { Recipe } from '../production/recipe.entity';
import { RecipesService } from '../production/recipes.service';
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { SettingsService } from '../settings/settings.service';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { Transfer, TransferLine } from '../transfers/transfer.entity';
import { TransfersService } from '../transfers/transfers.service';
import { Role } from '../access/entities/role.entity';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { TenantModule } from '../settings/entities/tenant-module.entity';
import { MODULE_KEYS } from '../settings/catalog';
import { DayTotal } from '../facts/facts.entity';
import { Branch } from '../branches/entities/branch.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { GoodsKind, ProcessCount, ProcessGoods } from './goods.entity';
import { GoodsService } from './goods.service';
import { Process, ProcessRun, ProcessRunEvent, ProcessRunLink, ProcessRunStep, ProcessVersion } from './process.entity';
import { PlansService } from './plans.service';
import { ProcessesService } from './processes.service';
import { RunsService } from './runs.service';
import { AnalyticsService } from '../analytics/analytics.service';
import { WatchService } from './watch.service';
import { MatchingScope } from '../matching/matching.dto';
import { MatchingService } from '../matching/matching.service';

jest.setTimeout(180_000);
const T = randomUUID(), OTHER = randomUUID(), LAG = randomUUID(), ABJ = randomUUID();
const ada = { userId: randomUUID(), tenantId: T, email: 'ada@ezefoods.example.com' };

/** Prices aren't fixed here; protection.db.spec.ts tests that. */
const noDiscounts = { priced: async () => undefined, stops: async () => false, ask: async () => undefined } as any;

describe('Goods of a process (real database)', () => {
  let db: DataSource, matching: MatchingService;
  let production: ProductionService, receipts: ReceiptsService, adjustments: AdjustmentsService, transfers: TransfersService, orders: OrdersService, shipments: ShipmentsService;
  let milk: Product, rice: Product, pudding: Product, lagos: Location, ikeja: Location, abuja: Location, customer: Partner;
  let scope: 'all' | string[] = 'all';
  let logistics = false, runs: RunsService, goods: GoodsService, processId: string, tunde: any, bisi: any, halima: any, held: Map<string, Map<string, 'all' | string[]>>;
  const told: { to: string[]; title: string }[] = [];
  const audit = { record: jest.fn() } as unknown as AuditService;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_goods', [...WAYBILL_ENTITIES, 
      Role, RoleAssignment, PlatformAdmin, OrganisationSettings, TenantModule, DayTotal, Branch, Vehicle, Process, ProcessVersion, ProcessRun, ProcessRunStep, ProcessRunLink, ProcessRunEvent, ProcessCount, ProcessGoods,
      User, Driver, CustodyRecord, ProductionReceipt, Recipe, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine, AdjustmentReason, Transfer, TransferLine, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason,
      Order, OrderLine, OrderStatusHistory, Partner, PartnerAddress, Batch, StockMovement, StockBalance, Product, ProductCategory, Unit, Location, TenantSequence,
    ]);
    const products = {
      get: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      assertActiveProduct: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      findUnit: async (_t: string, code: string) => ({ code, allowsDecimals: false }),
    } as any;
    const place = async (_t: string, id: string) => db.getRepository(Location).findOneByOrFail({ id });
    const locations = { get: place, assertActiveLocation: place } as any;
    const settings = { getOperational: async () => ({ proofOfDeliveryRequired: false }), isModuleEnabled: async (_t: string, key: string) => key !== 'shipments' || logistics, getOrganisation: async () => ({ country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos' }), normalisePhone: SettingsService.prototype.normalisePhone } as any;
    const crew = { assertAssignable: async () => undefined, get: async () => ({ fullName: 'Musa Bello', registrationNumber: 'LND-482-XA' }), markOnTrip: async () => undefined, markAvailable: async () => undefined } as any;
    const partners = { assertActiveCustomer: async (_t: string, id: string) => db.getRepository(Partner).findOneByOrFail({ id }), assertActiveSupplier: async () => undefined } as any;
    const r = (e: any) => db.getRepository<any>(e);
    const sequences = new SequencesService(db);
    const stock = new StockService(products, r(Batch), audit);
    const queries = new StockQueriesService(db, r(StockMovement), r(Batch), locations, products);
    production = new ProductionService(db, r(ProductionReceipt), stock, locations, sequences, audit, new RecipesService(db, products, stock, {} as any, {} as any, audit, { add: async () => undefined } as any));
    receipts = new ReceiptsService(db, r(GoodsReceipt), r(GoodsReceiptLine), stock, locations, partners, sequences, audit);
    adjustments = new AdjustmentsService(db, r(StockAdjustment), r(StockAdjustmentLine), r(AdjustmentReason), stock, locations, products, sequences, audit);
    transfers = new TransfersService(stock, locations, products, sequences);
    orders = new OrdersService(db, r(Order), r(OrderLine), r(OrderStatusHistory), r(PartnerAddress), stock, queries, { get: async (_t: string, id: string) => ({ id, name: 'Lagos', status: 'active' }) } as any, partners, products, locations, settings, sequences, audit, noDiscounts);
    shipments = new ShipmentsService(db, r(Shipment), r(ShipmentLine), r(ShipmentEvent), r(ShipmentReason), orders, crew, crew, stock, locations, settings, sequences, audit, { tell: async () => undefined } as any);
    const access = { requireScope: async () => scope, getAccess: async () => new Map([['drivers.view', 'all']]) } as any;
    matching = new MatchingService(db, access, products, settings, audit);

    const product = (sku: string, name: string, extra: object) => db.getRepository(Product).save({ tenantId: T, sku, name, unitCode: 'CTN', ...extra } as any) as any;
    milk = await product('MILK', 'Peak Milk 24x170g', { isBatchTracked: true, hasExpiry: true });
    rice = await product('RICE', 'Ofada Rice 5kg', {});
    pudding = await product('PUD', 'Rice pudding', {});
    await db.getRepository(Recipe).save({ tenantId: T, productId: pudding.id, version: 1, status: 'active', makes: 1, allowance: 2, createdBy: ada.userId, lines: [{ productId: rice.id, quantity: 2, waste: 0 }, { productId: milk.id, quantity: 1, waste: 0 }] });
    const at = (code: string, name: string, branchId: string) => db.getRepository(Location).save({ tenantId: T, branchId, code, name, type: 'warehouse' as any, status: LocationStatus.ACTIVE });
    [lagos, ikeja, abuja] = [await at('LAG', 'Lagos Main', LAG), await at('IKJ', 'Ikeja Depot', LAG), await at('ABJ', 'Abuja Depot', ABJ)];
    customer = await db.getRepository(Partner).save({ tenantId: T, code: 'CUS-00001', name: 'Mama Ngozi Stores', type: 'business' as any, isCustomer: true, status: 'active' as any });
    await db.getRepository(PartnerAddress).save({ tenantId: T, partnerId: customer.id, type: AddressType.DELIVERY, line1: '12 Market Road', city: 'Ikeja', state: 'Lagos', country: 'NG', isDefault: true });
    await db.getRepository(User).save({ id: ada.userId, tenantId: T, email: ada.email, fullName: 'Ada Eze', passwordHash: 'x' } as any);
  });
  afterAll(() => db?.destroy());


  /** Tunde writes and opens nothing of his own; Ada opens and approves; Bisi counts. */
  const ALL = ['processes.view', 'processes.start', 'processes.open', 'processes.count', 'processes.approve', 'processes.close', 'processes.update', 'orders.view', 'shipments.view', 'private.costs'];
  const STEPS: [string, GoodsKind | null][] = [['Goods come in', 'in'], ['Count', 'count'], ['Move', 'move'], ['Order', null], ['Goods go out', 'out'], ['What is left', 'count']];
  const code = (c: string) => ({ response: expect.objectContaining({ code: c }) });
  type Run = Awaited<ReturnType<RunsService['get']>>;
  const draft = async (planned: number, more: object = {}, product = rice) => runs.start(tunde, { processId, branchId: LAG, title: 'Rice for the week', locationId: lagos.id, goods: planned ? [{ productId: product.id, planned }] : [], ...more } as any, 'all');
  const opened = async (planned: number, more: object = {}, product = rice) => runs.begin(ada, (await draft(planned, more, product)).id, 'all');
  const sheet = (r: Run, status = 'open') => { const s = r.counting!.sheets.find((x) => x.status === status); if (!s) throw Error(`No ${status} count at ${r.steps.find((x) => x.status === 'active')?.name}`); return s; };
  const count = (r: Run, quantity: number, user = bisi, more: object = {}, id = sheet(r).id) => goods.count(user, r.id, id, { lines: [{ productId: sheet(r).lines[0].productId, quantity, ...more }] });
  const agree = (r: Run, more: object = {}, user = ada) => goods.approve(user, r.id, sheet(r, 'counted').id, more);
  const both = async (r: Run, quantity: number, more: object = {}, batch: object = {}) => agree(await count(r, quantity, bisi, batch), more);
  const step = (r: Run, action: any, note?: string, user = ada) => runs.act(user, r.id, r.steps.find((s) => s.status === 'active')!.id, { action, note }, 'all');
  const order = async (quantity: number, from = lagos, product = rice) => {
    const o = await orders.create(ada, { branchId: from.branchId, customerPartnerId: customer.id, lines: [{ productId: product.id, shipFromLocationId: from.id, quantity, unitPrice: 100 }] } as any);
    await orders.confirm(ada, o.id);
    return o;
  };
  const link = (r: Run, o: { id: string }) => runs.link(ada, r.id, { recordType: 'order', recordId: o.id }, 'all');
  const onHand = async (location: Location, product = rice) => Number((await db.query(`SELECT coalesce(sum(on_hand),0) AS n FROM stock_balances WHERE location_id = $1 AND product_id = $2`, [location.id, product.id]))[0].n);
  /** Halima only looks, so nothing is hidden there. */
  const flow = async (r: Run) => (await runs.get(halima, r.id, 'all')).counting!.flow![0];
  const closesEverywhere = async () => { const s = (await matching.summary(ada, {} as MatchingScope)).sum; expect(s.unexplained).toBe(0); expect(s.warehouses + s.road + s.delivered + s.used + s.damaged + s.missing + s.sent).toBeCloseTo(s.total, 3); };

  beforeAll(async () => {
    const r = (e: any) => db.getRepository<any>(e);
    await r(OrganisationSettings).save({ tenantId: T, tradingName: 'Eze Foods', country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', language: 'en', settings: { approvals: 'all' } as any });
    for (const moduleKey of MODULE_KEYS) await r(TenantModule).save({ tenantId: T, moduleKey, enabled: true });
    for (const [id, name, c] of [[LAG, 'Lagos', 'LOS'], [ABJ, 'Abuja', 'ABJ']]) await r(Branch).save({ id, tenantId: T, name, code: c, status: 'active' });
    const admin = await r(Role).save({ tenantId: T, name: 'Administrator', isSystem: true });
    const person = async (fullName: string) => { const u = await r(User).save({ tenantId: T, email: `${fullName.split(' ')[0].toLowerCase()}@ezefoods.example.com`, fullName, passwordHash: 'x', status: 'active' }); return { userId: u.id, tenantId: T, email: u.email }; };
    [tunde, bisi] = [await person('Tunde Bello'), await person('Bisi Alade')];
    await db.query(`UPDATE users SET status = 'active'`);
    for (const u of [ada, tunde, bisi]) await r(RoleAssignment).save({ tenantId: T, userId: u.userId, roleId: admin.id });
    halima = await person('Halima Yusuf');
    held = new Map([ada, tunde, bisi].map((u) => [u.userId, new Map(ALL.map((k) => [k, 'all' as const]))]));
    held.set(halima.userId, new Map([['processes.view', 'all']]));
    const access: any = { getAccess: async (_t: string, u: string) => held.get(u), requireScope: async (u: any, p: string) => { const s = held.get(u.userId)!.get(p); if (!s) throw Error(`no ${p}`); return s; } };
    const settings: any = { isModuleEnabled: async (_t: string, key: string) => key !== 'shipments' || logistics };
    const sequences = new SequencesService(db);
    const processes = new ProcessesService(db, sequences, audit);
    runs = new RunsService(db, access, settings, sequences, audit, { get: () => '' } as any, new PlansService(db, access, settings, { plan: async () => null } as any), processes);
    const stock = (production as any).stock;
    goods = new GoodsService(db, runs, access, settings, stock, receipts, production, transfers, shipments, adjustments, { tell: async (_t: string, to: string[], what: any) => { if (to.length) told.push({ to, title: what.title }); } } as any);
    const p = await processes.create(ada, { name: 'Goods in to goods out', steps: STEPS.map(([name, g]) => ({ name, goods: g, ...(!g && { doneWhen: 'order_confirmed' as const }) })) });
    await processes.decide(tunde, p.id, p.versions[0].id, true, null);
    processId = p.id;
    await expect(processes.create(ada, { name: 'Wrong way round', steps: [{ name: 'Out', goods: 'out' }, { name: 'In', goods: 'in' }] })).rejects.toMatchObject(code('GOODS_FIRST'));
  });

  it('in a small team only a count that differs waits', async () => {
    const level = (approvals: string) => db.query(`UPDATE organisation_settings SET settings = jsonb_build_object('approvals', $1::text)`, [approvals]);
    held.set(halima.userId, new Map([['processes.view', 'all'], ['processes.count', 'all']])); // counts, and nothing else
    await level('important');
    try {
      let r = await draft(100);
      expect(r.status).toBe('running'); // nobody has to open it
      const before = await onHand(lagos);
      r = await count(r, 100, halima);
      expect(r.counting!.sheets[0]).toMatchObject({ status: 'approved', matched: true, approvedBy: null });
      expect(await onHand(lagos)).toBe(before + 100);
      r = await count(r, 99, halima);
      expect(r.counting!.sheets.at(-1)).toMatchObject({ status: 'counted' });
      expect(await onHand(lagos)).toBe(before + 100);
      const c = (await runs.get(ada, r.id, 'all')).counting!.sheets.at(-1)!;
      await goods.approve(tunde, r.id, c.id, { gapReason: 'Torn bag', payer: 'business' } as any);
      expect(await onHand(lagos)).toBe(before + 99);
      await db.query('DELETE FROM process_goods WHERE run_id = $1', [r.id]);
      await db.query('DELETE FROM process_counts WHERE run_id = $1', [r.id]);
      await db.query(`UPDATE process_runs SET status = 'cancelled' WHERE id = $1`, [r.id]);
    } finally {
      await level('all');
      held.set(halima.userId, new Map([['processes.view', 'all']]));
      await db.query(`TRUNCATE stock_movements, stock_balances, goods_receipts, stock_adjustments CASCADE`);
      told.length = 0;
    }
  });

  it('the whole way: in, counted, moved, ordered, out, and what is missing', async () => {
    const d = await draft(100);
    expect(d.status).toBe('planned');
    await expect(runs.begin(tunde, d.id, 'all')).rejects.toMatchObject(code('OWN_DRAFT'));
    let r = await runs.begin(ada, d.id, 'all');
    expect(r.status).toBe('running');

    // Whoever counts isn't told; whoever wrote it down can't count.
    const seen = await runs.get(bisi, r.id, 'all');
    expect(sheet(seen).lines[0].expected).toBeNull();
    expect(seen.goods[0].planned).toBeNull();
    expect((await runs.list(bisi, { page: 1, limit: 20 } as any, 'all')).data[0].goods[0].planned).toBeNull();
    expect(JSON.stringify(seen)).not.toMatch(/[: "]100[,}. "]/); // nowhere else either
    await expect(count(r, 98, tunde)).rejects.toMatchObject(code('KNOWS_THE_NUMBER'));
    await expect(count(r, 9.5)).rejects.toBeDefined();
    const waits = async (u: any) => (await runs.counting(u, 'all', 'all')).map((x) => x.status);
    expect([await waits(bisi), await waits(tunde)]).toEqual([['open'], []]);
    r = await count(r, 98);
    expect([await waits(bisi), await waits(tunde)]).toEqual([[], ['counted']]);
    expect(await onHand(lagos)).toBe(0); // nothing moves before somebody approves
    await expect(agree(r, {}, bisi)).rejects.toMatchObject(code('OWN_COUNT'));
    await expect(agree(r)).rejects.toMatchObject(code('REASON_NEEDED'));
    await expect(agree(r, { gapReason: 'Two not on the truck' })).rejects.toMatchObject(code('PAYER_NEEDED'));
    await expect(agree(r, { gapReason: 'Two not on the truck', payer: 'supplier' })).rejects.toMatchObject(code('PAYER_NAME_NEEDED'));
    r = await agree(r, { gapReason: 'Two not on the truck', payer: 'supplier', payerName: 'Kano Rice Mill', payAmount: 5000 });
    expect(await onHand(lagos)).toBe(98);
    expect(told.some((x) => x.title.startsWith('Goods are missing'))).toBe(true);

    // The approved number is what the next step expects.
    r = await count(r, 97);
    expect(sheet(r, 'counted').lines[0]).toMatchObject({ expected: 98, counted: 97, gap: -1 });
    r = await goods.sendBack(ada, r.id, sheet(r, 'counted').id, 'Look behind the door');
    const again = sheet(await runs.get(bisi, r.id, 'all'));
    expect(again.lines[0].expected).toBeNull();
    expect(again.rounds).toMatchObject([{ why: 'Look behind the door', lines: [] }]);
    r = await both(r, 98);
    expect(r.steps.map((s) => s.status)).toEqual(['done', 'done', 'active', 'waiting', 'waiting', 'waiting']);

    // Moved to Ikeja, counted when it leaves and when it arrives.
    const move = (quantity: number) => goods.move(ada, r.id, { fromLocationId: lagos.id, toLocationId: ikeja.id, lines: [{ productId: rice.id, quantity }] });
    await expect(move(99)).rejects.toMatchObject(code('NOT_THAT_MANY'));
    r = await move(40);
    await expect(move(60)).rejects.toMatchObject(code('NOT_THAT_MANY')); // 40 of them are promised to the first move
    r = await both(r, 40);
    expect(flowOf(await runs.get(ada, r.id, 'all'))).toBeNull(); // Ada could still count the arrival
    expect([await onHand(lagos), await onHand(ikeja)]).toEqual([58, 0]);
    await expect(step(r, 'done')).rejects.toMatchObject(code('COUNT_OPEN'));
    await expect(step(r, 'skip', 'No')).rejects.toMatchObject(code('COUNT_OPEN'));
    await expect(count(r, 40)).rejects.toMatchObject(code('KNOWS_THE_NUMBER')); // Bisi counted them away
    r = await goods.count(tunde, r.id, sheet(r).id, { lines: [{ productId: rice.id, quantity: 39 }] });
    r = await agree(r, { gapReason: 'One fell off', payer: 'person', payerName: 'Musa Sani', payAmount: 900 });
    expect(await onHand(ikeja)).toBe(39);
    expect(await flow(r)).toMatchObject({ came: 98, left: 97, missing: 1, onTheWay: 0 });
    r = await step(r, 'done');

    // An order for a wholesaler, out of the first warehouse. Without Logistics it ends at the gate.
    const o = await order(50);
    r = await link(r, o);
    expect(r.steps[4].status).toBe('active');
    expect(sheet(r).order).toMatchObject({ number: o.number });
    r = await both(r, 45, { gapReason: 'Five more tomorrow' });
    expect(await onHand(lagos)).toBe(13);
    expect((await orders.get(T, o.id)).status).toBe('partially_fulfilled');
    r = await goods.rest(ada, r.id, o.id);
    r = await both(r, 5);
    expect((await orders.get(T, o.id)).status).toBe('fulfilled');
    await expect(goods.rest(ada, r.id, o.id)).rejects.toMatchObject(code('ORDER_NOT_READY'));
    r = await step(r, 'done');

    // What is left, in both warehouses.
    const last = r.counting!.sheets.filter((s) => s.status === 'open');
    expect(last.map((s) => s.place).sort()).toEqual(['Ikeja Depot', 'Lagos Main']);
    for (const [place, quantity] of [['Lagos Main', 5], ['Ikeja Depot', 39]] as const) {
      r = await goods.count(bisi, r.id, last.find((s) => s.place === place)!.id, { lines: [{ productId: rice.id, quantity }] });
      r = await agree(r, quantity === 5 ? { gapReason: 'Not found', payer: 'business' } : {});
    }
    expect(await onHand(lagos)).toBe(5);
    expect(await flow(r)).toMatchObject({ expected: 100, came: 98, out: 50, missing: 4, left: 44, onTheWay: 0 });
    expect(r.status).toBe('running'); // stays open until somebody closes it
    expect(r.counting!.you.close).toBe(true);
    r = await goods.close(ada, r.id, 'Good week');
    expect(r).toMatchObject({ status: 'done', counting: { closedBy: 'Ada Eze' } });
    const paid = r.counting!.sheets.find((s) => s.payer === 'person')!;
    r = await goods.paid(ada, r.id, paid.id, true);
    expect(r.counting!.sheets.find((s) => s.id === paid.id)!.paidAt).not.toBeNull();
    const file = await runs.counts(ada, { page: 1, limit: 50 } as any, 'all');
    expect(file.data.filter((x: any) => x.gap !== 0)).toHaveLength(4);
    expect(file.data.find((x: any) => x.payer === 'supplier')).toMatchObject({ expected: 100, counted: 98, gap: -2, countedBy: 'Bisi Alade', approvedBy: 'Ada Eze', payAmount: 5000 });
    await closesEverywhere();
  });
  const flowOf = (r: Run) => r.counting!.flow;

  it('what is left joins the next process, stays apart, and leaves first', async () => {
    const before = (await runs.list(ada, { page: 1, limit: 20 } as any, 'all')).data[0];
    let r = await opened(20);
    r = await both(r, 20);
    await expect(goods.join(tunde, r.id, before.id)).rejects.toMatchObject(code('COUNT_OPEN')); // the count of what is there was already asked for
    r = await both(r, 20);
    expect((await goods.joinable(ada, r.id)).map((x: any) => [x.number, x.goods[0].quantity])).toEqual([[before.number, 44]]);
    r = await goods.join(tunde, r.id, before.id);
    expect(r.counting!.joins).toMatchObject([{ number: before.number, from: true, quantity: 44 }]);
    expect(await flow(r)).toMatchObject({ came: 20, joined: 44, left: 64 });
    await expect(goods.join(tunde, r.id, before.id)).rejects.toMatchObject(code('NOTHING_LEFT'));
    r = await step(r, 'skip', 'They stay here');
    r = await link(r, await order(8));
    r = await both(r, 8);
    const taken = await db.query(`SELECT origin_run_id AS o, sum(-quantity)::int AS n FROM process_goods WHERE run_id = $1 AND kind = 'out' GROUP BY 1`, [r.id]);
    expect(Object.fromEntries(taken.map((x: any) => [x.o, x.n]))).toEqual({ [before.id]: 5, [r.id]: 3 }); // five old ones were in Lagos
    const old = await runs.get(ada, before.id, 'all');
    expect(await flow(old)).toMatchObject({ passedOn: 44, left: 0 });
    r = await step(r, 'done');
    await expect(goods.close(ada, r.id, null)).rejects.toMatchObject(code('STEPS_LEFT'));
    await expect(runs.cancel(ada, r.id, 'Never mind', 'all')).rejects.toMatchObject(code('GOODS_MOVED'));
    await closesEverywhere();
  });

  it('goods made, with batches: the batch and its expiry date are counted in', async () => {
    let r = await opened(30, { comesFrom: 'made' }, milk);
    await expect(count(r, 30)).rejects.toMatchObject(code('BATCH_REQUIRED'));
    r = await goods.count(bisi, r.id, sheet(r).id, { lines: [{ productId: milk.id, quantity: 20, batchNumber: 'P-1', expiresAt: '2027-05-01' }, { productId: milk.id, quantity: 10, batchNumber: 'P-2', expiresAt: '2027-04-01' }] });
    r = await agree(r);
    expect(await onHand(lagos, milk)).toBe(30);
    r = await both(r, 28, { gapReason: 'Broken', payer: 'business' });
    r = await goods.move(ada, r.id, { fromLocationId: lagos.id, toLocationId: abuja.id, lines: [{ productId: milk.id, quantity: 12 }] });
    r = await both(r, 12);
    // A count at another branch: somebody there sees the process because of it.
    expect((await runs.list(tunde, { page: 1, limit: 20 } as any, [ABJ])).data.map((x: any) => x.id)).toContain(r.id);
    await expect(runs.get(tunde, r.id, [randomUUID()])).rejects.toMatchObject(code('RUN_NOT_FOUND'));
    held.get(tunde.userId)!.set('processes.count', [LAG]);
    await expect(goods.count(tunde, r.id, sheet(r).id, { lines: [{ productId: milk.id, quantity: 13 }] })).rejects.toMatchObject(code('COUNT_NOT_FOUND'));
    held.get(tunde.userId)!.set('processes.count', 'all');
    r = await goods.count(tunde, r.id, sheet(r).id, { lines: [{ productId: milk.id, quantity: 13 }] });
    await expect(agree(r, { gapReason: 'One more' })).rejects.toMatchObject(code('MORE_THAN_SENT'));
    r = await goods.sendBack(ada, r.id, sheet(r, 'counted').id, 'Count again');
    r = await goods.count(tunde, r.id, sheet(r).id, { lines: [{ productId: milk.id, quantity: 12 }] });
    r = await agree(r);
    expect([await onHand(lagos, milk), await onHand(abuja, milk)]).toEqual([16, 12]);
    await closesEverywhere();
  });

  it('goods already in the warehouse, and never twice', async () => {
    const free = (await onHand(lagos)) - Number((await db.query(`SELECT sum(quantity) AS n FROM process_goods WHERE product_id = $1 AND location_id = $2`, [rice.id, lagos.id]))[0].n);
    expect(free).toBe(0);
    let r = await opened(5, { comesFrom: 'stock' });
    r = await count(r, 5);
    await expect(agree(r)).rejects.toMatchObject(code('NOT_IN_STOCK'));
    await receipts.cameIn(ada, { locationId: lagos.id, lines: [{ productId: rice.id, quantity: 7 }] } as any);
    const had = await onHand(lagos);
    r = await agree(await runs.get(ada, r.id, 'all'));
    expect(await onHand(lagos)).toBe(had);
    expect((await flow(r)).came).toBe(5);
  });

  it('with Logistics a driver is chosen first, and the delivery goes on from there', async () => {
    logistics = true;
    let r = await opened(50);
    r = await both(r, 50);
    r = await both(r, 50);
    r = await step(r, 'skip', 'They stay here');
    const o = await order(30);
    r = await link(r, o);
    r = await count(r, 29);
    await expect(agree(r, { gapReason: 'Truck full' })).rejects.toMatchObject(code('DRIVER_FIRST'));
    const s = await shipments.create(ada, { orderId: o.id } as any);
    await shipments.assign(ada, s.id, { provision: 'internal' as any, driverId: randomUUID(), vehicleId: randomUUID() } as any);
    r = await agree(r, { gapReason: 'Truck full' });
    expect(r.counting!.orders[0]).toMatchObject({ shipmentId: s.id, shipmentStatus: 'dispatched' });
    expect(await flow(r)).toMatchObject({ out: 29, left: 21 });
    await closesEverywhere();
    logistics = false;
  });

  it('a surplus is found; the last count puts stock right; two at once count once', async () => {
    let r = await opened(10);
    r = await both(r, 12, { gapReason: 'The mill sent two more' });
    expect(await flow(r)).toMatchObject({ expected: 10, came: 12 });
    r = await count(r, 13);
    const id = sheet(r, 'counted').id, had = await onHand(lagos);
    const done = await Promise.allSettled([1, 2].map(() => goods.approve(ada, r.id, id, { gapReason: 'Found one' })));
    expect(done.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await onHand(lagos)).toBe(had + 1);
    r = await runs.get(ada, r.id, 'all');
    expect(await flow(r)).toMatchObject({ found: 1, left: 13 });
    await closesEverywhere();
  });

  it('a draft needs goods and a warehouse, and can be thrown away', async () => {
    await expect(draft(5, { locationId: null })).rejects.toMatchObject(code('WAREHOUSE_NEEDED'));
    const d = await draft(0);
    await expect(runs.begin(ada, d.id, 'all')).rejects.toMatchObject(code('GOODS_NEEDED'));
    await runs.syncAll();
    expect((await runs.get(ada, d.id, 'all')).status).toBe('planned'); // never opens by itself
    expect((await runs.cancel(ada, d.id, 'Written twice', 'all')).status).toBe('cancelled');
    const r = await opened(5);
    await expect(runs.change(ada, r.id, { title: 'More rice', locationId: lagos.id, goods: [{ productId: rice.id, planned: 9 }] } as any, 'all')).rejects.toMatchObject(code('GOODS_FIXED'));
  });

  it('who only counts learns no number but their own, until it is closed', async () => {
    const ngozi = { ...bisi, userId: randomUUID() };
    held.set(ngozi.userId, new Map(['processes.view', 'processes.count', 'orders.view'].map((k) => [k, 'all' as const])));
    // Ids and times hold digits of their own.
    const text = (x: unknown) => JSON.stringify(x).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d\d-\d\dT[\d:.]+Z/g, '');
    const looks = async (id: string) => text(await runs.get(ngozi, id, 'all'));
    const d = await draft(731);
    expect(await looks(d.id)).not.toContain('731');
    let r = await runs.begin(ada, d.id, 'all');
    r = await both(r, 729, { gapReason: 'Two not on the truck', payer: 'supplier', payerName: 'Kano Rice Mill', payAmount: 5000 });
    expect(await looks(r.id)).not.toMatch(/731|729|Kano/); // the next step expects 729
    r = await goods.count(ngozi, r.id, sheet(r).id, { lines: [{ productId: rice.id, quantity: 729 }] });
    expect(r.counting!.sheets.at(-1)!.lines[0]).toMatchObject({ counted: 729, expected: null, gap: null });
    r = await agree(await runs.get(ada, r.id, 'all'));
    r = await step(r, 'skip', 'It stays here');
    await link(r, await order(312));
    r = await runs.get(ada, r.id, 'all');
    const mine = await runs.get(ngozi, r.id, 'all');
    expect([mine.counting!.flow, mine.goods[0].planned, mine.counting!.orders[0].stillToGo]).toEqual([null, null, null]);
    expect(text(mine)).not.toContain('312');
    expect((await runs.list(ngozi, { page: 1, limit: 20 } as any, 'all')).data.find((x: any) => x.id === r.id)!.goods[0].planned).toBeNull();
    expect(r.counting!.flow).toMatchObject([{ came: 729 }]); // whoever approves sees it
    r = await both(r, 312);
    r = await step(r, 'done');
    r = await both(r, 417);
    r = await goods.close(ada, r.id, null);
    expect((await runs.get(ngozi, r.id, 'all')).counting!.flow).toMatchObject([{ expected: 731, came: 729, out: 312, left: 417 }]);
  });

  describe('what the past says', () => {
    let watch: WatchService, week: string, runNo = 0;
    const DAY = 86_400_000;
    const at = (days: number) => new Date(Date.now() + days * DAY);
    const plain = (days: number) => at(days).toISOString().slice(0, 10);
    /** A closed process of long ago: opened, in after `inDays`, counted a day later, closed. */
    const closed = async (began: Date, o: { inDays?: number; came?: number; missing?: number; short?: number; branchId?: string; process?: string } = {}) => {
      const { inDays = 2, came = 100, missing = 0, short = 0, branchId = LAG, process = week } = o, r = (e: any) => db.getRepository<any>(e), t = (d: number) => new Date(+began + d * DAY);
      const run = await r(ProcessRun).save({ tenantId: T, number: `OLD-${++runNo}`, processId: process, versionId: randomUUID(), branchId, title: 'Rice', status: 'done', hasGoods: true, begunAt: began, finishedAt: t(inDays + 1), goods: [], startedBy: tunde.userId });
      const [a, b] = await r(ProcessRunStep).save([['Goods come in', 0, inDays], ['Count', inDays, inDays + 1]].map(([name, from, to], position) => ({ tenantId: T, runId: run.id, position, name, status: 'done', startedAt: t(from as number), doneAt: t(to as number) })));
      const line = (expected: number, counted: number) => [{ productId: rice.id, name: rice.name, unit: 'CTN', batched: false, expires: false, expected, counted }];
      const base = { tenantId: T, runId: run.id, status: 'approved', locationId: branchId === LAG ? lagos.id : abuja.id, branchId };
      await r(ProcessCount).save([{ ...base, stepId: a.id, kind: 'in', lines: line(came + short, came), countedAt: t(inDays - 0.25), approvedAt: t(inDays) }, { ...base, stepId: b.id, kind: 'count', lines: line(came, came - missing), countedAt: t(inDays + 0.75), approvedAt: t(inDays + 1), ...(missing && { rounds: [{ lines: [], by: null, at: '', sentBackBy: '', why: 'Again' }] }) }]);
      return run;
    };
    const goodsOut = (product: Product, perDay: number, days: number) => db.getRepository(DayTotal).save(Array.from({ length: days }, (_, i) => ({ tenantId: T, source: 'test', day: plain(-1 - i), kind: 'stock.issue', branchId: LAG, productId: product.id, count: 1, quantity: -perDay, amount: 0 })) as any);
    const says = (x: { says: { key: string }[] }) => x.says.map((y) => y.key.split(':')[0]);

    beforeAll(async () => {
      const access: any = { getAccess: async (_t: string, u: string) => held.get(u) };
      watch = new WatchService(db, runs, access, { isModuleEnabled: async () => true } as any, new AnalyticsService(db));
      const p = await (runs as any).processes.create(ada, { name: 'Weekly rice', steps: [{ name: 'Goods come in', goods: 'in' }, { name: 'Count', goods: 'count' }] });
      await (runs as any).processes.decide(tunde, p.id, p.versions[0].id, true, null);
      week = p.id;
    });
    const fresh = async (planned = 100, more: object = {}) => { const d = await draft(planned, { processId: week, ...more }); return runs.begin(ada, d.id, 'all'); };

    it('says nothing it cannot know: no past, no times', async () => {
      const r = await fresh();
      const x = await watch.of(ada, r.id, 'all');
      expect(x.finish).toEqual({ at: null, unknown: ['Goods come in', 'Count'], past: 0 });
      expect(says(x)).toEqual([]);
      await runs.cancel(ada, r.id, 'Only a test', 'all');
    });

    it('when it should finish, which step takes long, and what is waiting', async () => {
      for (const d of [-40, -33, -26]) await closed(at(d), { missing: 1 });
      const r = await fresh(100, { dueOn: plain(1) });
      let x = await watch.of(ada, r.id, 'all');
      expect(+x.finish!.at!).toBeCloseTo(+at(3), -5); // two days to come in, one to count
      expect(x).toMatchObject({ finish: { unknown: [], past: 3 }, steps: [{ usual: 2 * 1440, times: 3 }, { usual: 1440, times: 3 }] });
      expect(x.says[0]).toMatchObject({ key: 'late', tone: 'warn', text: expect.stringMatching(/, 2 days late\.$/) });
      // Four days at a step that takes two; the rest still takes its day.
      await db.query(`UPDATE process_run_steps SET started_at = now() - interval '4 days' WHERE run_id = $1 AND position = 0`, [r.id]);
      await db.query(`UPDATE process_runs SET due_on = NULL WHERE id = $1`, [r.id]);
      x = await watch.of(ada, r.id, 'all');
      expect(+x.finish!.at!).toBeCloseTo(+at(1), -5);
      expect(x.says).toEqual([expect.objectContaining({ key: expect.stringMatching(/^slow/), why: '4 days so far. It usually takes 2 days, going by the last 3.' })]); // Ada could still count these goods
      expect((await watch.of(halima, r.id, 'all')).says.at(-1)).toMatchObject({ key: 'watch', why: expect.stringContaining('3 of the last 3 counts') });
      await count(r, 100);
      await db.query(`UPDATE process_counts SET counted_at = now() - interval '5 hours' WHERE run_id = $1`, [r.id]);
      expect(says(await watch.of(ada, r.id, 'all'))).toContain('approve');
    });

    it('compares what is missing with what usually is, and never tells whoever only counts', async () => {
      const r = await fresh();
      let y = await both(await runs.get(ada, r.id, 'all'), 100);
      y = await both(y, 90, { gapReason: 'Not there', payer: 'business' });
      const x = await watch.of(halima, r.id, 'all');
      expect(x.loss).toEqual({ came: 100, missing: 10, share: 0.1, usual: 0.01, past: 3 });
      expect(x.says[0]).toMatchObject({ key: 'loss', tone: 'bad', text: 'More is missing than usual: 10% of what came in.', why: 'In the last 3 of these it was 1%.' });
      expect(x.next).toBeNull(); // Halima may not see stock
      const ngozi = { ...bisi, userId: randomUUID() };
      held.set(ngozi.userId, new Map(['processes.view', 'processes.count', 'inventory.view'].map((k) => [k, 'all' as const])));
      expect(await watch.of(ngozi, r.id, 'all')).toMatchObject({ loss: null, next: null, says: [] });
      await expect(watch.of(ada, r.id, [ABJ])).rejects.toMatchObject(code('RUN_NOT_FOUND'));
    });

    it('when to start the next batch, and how much', async () => {
      const beans = await db.getRepository(Product).save({ tenantId: T, sku: 'BEANS', name: 'Beans 5kg', unitCode: 'CTN' } as any) as any as Product;
      let r = await runs.begin(ada, (await draft(300, { processId: week }, beans)).id, 'all');
      r = await both(r, 300);
      held.get(halima.userId)!.set('inventory.view', [LAG]);
      const next = async () => (await watch.of(halima, r.id, 'all')).next![0];
      expect(await next()).toMatchObject({ free: 300, coming: 0, perWeek: null, startBy: null });
      // 10 a day for 28 days: 70 a week, so 300 lasts 30 days.
      await goodsOut(beans, 10, 28);
      const n = await next(), today = (await new AnalyticsService(db).context(T, 'all', {})).today;
      const plus = (d: number) => new Date(Date.parse(today) + d * DAY).toISOString().slice(0, 10);
      const takes = Math.ceil(n.takesDays!);
      expect(n).toMatchObject({ perWeek: 70, runsOutOn: plus(30), startBy: plus(30 - takes - 2), quantity: 280, lastsDays: 28 });
      expect((await watch.of(halima, r.id, 'all')).says.at(-1)).toMatchObject({ key: `next:${beans.id}`, tone: 'info', text: expect.stringContaining('Start the next batch of Beans 5kg by') });
      // One that is already drafted counts as on its way.
      await draft(70, { processId: week }, beans);
      expect(await next()).toMatchObject({ coming: 70, runsOutOn: plus(37) });
    });

    it('adds closed processes up for analytics, by branch and by day', async () => {
      const long = new Date('2025-03-10T10:00:00Z');
      await closed(long, { missing: 5, short: 3 });
      await closed(long, { inDays: 4, missing: 0 });
      await closed(long, { inDays: 6, came: 200, missing: 1 });
      await closed(long, { inDays: 1, branchId: ABJ, missing: 50 });
      const c = (branches: string[] | null, from = '2025-03-01', to = '2025-03-31') => ({ since: '2025-01-01', comparable: true, tenantId: T, currency: 'NGN', timezone: 'Africa/Lagos', today: to, period: { from, to }, before: { from: '2025-02-01', to: '2025-02-28' }, by: 'day' as const, branches });
      const x = await watch.summary(c([LAG]), true);
      expect(x.now).toMatchObject({ closed: 3, days: 5, counts: 6, recounted: 2, approveHours: 6, came: 400, missing: 6, short: 3, share: 0.015 });
      expect(x.before).toMatchObject({ closed: 0, days: null, share: null });
      expect(x.templates).toMatchObject([{ id: week, closed: 3, missing: 6 }]);
      expect(x.steps).toMatchObject([{ step: 'Goods come in', times: 3, minutes: 4 * 1440, planned: null }, { step: 'Count', minutes: 1440 }]);
      expect(x.places).toEqual([{ id: lagos.id, name: 'Lagos Main', counts: 3, short: 2, missing: 6 }]);
      expect((await watch.summary(c(null), true)).now).toMatchObject({ closed: 4, missing: 56 });
      expect((await watch.summary({ ...c(null), tenantId: OTHER }, true)).now).toMatchObject({ closed: 0, came: 0 });
      // The last day counts whole, the day after doesn't.
      expect((await watch.summary(c([LAG], '2025-03-01', '2025-03-13'), true)).now.closed).toBe(1);
      // Only the branches where every right holds.
      const may = (more: [string, any][]) => { const u = { ...bisi, userId: randomUUID() }; held.set(u.userId, new Map([['analytics.view', 'all'], ['analytics.stock', 'all'], ['processes.view', [LAG, ABJ]], ...more] as any)); return u; };
      const q = { from: '2025-03-01', to: '2025-03-31' } as any;
      expect((await watch.figures(may([]), q)).now.closed).toBe(4);
      expect((await watch.figures(may([]), q, [ABJ])).now.closed).toBe(1);
      expect((await watch.figures(may([['analytics.view', [LAG]], ['processes.view', [ABJ]]]), q)).now.closed).toBe(0);
      const without = await watch.summary(c([LAG]), false);
      expect(without.places).toBeNull();
      expect(JSON.stringify(without)).not.toMatch(/missing|came|share/);
    });
  });
});
