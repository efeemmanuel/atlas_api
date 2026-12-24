/**
 * Goods matching against a real Postgres database (atlas_test_matching). Production, receipts, transfers, orders, shipments and adjustments are the real services,
 * with losses planted at every place goods can go missing.
 */
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { FileFormatParam } from '../../common/bulk/bulk-routes';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { User } from '../auth/entities/user.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { ChainViewService } from '../custody/chain-view.service';
import { Handover } from '../custody/handover.entity';
import { AdjustmentsService } from '../inventory/adjustments.service';
import { AdjustmentReason, AdjustmentType, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine } from '../inventory/entities/documents.entity';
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
import { MatchingScope } from './matching.dto';
import { MatchingService, Sum } from './matching.service';

jest.setTimeout(180_000);
const T = randomUUID(), OTHER = randomUUID(), LAG = randomUUID(), ABJ = randomUUID();
const ada = { userId: randomUUID(), tenantId: T, email: 'ada@ezefoods.example.com' };

/** Prices aren't fixed here; protection.db.spec.ts tests that. */
const noDiscounts = { priced: async () => undefined, stops: async () => false, ask: async () => undefined } as any;

describe('Goods matching (real database)', () => {
  let db: DataSource, matching: MatchingService, view: ChainViewService;
  let production: ProductionService, receipts: ReceiptsService, adjustments: AdjustmentsService, transfers: TransfersService, orders: OrdersService, shipments: ShipmentsService;
  let milk: Product, rice: Product, pudding: Product, lagos: Location, ikeja: Location, abuja: Location, customer: Partner, reasons: Record<string, string>;
  let scope: 'all' | string[] = 'all';
  const audit = { record: jest.fn() } as unknown as AuditService;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_matching', [
      User, Driver, Handover, CustodyRecord, ProductionReceipt, Recipe, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine, AdjustmentReason, Transfer, TransferLine, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason,
      Order, OrderLine, OrderStatusHistory, Partner, PartnerAddress, Batch, StockMovement, StockBalance, Product, ProductCategory, Unit, Location, TenantSequence,
    ]);
    const products = {
      get: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      assertActiveProduct: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      findUnit: async (_t: string, code: string) => ({ code, allowsDecimals: false }),
    } as any;
    const place = async (_t: string, id: string) => db.getRepository(Location).findOneByOrFail({ id });
    const locations = { get: place, assertActiveLocation: place } as any;
    const settings = { getOperational: async () => ({ proofOfDeliveryRequired: false }), isModuleEnabled: async (_t: string, key: string) => key !== 'counts', getOrganisation: async () => ({ country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos' }), normalisePhone: SettingsService.prototype.normalisePhone } as any;
    const crew = { assertAssignable: async () => undefined, get: async () => ({ fullName: 'Musa Bello', registrationNumber: 'LND-482-XA' }), markOnTrip: async () => undefined, markAvailable: async () => undefined } as any;
    const partners = { assertActiveCustomer: async (_t: string, id: string) => db.getRepository(Partner).findOneByOrFail({ id }), assertActiveSupplier: async () => undefined } as any;
    const r = (e: any) => db.getRepository<any>(e);
    const sequences = new SequencesService(db);
    const stock = new StockService(products, r(Batch), audit);
    const queries = new StockQueriesService(db, r(StockMovement), r(Batch), locations, products);
    production = new ProductionService(db, r(ProductionReceipt), stock, locations, sequences, audit, new RecipesService(db, products, stock, settings, {} as any, {} as any, audit, { add: async () => undefined } as any));
    receipts = new ReceiptsService(db, r(GoodsReceipt), r(GoodsReceiptLine), stock, locations, partners, sequences, audit);
    adjustments = new AdjustmentsService(db, r(StockAdjustment), r(StockAdjustmentLine), r(AdjustmentReason), stock, locations, products, sequences, audit);
    transfers = new TransfersService(db, r(Transfer), r(TransferLine), stock, queries, locations, products, sequences, audit);
    orders = new OrdersService(db, r(Order), r(OrderLine), r(OrderStatusHistory), r(PartnerAddress), stock, queries, { get: async (_t: string, id: string) => ({ id, name: 'Lagos', status: 'active' }) } as any, partners, products, locations, settings, sequences, audit, noDiscounts);
    shipments = new ShipmentsService(db, r(Shipment), r(ShipmentLine), r(ShipmentEvent), r(ShipmentReason), orders, transfers, crew, crew, stock, locations, settings, sequences, audit, { tell: async () => undefined } as any);
    const access = { requireScope: async () => scope, getAccess: async () => new Map([['drivers.view', 'all']]) } as any;
    matching = new MatchingService(db, access, products, settings, audit);
    view = new ChainViewService(db);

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
    reasons = Object.fromEntries((await adjustments.listReasons(T)).map((x) => [x.name, x.id]));
  });
  afterAll(() => db?.destroy());

  const make = async (quantity: number, batchNumber = 'M-01', location = lagos) => (await production.create(ada, { locationId: location.id, productId: milk.id, quantity, batchNumber, expiresAt: '2027-12-31' } as any)) as any;
  const buy = async (quantity: number, location = lagos) => {
    const g = await receipts.create(ada, { locationId: location.id, lines: [{ productId: rice.id, quantity }] } as any);
    return receipts.post(ada, g.id);
  };
  const adjust = (type: AdjustmentType, product: Product, location: Location, quantity: number, reason: string, batchId?: string) =>
    adjustments.create(ada, { locationId: location.id, type, reasonId: reasons[reason], lines: [{ productId: product.id, batchId, ...(type === AdjustmentType.COUNT ? { countedQuantity: quantity } : { quantity }) }] } as any);
  const send = async (product: Product, from: Location, to: Location, quantity: number, batchId?: string) => {
    const t = await transfers.create(ada, { sourceLocationId: from.id, destinationLocationId: to.id, lines: [{ productId: product.id, batchId, quantity, batchOverrideReason: 'Asked for by the shop' }] } as any);
    await transfers.confirm(ada, t.id);
    await transfers.dispatch(ada, t.id, {} as any);
    return t;
  };
  const receive = (t: any, quantity?: number) => transfers.receive(ada, t.id, { ...(quantity !== undefined && { lines: [{ lineId: t.lines[0].id, quantity, shortfallReason: 'Not on the truck' }] }) } as any, 'all', 'all');
  const load = async (product: Product, from: Location, quantity: number) => {
    const o = await orders.create(ada, { branchId: from.branchId, customerPartnerId: customer.id, lines: [{ productId: product.id, shipFromLocationId: from.id, quantity, unitPrice: 100 }] } as any);
    await orders.confirm(ada, o.id);
    const s = await shipments.create(ada, { orderId: o.id } as any);
    await shipments.assign(ada, s.id, { provision: 'internal' as any, driverId: randomUUID(), vehicleId: randomUUID() } as any);
    await shipments.dispatch(ada, s.id, undefined);
    return s;
  };
  const deliver = (s: any, quantity?: number) => shipments.deliver(ada, s.id, { ...(quantity !== undefined && { lines: [{ lineId: s.lines[0].id, quantity }] }) } as any);
  const fail = async (s: any) => {
    const [reason] = await db.getRepository(ShipmentReason).find({ where: { tenantId: T, kind: 'failure' as any } }).then((x) => (x.length ? x : shipments.listReasons(T).then((all: any[]) => all.filter((y) => y.kind === 'failure'))));
    await shipments.fail(ada, s.id, reason.id, undefined);
  };
  const sum = async (q: MatchingScope = {}) => (await matching.summary(ada, q)).sum;
  const closes = (s: Sum) => expect(s.warehouses + s.road + s.delivered + s.used + s.damaged + s.missing + s.sent).toBeCloseTo(s.total, 3);

  it('1,000 made: finds every carton, wherever it went missing', async () => {
    await make(1000);
    const [batch] = await db.getRepository(Batch).find({ where: { productId: milk.id } });
    const arrived = await send(milk, lagos, abuja, 200, batch.id);
    await receive(arrived, 198); // 2 gone on the way
    await send(milk, lagos, ikeja, 50, batch.id); // still on the road
    await deliver(await load(milk, lagos, 100), 97); // 3 short at the customer's door
    await load(milk, lagos, 30); // on the road
    await adjust(AdjustmentType.DAMAGE, milk, lagos, 5, 'Damaged', batch.id);
    await adjust(AdjustmentType.LOSS, milk, lagos, 1, 'Theft or loss', batch.id);
    await adjust(AdjustmentType.COUNT, milk, lagos, 610, 'Stock count', batch.id); // 614 in the system
    const lost = await load(milk, lagos, 10);
    await fail(lost);
    await shipments.returnGoods(ada, lost.id, undefined, true, 'Fell in the water');
    const back = await load(milk, lagos, 20);
    await fail(back);
    await shipments.returnGoods(ada, back.id, lagos.id, false, undefined);

    const { data, total } = await matching.list(ada, { sort: 'missing', page: 1, limit: 20 });
    expect(total).toBe(1);
    expect(data[0]).toMatchObject({ name: 'Peak Milk 24x170g', made: 1000, total: 1000, warehouses: 798, road: 80, delivered: 97, damaged: 15, missing: 10, sent: 0, unexplained: 0, rate: 1 });

    const s = await matching.summary(ada, { productId: milk.id });
    closes(s.sum);
    expect(s.counts).toEqual({ short: 1, damaged: 1, road: 1, matched: 0, unexplained: 0 });
    const missing = Object.fromEntries(s.stages.filter((x) => x.kind === 'missing').map((x) => [x.stage, x.quantity]));
    expect(missing).toEqual({ transfer: 2, delivery: 3, recorded: 1, count: 4 });
    expect(s.places).toEqual([expect.objectContaining({ name: 'Lagos Main', missing: 8, damaged: 15 }), expect.objectContaining({ name: 'Abuja Depot', missing: 2 })]);
    expect(s.months).toMatchObject([{ missing: 10, damaged: 15 }]);
  });

  it('every number opens its records, with who and why', async () => {
    const records = async (kind: any, extra = {}) => matching.records(ada, { kind, productId: milk.id, page: 1, limit: 10, ...extra });
    for (const kind of ['in', 'warehouses', 'road', 'delivered', 'damaged', 'missing'] as const) {
      const s = await sum({ productId: milk.id });
      expect((await records(kind)).data.reduce((t, r) => t + r.quantity, 0)).toBe(kind === 'in' ? s.made : s[kind]);
    }
    const short = await records('missing', { stage: 'transfer' });
    expect(short).toMatchObject({ total: 1, data: [{ quantity: 2, docType: 'transfer', reason: 'Not on the truck', location: 'Abuja Depot', by: 'Ada Eze', batchNumber: 'M-01' }] });
    expect(short.data[0].docNumber).toMatch(/^TRF?-?\w+/);
    expect((await records('missing', { limit: 2, page: 2 })).data).toHaveLength(2);
  });

  it('per branch, what went to another branch is not missing', async () => {
    const abj = await sum({ branchId: ABJ });
    expect(abj).toMatchObject({ made: 0, arrived: 200, total: 200, warehouses: 198, missing: 2, unexplained: 0 });
    closes(abj);
    const lag = await sum({ branchId: LAG });
    expect(lag).toMatchObject({ made: 1000, sent: 200, road: 80, missing: 8, unexplained: 0 });
    closes(lag);
    scope = [ABJ]; // somebody who may see Abuja only
    expect(await sum()).toMatchObject({ total: 200, made: 0 });
    expect(await sum({ branchId: LAG })).toMatchObject({ total: 0 });
    expect((await matching.records(ada, { kind: 'missing', page: 1, limit: 10 })).total).toBe(1);
    scope = 'all';
  });

  it('a delivery with several batches: the sum is right, and the record says the batch is a guess', async () => {
    await make(10, 'M-00', ikeja);
    await db.getRepository(Batch).update({ batchNumber: 'M-00' }, { expiresAt: '2027-01-01' });
    await make(10, 'M-02', ikeja);
    const s = await load(milk, ikeja, 15);
    await deliver(s, 12);
    const rows = (await matching.list(ada, { productId: milk.id, sort: 'name', page: 1, limit: 20 }, 'batch')).data;
    expect(rows.find((r) => r.batchNumber === 'M-00')).toMatchObject({ made: 10, delivered: 10, missing: 0 });
    expect(rows.find((r) => r.batchNumber === 'M-02')).toMatchObject({ made: 10, delivered: 2, missing: 3, warehouses: 5 });
    const [r] = (await matching.records(ada, { kind: 'missing', batchId: rows.find((x) => x.batchNumber === 'M-02')!.batchId, page: 1, limit: 5 })).data;
    expect(r.reason).toMatch(/several batches/);
  });

  it('the journey of a batch shows purchases, corrections and returns too', async () => {
    const [batch] = await db.getRepository(Batch).find({ where: { batchNumber: 'M-01' } });
    const trail = await view.batch(T, batch.id);
    expect(trail.steps[0]).toMatchObject({ step: 'produced', quantity: 1000 });
    expect(trail.steps.filter((x) => x.step === 'taken off').map((x) => x.gap)).toEqual([-5, -1, -4]);
    expect(trail.steps.find((x) => x.step === 'back in stock')).toMatchObject({ quantity: 20, doc: { type: 'shipment' } });
    expect((await view.batch(T, batch.id, [ABJ])).steps.map((x) => x.step)).toEqual(['sent', 'received']);
  });

  it('materials show as used, and come back when the record is voided', async () => {
    await buy(20);
    const [r0, m0] = [await sum({ productId: rice.id }), await sum({ productId: milk.id })];
    const p = await production.create(ada, { locationId: lagos.id, productId: pudding.id, quantity: 5 } as any);
    const r1 = await sum({ productId: rice.id });
    expect(r1).toMatchObject({ used: r0.used + 10, warehouses: r0.warehouses - 10, missing: r0.missing, unexplained: 0 });
    closes(r1);
    expect((await matching.records(ada, { kind: 'used', productId: rice.id, page: 1, limit: 5 })).data).toMatchObject([{ quantity: 10, docType: 'production_receipt', docNumber: p.number }]);
    expect((await view.batch(T, p.materials[1].batches[0].batchId!)).steps.pop()).toMatchObject({ step: 'used to make something', reference: p.number, quantity: 5, gap: null });
    await production.void(ada, p.id, 'Wrong product');
    expect(await sum({ productId: rice.id })).toMatchObject({ used: r0.used, warehouses: r0.warehouses, unexplained: 0 });
    expect(await sum({ productId: milk.id })).toMatchObject(m0);
    expect((await sum({ productId: pudding.id })).total).toBe(0);
  });

  it('a voided record stops counting', async () => {
    const before = await sum({ productId: rice.id });
    const g = await buy(40);
    expect((await sum({ productId: rice.id })).bought).toBe(before.bought + 40);
    await receipts.void(ada, g.id, 'Wrong supplier');
    expect(await sum({ productId: rice.id })).toMatchObject({ bought: before.bought, unexplained: 0 });
  });

  it('stock changed behind the back of Atlas shows as not explained', async () => {
    const [b] = await db.getRepository(StockBalance).find({ where: { productId: milk.id, locationId: abuja.id } });
    await db.query('UPDATE stock_balances SET on_hand = on_hand - 7 WHERE id = $1', [b.id]);
    expect(await sum()).toMatchObject({ unexplained: 7 });
    expect((await matching.list(ada, { show: 'unexplained', sort: 'missing', page: 1, limit: 20 })).total).toBe(1);
    await db.query('UPDATE stock_balances SET on_hand = on_hand + 7 WHERE id = $1', [b.id]);
    const [line] = await db.query(`SELECT l.id FROM shipment_lines l JOIN shipments s ON s.id = l.shipment_id WHERE s.status = 'dispatched' LIMIT 1`);
    await db.query(`UPDATE shipment_lines SET batches = '[]' WHERE id = $1 RETURNING id`, [line.id]);
    expect((await sum()).unexplained).toBe(30);
    await db.query(`UPDATE shipment_lines SET batches = $2 WHERE id = $1`, [line.id, JSON.stringify([{ batchId: (await db.getRepository(Batch).findOneByOrFail({ batchNumber: 'M-01' })).id, quantity: 30 }])]);
    expect((await sum()).unexplained).toBe(0);
  });

  it('whatever happens, in whatever order, the sum closes: in all, per branch, per warehouse, per batch and per period', async () => {
    // The same "random" run every time.
    let seed = 20261224;
    const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const pick = <X>(xs: X[]) => xs[random(xs.length)];
    const places = [lagos, ikeja, abuja];
    const onTheWay: any[] = [], moving: { t: any; quantity: number }[] = [];
    await buy(500, lagos); await buy(300, ikeja); await buy(300, abuja);
    let done = 0;
    const cooked: any[] = [];
    for (let i = 0; i < 160; i++) {
      const product = pick([milk, rice, rice]), at = pick(places), n = 1 + random(12);
      const to = pick(places.filter((x) => x !== at));
      const batches = product === milk ? await db.getRepository(StockBalance).find({ where: { productId: milk.id, locationId: at.id } }) : [];
      const batchId = pick(batches.filter((b) => b.onHand - b.reserved > 12))?.batchId ?? undefined;
      if (product === milk && !batchId) { await make(40, `R-${random(5)}`, at); continue; }
      const steps = [
        () => (product === milk ? make(n, `R-${random(5)}`, at) : buy(n, at)),
        async () => { const x = await load(product, at, n); onTheWay.push(x); },
        async () => { const t = await send(product, at, to, n, batchId); moving.push({ t, quantity: n }); },
        async () => { const x = onTheWay.shift(); if (x) await deliver(x, pick([undefined, Math.max(0, x.lines[0].quantityPlanned - random(3))])); },
        async () => { const x = moving.shift(); if (x) await receive(x.t, pick([undefined, Math.max(0, x.quantity - 1 - random(2))])); },
        async () => { const x = onTheWay.shift(); if (x) { await fail(x); const writeOff = random(2) === 0; await shipments.returnGoods(ada, x.id, writeOff ? undefined : pick(places).id, writeOff, undefined); } },
        () => adjust(pick([AdjustmentType.DAMAGE, AdjustmentType.LOSS, AdjustmentType.FOUND]), product, at, 1 + random(3), pick(['Damaged', 'Expired', 'Theft or loss', 'Data entry correction']), batchId),
      ];
      steps.push(
        async () => { cooked.push(await production.create(ada, { locationId: at.id, materialsLocationId: pick(places).id, productId: pudding.id, quantity: 1 + random(4) } as any)); },
        async () => { const x = cooked[random(cooked.length || 1)]; if (x && x.status !== 'voided') Object.assign(x, await production.void(ada, x.id, 'Wrong product')); },
      );
      // Not enough in stock is a fair answer; anything else is not.
      await steps[random(steps.length)]().then(() => done++, (e: any) => { if (!/SHORT|NEGATIVE|INSUFFICIENT/.test(e?.getResponse?.()?.code ?? '')) throw e; });
    }
    expect(done).toBeGreaterThan(110);
    expect(cooked.length).toBeGreaterThan(5);
    // Spread it over three months, each record together with its movements.
    const back = `(('x' || substr(md5(ID::text), 1, 6))::bit(24)::int % 90) * interval '1 day'`;
    for (const [table, columns] of [['shipments', ['dispatched_at', 'delivered_at']], ['transfers', ['dispatched_at', 'received_at']]] as const) await db.query(`UPDATE ${table} SET ${columns.map((c) => `${c} = ${c} - ${back.replace('ID', 'id')}`).join(', ')}`);
    await db.query(`UPDATE shipment_events SET occurred_at = occurred_at - ${back.replace('ID', 'shipment_id')}`);
    await db.query(`UPDATE stock_movements SET occurred_at = occurred_at - ${back.replace('ID', 'source_id')}`);

    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    const all = await sum();
    expect([all.missing, all.damaged, all.road, all.found].every((x) => x > 0)).toBe(true);
    for (const where of [{}, { branchId: LAG }, { branchId: ABJ }, ...places.map((p) => ({ locationId: p.id }))])
      for (const when of [{}, { from: day(30) }, { to: day(20) }, { from: day(60), to: day(31) }]) {
        const s = await sum({ ...where, ...when });
        closes(s);
        expect(s.unexplained).toBe(0);
        const rows = (await matching.list(ada, { ...where, ...when, sort: 'missing', page: 1, limit: 100 })).data;
        rows.forEach((r) => closes(r as any));
        expect(rows.reduce((t, r) => t + r.missing, 0)).toBeCloseTo(s.missing, 3);
        for (const kind of ['road', 'warehouses', 'missing', 'damaged', 'delivered'] as const) {
          let total = 0;
          for (let page = 1, more = true; more; page++) { const x = await matching.records(ada, { ...where, ...when, kind, page, limit: 100 }); total += x.data.reduce((t, r) => t + r.quantity, 0); more = page * 100 < x.total; }
          expect([kind, Math.round(total * 1000)]).toEqual([kind, Math.round(s[kind] * 1000)]);
        }
      }
    // One period starts where the one before ended.
    const [before, after] = [await sum({ to: day(31) }), await sum({ from: day(30) })];
    expect(after.start).toBeCloseTo(before.warehouses + before.road, 3);
    const perBatch = (await matching.list(ada, { productId: milk.id, sort: 'name', page: 1, limit: 100 }, 'batch')).data;
    const milkSum = await sum({ productId: milk.id });
    perBatch.forEach((r) => closes(r as any));
    for (const k of ['total', 'warehouses', 'road', 'delivered', 'missing'] as const) expect(perBatch.reduce((t, r) => t + r[k], 0)).toBeCloseTo(milkSum[k], 3);
  });

  it('never shows another business, and the file is recorded', async () => {
    const them = { ...ada, tenantId: OTHER };
    expect(await matching.list(them, { sort: 'missing', page: 1, limit: 20 })).toMatchObject({ data: [], total: 0 });
    expect((await matching.summary(them, {})).sum.total).toBe(0);
    await expect(matching.summary(them, { batchId: (await db.getRepository(Batch).find())[0].id })).rejects.toMatchObject({ response: { code: 'BATCH_NOT_FOUND' } });
    const f = await matching.file(ada, FileFormatParam.CSV, { productId: milk.id, format: 'csv' });
    expect(f.buffer.toString()).toContain('"Missing"'.replace(/"/g, ''));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'export.downloaded', details: expect.objectContaining({ name: 'Goods matching' }) }));
    await expect(matching.summary(ada, { from: '2026-12-02', to: '2026-12-01' })).rejects.toMatchObject({ response: { code: 'PERIOD_INVALID' } });
  });
});
