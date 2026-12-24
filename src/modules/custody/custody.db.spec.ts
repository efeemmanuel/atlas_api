/**
 * Chain of custody tests against a real Postgres database (separate atlas_test_custody database,
 * emptied on every run; see common/testing/test-db.ts). Your `atlas` database is never touched.
 * Production, transfers, shipments, orders and stock are the real services.
 */
import { NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { GoodsReceipt, StockAdjustment } from '../inventory/entities/documents.entity';
import { Batch, MovementType, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { StockQueriesService } from '../inventory/stock-queries.service';
import { StockService } from '../inventory/stock.service';
import { Location, LocationStatus } from '../locations/entities/location.entity';
import { Order, OrderLine, OrderStatusHistory } from '../orders/order.entity';
import { OrdersService } from '../orders/orders.service';
import { AddressType, Partner, PartnerAddress } from '../partners/entities/partner.entity';
import { CustodyRecord } from '../pod/pod.entity';
import { ProductionReceipt } from '../production/production-receipt.entity';
import { ProductionService } from '../production/production.service';
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { SettingsService } from '../settings/settings.service';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { Transfer, TransferLine } from '../transfers/transfer.entity';
import { TransfersService } from '../transfers/transfers.service';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { User } from '../auth/entities/user.entity';
import { Branch } from '../branches/entities/branch.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { StaffAbsence } from '../staff/staff.entity';
import { CountersService } from './counters.service';
import { ChainViewService } from './chain-view.service';
import { ChainService } from './chain.service';
import { ChainLink, Handover, HandoverCount, HandoverStage } from './handover.entity';
import { HandoversService } from './handovers.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const user = (n: number) => ({ userId: `00000000-0000-4000-8000-00000000010${n}`, tenantId: T, email: `staff${n}@chifoods.com` });
const ada = user(1); // maker
const chidi = user(2); // checker
const funke = user(3);
const bisi = user(4);
const tunde = user(5);
const amaka = user(6); // runs the business
const halima = user(7); // settles counts
const LAG = '00000000-0000-4000-8000-0000000000b1';
const ABJ = '00000000-0000-4000-8000-0000000000b2';

async function expectError(p: Promise<unknown>, code: string, message?: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code, ...(message && { message }) });
}

/** Prices aren't fixed here; protection.db.spec.ts tests that. */
const noDiscounts = { priced: async () => undefined, stops: async () => false, ask: async () => undefined } as any;

describe('Chain of custody (real database)', () => {
  let db: DataSource, stock: StockService, transfers: TransfersService, orders: OrdersService, shipments: ShipmentsService;
  let handovers: HandoversService, chain: ChainService, view: ChainViewService;
  let told: { to: string[]; title: string; detail?: string }[] = [];
  let rules: Record<string, unknown> = {};
  const rights = new Map<string, Map<string, 'all' | string[]>>();
  let indomie: Product, lagos: Location, abuja: Location, customer: Partner;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_custody', [
      User, Role, RoleAssignment, Branch, Driver, PlatformAdmin, OrganisationSettings, StaffAbsence, Handover, HandoverCount, ChainLink, CustodyRecord, GoodsReceipt, StockAdjustment, ProductionReceipt, Transfer, TransferLine, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason,
      Order, OrderLine, OrderStatusHistory, Partner, PartnerAddress, Batch, StockMovement, StockBalance, Product, ProductCategory, Unit, Location, TenantSequence,
    ]);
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
    const settings = { getOperational: async () => ({ proofOfDeliveryRequired: false, countStagesApart: false, pickChecker: false, repickMinutes: 30, supervisorAfter: 0, ...rules }), isModuleEnabled: async () => true, getOrganisation: async () => ({ country: 'NG', currency: 'NGN' }), normalisePhone: SettingsService.prototype.normalisePhone };
    const crew = { assertAssignable: async () => undefined, get: async () => ({ fullName: 'Musa Bello', registrationNumber: 'LND-482-XA' }), markOnTrip: async () => undefined, markAvailable: async () => undefined };
    const sequences = new SequencesService(db);
    stock = new StockService(products as any, db.getRepository(Batch), audit);
    const queries = new StockQueriesService(db, db.getRepository(StockMovement), db.getRepository(Batch), locations as any, products as any);
    const production = new ProductionService(db, db.getRepository(ProductionReceipt), stock, locations as any, sequences, audit, { plan: async () => null, used: async () => null, noteDifference: async () => undefined } as any);
    transfers = new TransfersService(db, db.getRepository(Transfer), db.getRepository(TransferLine), stock, queries, locations as any, products as any, sequences, audit);
    orders = new OrdersService(db, db.getRepository(Order), db.getRepository(OrderLine), db.getRepository(OrderStatusHistory), db.getRepository(PartnerAddress), stock, queries, { get: async (_t: string, id: string) => ({ id, name: 'Lagos', status: 'active' }) } as any, { assertActiveCustomer: async (_t: string, id: string) => db.getRepository(Partner).findOneByOrFail({ id }) } as any, products as any, locations as any, settings as any, sequences, audit, noDiscounts);
    shipments = new ShipmentsService(db, db.getRepository(Shipment), db.getRepository(ShipmentLine), db.getRepository(ShipmentEvent), db.getRepository(ShipmentReason), orders, transfers, crew as any, crew as any, stock, locations as any, settings as any, sequences, audit, { tell: async () => undefined } as any);
    chain = new ChainService(db.getRepository(ChainLink));
    handovers = new HandoversService(db, db.getRepository(Handover), db.getRepository(HandoverCount), production, transfers, shipments, stock, locations as any, chain, sequences, audit, new CountersService(db, settings as any), settings as any, { getAccess: async (_t: string, id: string) => rights.get(id) ?? new Map(), requireScope: async () => 'all' } as any, { tell: async (_t: string, to: string[], what: any) => void told.push({ to: to.filter(Boolean), ...what }) } as any);
    view = new ChainViewService(db);

    // Everyone counts and checks; Halima settles; Amaka runs the business.
    const role = async (name: string, permissions: string[], isSystem = false) => (await db.query(`INSERT INTO roles (tenant_id, name, permissions, is_system) VALUES ($1, $2, $3, $4) RETURNING id`, [T, name, JSON.stringify(permissions), isSystem]))[0].id as string;
    const counts = ['handovers.make', 'handovers.check'];
    const keeper = await role('Storekeeper', counts), lead = await role('Supervisor', ['handovers.decide']), owner = await role('Administrator', [], true);
    for (const [u, name, r, keys] of [[ada, 'Ada Obi', keeper, counts], [chidi, 'Chidi Eze', keeper, counts], [funke, 'Funke Ade', keeper, counts], [bisi, 'Bisi Bello', keeper, counts], [tunde, 'Tunde Cole', keeper, counts], [halima, 'Halima Sani', lead, ['handovers.decide']], [amaka, 'Amaka Eze', owner, [...counts, 'handovers.decide']]] as const) {
      await db.query(`INSERT INTO users (id, tenant_id, full_name, email, password_hash, status) VALUES ($1, $2, $3, $4, 'x', 'active')`, [u.userId, T, name, u.email]);
      await db.query(`INSERT INTO role_assignments (tenant_id, user_id, role_id, scope_type, branch_ids) VALUES ($1, $2, $3, 'tenant', '{}')`, [T, u.userId, r]);
      rights.set(u.userId, new Map(keys.map((k) => [k, 'all' as const])));
    }
    await db.query(`INSERT INTO organisation_settings (tenant_id, trading_name, country, currency, timezone, date_format, language) VALUES ($1, 'Chi Foods', 'NG', 'NGN', 'Africa/Lagos', 'DD/MM/YYYY', 'en')`, [T]);
    for (const [id, name, code] of [[LAG, 'Lagos', 'LAG'], [ABJ, 'Abuja', 'ABJ']]) await db.query(`INSERT INTO branches (id, tenant_id, name, code, status) VALUES ($1, $2, $3, $4, 'active')`, [id, T, name, code]);

    indomie = await db.getRepository(Product).save({ tenantId: T, sku: 'IND-40', name: 'Indomie 40x70g', unitCode: 'CTN', isBatchTracked: true, hasExpiry: true });
    lagos = await db.getRepository(Location).save({ tenantId: T, branchId: LAG, code: 'LAG-WH1', name: 'Lagos Main Warehouse', type: 'warehouse' as any, status: LocationStatus.ACTIVE });
    abuja = await db.getRepository(Location).save({ tenantId: T, branchId: ABJ, code: 'ABJ-STORE', name: 'Abuja Store', type: 'store' as any, status: LocationStatus.ACTIVE });
    customer = await db.getRepository(Partner).save({ tenantId: T, code: 'CUS-00001', name: 'Mama Ngozi Stores', type: 'business' as any, isCustomer: true, status: 'active' as any });
    await db.getRepository(PartnerAddress).save({ tenantId: T, partnerId: customer.id, type: AddressType.DELIVERY, line1: '12 Market Road', city: 'Ikeja', state: 'Lagos', country: 'NG', isDefault: true });
  });

  afterAll(async () => db?.destroy());

  const onHand = async (location: Location) => (await db.getRepository(StockBalance).find({ where: { tenantId: T, productId: indomie.id, locationId: location.id } })).reduce((t, b) => t + b.onHand, 0);
  const main = (quantity: number) => [{ key: 'main', quantity }];
  let batchId = '';

  it('production: same person cannot check; the checker counts blind; a mismatch blocks until a recount agrees', async () => {
    const h = await handovers.start(ada, {
      stage: HandoverStage.PRODUCTION,
      production: { locationId: lagos.id, productId: indomie.id, quantity: 0, batchNumber: 'P2312', expiresAt: '2027-12-31', materials: [{ productId: indomie.id, quantity: 500 }] } as any,
      lines: main(500),
    });
    expect(h).toMatchObject({ number: 'HND-00001', status: 'awaiting_check', round: 1 });

    await expectError(handovers.count(ada, h.id, main(500), 'checker'), 'SAME_PERSON');
    // The checker sees no figures: not on the lines, not in the maker's count.
    const seen = await handovers.get(chidi, h.id);
    expect(seen.lines[0]).not.toHaveProperty('agreed');
    expect(seen.counts[0]).not.toHaveProperty('lines');
    // Nor in what was used to make it.
    expect(JSON.stringify(seen).replace(/[0-9a-f-]{36}/g, '')).not.toContain('500'); // an id may hold any digits
    expect((await handovers.get(ada, h.id)).payload).toHaveProperty('materials');

    await expectError(handovers.count(chidi, h.id, main(498), 'checker'), 'COUNTS_DIFFER', "The counts on HND-00001 don't match on line 1. Both of you recount (round 2).");
    expect(await onHand(lagos)).toBe(0); // blocked: nothing moved
    await expectError(handovers.count(funke, h.id, main(500), 'checker'), 'NOT_YOUR_TURN'); // the checker is fixed

    await handovers.count(ada, h.id, main(500), 'maker'); // round 2, maker
    await expectError(handovers.count(ada, h.id, main(500), 'maker'), 'NOT_YOUR_TURN');
    const done = await handovers.count(chidi, h.id, main(500), 'checker'); // round 2, agree
    expect(done).toMatchObject({ status: 'confirmed', round: 2, checkerId: chidi.userId });
    expect(done.lines[0].agreed).toBe(500);
    expect(done.counts).toHaveLength(4);
    expect(await onHand(lagos)).toBe(500);
    batchId = (await db.getRepository(ProductionReceipt).findOneByOrFail({ id: done.resultId! })).batchId!;
  });

  it('transfer: dispatch and receipt each need agreeing counts; the 5 lost on the road show as a gap', async () => {
    const t = await transfers.create(ada, { sourceLocationId: lagos.id, destinationLocationId: abuja.id, lines: [{ productId: indomie.id, batchId, quantity: 60 }] });
    await transfers.confirm(ada, t.id);
    const key = t.lines[0].id;

    const out = await handovers.start(ada, { stage: HandoverStage.TRANSFER_DISPATCH, transferId: t.id, lines: [{ key, quantity: 60 }] });
    await expectError(handovers.start(funke, { stage: HandoverStage.TRANSFER_DISPATCH, transferId: t.id, lines: [{ key, quantity: 60 }] }), 'HANDOVER_ALREADY_OPEN');
    expect((await handovers.list(ada, { sourceId: t.id, page: 1, limit: 20 })).data.map((x) => x.id)).toEqual([out.id]);
    await handovers.count(chidi, out.id, [{ key, quantity: 60 }], 'checker');
    expect((await transfers.get(T, t.id)).status).toBe('dispatched');
    expect(await onHand(lagos)).toBe(440);

    // At Abuja: both count 55. Five didn't arrive: the reason is needed before it can be received.
    const inn = await handovers.start(funke, { stage: HandoverStage.TRANSFER_RECEIVE, transferId: t.id, lines: [{ key, quantity: 55 }] });
    await expectError(handovers.count(chidi, inn.id, [{ key, quantity: 55 }], 'checker'), 'SHORTFALL_REASON_REQUIRED');
    await handovers.count(chidi, inn.id, [{ key, quantity: 55, reason: '5 cartons crushed in transit' }], 'checker');
    expect(await onHand(abuja)).toBe(55);

    const trail = await view.batch(T, batchId);
    expect(trail.steps.map((s) => [s.step, s.quantity])).toEqual([['produced', 500], ['sent', 60], ['received', 55]]);
    expect(trail.gaps).toEqual([expect.objectContaining({ step: 'received', gap: -5, note: '5 cartons crushed in transit' })]);
    expect(trail.steps[0].checked).toMatchObject({ handover: 'HND-00001', rounds: 2, makerId: ada.userId, checkerId: chidi.userId });
  });

  it('shipment loading: confirmed counts dispatch the shipment; the order chain shows each step', async () => {
    const o = await orders.create(ada, { branchId: LAG, customerPartnerId: customer.id, lines: [{ productId: indomie.id, shipFromLocationId: lagos.id, quantity: 40, unitPrice: 9500 }] });
    await orders.confirm(ada, o.id);
    const s = await shipments.create(ada, { orderId: o.id });
    await shipments.assign(ada, s.id, { provision: 'internal' as any, driverId: randomUUID(), vehicleId: randomUUID() });
    const key = s.lines[0].id;

    const h = await handovers.start(ada, { stage: HandoverStage.SHIPMENT_LOADING, shipmentId: s.id, lines: [{ key, quantity: 40 }] });
    await expectError(handovers.count(chidi, h.id, [{ key, quantity: 41 }], 'checker'), 'COUNTS_DIFFER');
    expect((await shipments.get(T, s.id)).status).toBe('assigned');
    await handovers.count(chidi, h.id, [{ key, quantity: 40 }], 'checker');
    await handovers.count(ada, h.id, [{ key, quantity: 40 }], 'maker');
    expect((await shipments.get(T, s.id)).status).toBe('dispatched');
    expect(await onHand(lagos)).toBe(400);

    await shipments.deliver(ada, s.id, { lines: [{ lineId: key, quantity: 38 }] });
    const trail = await view.order(T, o.id);
    expect(trail.lines[0].steps.map((x) => [x.step, x.quantity])).toEqual([['ordered', 40], ['planned', 40], ['loading checked', 40], ['loaded', 40], ['delivered', 38]]);
    expect(trail.gaps).toEqual([expect.objectContaining({ step: 'delivered', gap: -2 })]);
  });

  it('a handover can be cancelled with a reason; nothing moves', async () => {
    const h = await handovers.start(ada, { stage: HandoverStage.PRODUCTION, production: { locationId: lagos.id, productId: indomie.id, quantity: 0, batchNumber: 'P2313', expiresAt: '2027-12-31' } as any, lines: main(10) });
    await expectError(handovers.cancel(ada, h.id, undefined), 'CANCEL_REASON_REQUIRED');
    expect((await handovers.cancel(ada, h.id, 'Wrong batch label')).status).toBe('cancelled');
    await expectError(handovers.count(chidi, h.id, main(10), 'checker'), 'HANDOVER_INVALID_STATUS');
    expect(await onHand(lagos)).toBe(400);
  });

  it('scope: a Lagos-only user does not see Abuja handovers', async () => {
    const all = (await handovers.list(ada, { page: 1, limit: 50 })).total;
    const lagosOnly = (await handovers.list(ada, { page: 1, limit: 50 }, [LAG])).total;
    expect(lagosOnly).toBe(all - 1); // the transfer receipt counted in Abuja
    const mine = await handovers.list(chidi, { page: 1, limit: 50, mine: true });
    expect(mine.data).toHaveLength(0);
  });

  // ---------------------------------------------------------------- stronger counting

  const people = [ada, chidi, funke, bisi, tunde, amaka];
  const by = (id: string | null) => people.find((p) => p.userId === id)!;
  const made = (batchNumber: string) => ({ stage: HandoverStage.PRODUCTION, production: { locationId: lagos.id, productId: indomie.id, quantity: 0, batchNumber, expiresAt: '2027-12-31' } as any });
  const row = (id: string) => db.getRepository(Handover).findOneByOrFail({ id });

  it('one person, one stage: whoever counted a batch at production counts it nowhere else, nor does the driver', async () => {
    rules = { countStagesApart: true };
    const h = await handovers.start(ada, { ...made('S1'), lines: main(100) });
    await handovers.count(chidi, h.id, main(100), 'checker');
    const batch = (await db.getRepository(Batch).findOneByOrFail({ batchNumber: 'S1' })).id;
    const t = await transfers.create(ada, { sourceLocationId: lagos.id, destinationLocationId: abuja.id, lines: [{ productId: indomie.id, batchId: batch, quantity: 50, batchOverrideReason: 'Shop asked for it' }] as any });
    await transfers.confirm(ada, t.id);
    const lines = [{ key: t.lines[0].id, quantity: 50 }];
    await expectError(handovers.start(ada, { stage: HandoverStage.TRANSFER_DISPATCH, transferId: t.id, lines }), 'COUNTED_BEFORE', 'You counted these goods before, on HND-00006 (production). Somebody else has to count them here.');
    const out = await handovers.start(funke, { stage: HandoverStage.TRANSFER_DISPATCH, transferId: t.id, lines });
    const seen = await handovers.get(chidi, out.id);
    expect(seen.you).toMatchObject({ count: null, why: expect.stringContaining('HND-00006') });
    expect((await handovers.list(chidi, { page: 1, limit: 50, mine: true })).data).toHaveLength(0);
    expect((await handovers.list(bisi, { page: 1, limit: 50, mine: true })).data).toHaveLength(1);
    await expectError(handovers.count(chidi, out.id, lines, 'checker'), 'COUNTED_BEFORE');
    await handovers.count(bisi, out.id, lines, 'checker');
    // On arrival the two at departure are out too: of six people only Tunde and Amaka are left.
    await expectError(handovers.start(bisi, { stage: HandoverStage.TRANSFER_RECEIVE, transferId: t.id, lines }), 'COUNTED_BEFORE');
    const inn = await handovers.start(tunde, { stage: HandoverStage.TRANSFER_RECEIVE, transferId: t.id, lines });
    await handovers.count(amaka, inn.id, lines, 'checker');
    // Going out again, on a truck Bisi drives. She counted this batch when it left before: the same stage, but it is her own load.
    const o = await orders.create(ada, { branchId: ABJ, customerPartnerId: customer.id, lines: [{ productId: indomie.id, shipFromLocationId: abuja.id, quantity: 100, unitPrice: 9500 }] });
    await orders.confirm(ada, o.id);
    const s = await shipments.create(ada, { orderId: o.id });
    const driverId = randomUUID();
    await db.query(`INSERT INTO drivers (id, tenant_id, branch_id, code, full_name, phone, email, licence_number, licence_expires_at) VALUES ($1, $2, $3, 'DRV-00001', 'Bisi Bello', '+2348031112222', $4, 'LAG1', '2030-01-01')`, [driverId, T, ABJ, bisi.email.toUpperCase()]);
    await shipments.assign(ada, s.id, { provision: 'internal' as any, driverId, vehicleId: randomUUID() });
    const load = { stage: HandoverStage.SHIPMENT_LOADING, shipmentId: s.id, lines: [{ key: s.lines[0].id, quantity: 100 }] };
    await expectError(handovers.start(bisi, load), 'DRIVER_CANT_COUNT');
    await expectError(handovers.start(ada, load), 'COUNTED_BEFORE'); // the load holds batches she counted at production
    // With another driver only Bisi may count it, so nobody is left to check: said before she counts, not after.
    await db.query(`UPDATE drivers SET email = NULL WHERE id = $1`, [driverId]);
    await expectError(handovers.start(bisi, load), 'NO_CHECKER');
    rules = {};
  });

  it('Atlas picks who checks, by chance, and keeps it from the maker', async () => {
    rules = { pickChecker: true };
    const chosen = new Set<string>();
    for (let i = 0; i < 30; i++) {
      told = [];
      const h = await handovers.start(ada, { ...made(`R${i}`), lines: main(1) });
      const { pickedId } = await row(h.id);
      chosen.add(pickedId!);
      expect(told).toEqual([expect.objectContaining({ to: [pickedId], title: `Please count: ${h.number}` })]);
      expect(h).toMatchObject({ picked: true, pickedId: null, checkerId: null, picks: [] });
      expect(JSON.stringify(h)).not.toContain(pickedId);
      expect(JSON.stringify((await handovers.list(ada, { page: 1, limit: 50 })).data.find((x) => x.id === h.id))).not.toContain(pickedId);
      const other = people.find((p) => p !== ada && p.userId !== pickedId)!;
      await expectError(handovers.count(other, h.id, main(1), 'checker'), 'NOT_YOUR_TURN', 'Atlas picked somebody else for this count.');
      await handovers.count(by(pickedId), h.id, main(1), 'checker');
      expect((await handovers.get(ada, h.id)).checkerId).toBe(pickedId); // afterwards everyone may know
    }
    expect(chosen.size).toBe(5); // everyone but the maker had a turn
  });

  it('cancelling and starting again brings the same checker back', async () => {
    let first = '';
    for (let i = 0; i < 6; i++) {
      const h = await handovers.start(ada, { ...made('C1'), lines: main(5) });
      const { pickedId } = await row(h.id);
      if (i) expect(pickedId).toBe(first);
      first = pickedId!;
      await handovers.cancel(ada, h.id, 'Typed it wrong');
    }
  });

  it('somebody away is not picked; whoever does not come makes way, and at the end the supervisors hear it once', async () => {
    await db.query(`INSERT INTO staff_absences (tenant_id, user_id, starts_on) VALUES ($1, $2, now()::date - 1), ($1, $3, now()::date - 1)`, [T, tunde.userId, amaka.userId]);
    const h = await handovers.start(ada, { ...made('W1'), lines: main(5) });
    const asked = [(await row(h.id)).pickedId!];
    await handovers.tick(T);
    expect((await row(h.id)).pickedId).toBe(asked[0]); // not late yet
    const late = () => db.query(`UPDATE handovers SET picked_at = now() - interval '31 minutes' WHERE id = $1`, [h.id]);
    for (let i = 0; i < 2; i++) { await late(); await handovers.tick(T); asked.push((await row(h.id)).pickedId!); }
    expect(new Set(asked)).toEqual(new Set([chidi.userId, funke.userId, bisi.userId]));
    told = [];
    await late(); await handovers.tick(T); await late(); await handovers.tick(T);
    expect(told).toEqual([expect.objectContaining({ to: [halima.userId], title: `Nobody has checked ${h.number}` })]);
    // The last one picked says no; a supervisor sees who was asked and why.
    await expectError(handovers.swap(ada, h.id, 'Slow'), 'CANT_SWAP');
    await handovers.swap(by(asked[2]), h.id, 'Unloading another truck');
    const now = await handovers.get(halima, h.id);
    expect(now.picks).toHaveLength(4);
    expect(now.picks[3]).toMatchObject({ why: 'asked', note: 'Unloading another truck', by: asked[2] });
    expect(now.pickedId).not.toBe(asked[2]);
    await handovers.count(by(now.pickedId), h.id, main(5), 'checker');
    await db.query(`DELETE FROM staff_absences WHERE tenant_id = $1`, [T]);
  });

  it('counts that stay different go to a supervisor, who counts blind; the owners get the figures, and nobody can cancel it away', async () => {
    rules = { supervisorAfter: 2 };
    const before = await onHand(lagos);
    const h = await handovers.start(ada, { ...made('D1'), lines: main(500) });
    await expectError(handovers.count(chidi, h.id, main(498), 'checker'), 'COUNTS_DIFFER', `The counts on ${h.number} don't match on line 1. Both of you recount (round 2).`);
    await expectError(handovers.cancel(ada, h.id, 'Start again'), 'SUPERVISOR_ONLY');
    await handovers.count(ada, h.id, main(500), 'maker');
    told = [];
    await expectError(handovers.count(chidi, h.id, main(498), 'checker'), 'COUNTS_DIFFER', `The counts on ${h.number} don't match on line 1. A supervisor now counts them too.`);
    expect(told).toEqual([expect.objectContaining({ to: expect.arrayContaining([halima.userId, amaka.userId]) })]);
    await expectError(handovers.count(ada, h.id, main(498), 'maker'), 'NOT_YOUR_TURN');
    await expectError(handovers.settle(ada, h.id, main(500), 'It is 500'), 'CANT_SETTLE');
    expect((await handovers.get(ada, h.id)).you).toMatchObject({ count: null, cancel: false });
    const seen = await handovers.get(halima, h.id);
    expect(seen.you).toMatchObject({ count: 'supervisor', cancel: true });
    expect(seen.counts.every((c) => !('lines' in c))).toBe(true); // she counts blind too
    expect(await onHand(lagos)).toBe(before);

    told = [];
    const done = await handovers.settle(halima, h.id, main(499), 'One carton was behind the pallet');
    expect(done).toMatchObject({ status: 'confirmed', supervisorId: halima.userId, supervisorNote: 'One carton was behind the pallet' });
    expect(await onHand(lagos)).toBe(before + 499);
    expect(told[1]).toMatchObject({ to: [amaka.userId], detail: 'Indomie 40x70g: 500 and 498 counted, settled at 499.' });
    expect((await handovers.get(ada, h.id)).counts).toHaveLength(5);
  });

  it('with nobody to settle, the two go on counting instead of waiting for ever', async () => {
    rules = { supervisorAfter: 1 };
    await db.query(`UPDATE users SET status = 'deactivated' WHERE id = $1`, [halima.userId]);
    const h = await handovers.start(ada, { ...made('D2'), lines: main(5) });
    await expectError(handovers.count(amaka, h.id, main(4), 'checker'), 'COUNTS_DIFFER');
    expect((await row(h.id)).status).toBe('recount');
    await db.query(`UPDATE users SET status = 'active' WHERE id = $1`, [halima.userId]);
    told = [];
    await handovers.cancel(halima, h.id, 'Wrong pallet');
    expect(told.map((x) => x.title)).toEqual([`${h.number} is cancelled`, `Cancelled after the counts differed: ${h.number}`]);
    rules = {};
  });

  it('a supervisor settles a short delivery between warehouses: the note explains what is missing', async () => {
    rules = { supervisorAfter: 1, countStagesApart: true };
    const batch = (await db.getRepository(Batch).findOneByOrFail({ batchNumber: 'D1' })).id;
    const t = await transfers.create(ada, { sourceLocationId: lagos.id, destinationLocationId: abuja.id, lines: [{ productId: indomie.id, batchId: batch, quantity: 20, batchOverrideReason: 'Shop asked for it' }] as any });
    await transfers.confirm(ada, t.id);
    const line = (quantity: number) => [{ key: t.lines[0].id, quantity }];
    const out = await handovers.start(funke, { stage: HandoverStage.TRANSFER_DISPATCH, transferId: t.id, lines: line(20) });
    await handovers.count(bisi, out.id, line(20), 'checker');
    const inn = await handovers.start(tunde, { stage: HandoverStage.TRANSFER_RECEIVE, transferId: t.id, lines: line(20) });
    // Amaka is the only checker left. Halima settled this batch at production, so she is no fresh pair of eyes: they recount.
    await expectError(handovers.count(amaka, inn.id, line(18), 'checker'), 'COUNTS_DIFFER');
    expect((await row(inn.id)).status).toBe('recount');
    rules = { supervisorAfter: 1 };
    await handovers.count(tunde, inn.id, line(20), 'maker');
    await expectError(handovers.count(amaka, inn.id, line(18), 'checker'), 'COUNTS_DIFFER');
    await handovers.settle(halima, inn.id, line(18), 'Two cartons not on the truck');
    expect((await db.getRepository(TransferLine).findOneByOrFail({ id: t.lines[0].id }))).toMatchObject({ quantityReceived: 18, shortfallReason: 'Two cartons not on the truck' });
    rules = {};
  });

  it('a transfer on a truck cannot leave without the two counts', async () => {
    rules = { checkTransferDispatch: true };
    const t = await transfers.create(ada, { sourceLocationId: lagos.id, destinationLocationId: abuja.id, lines: [{ productId: indomie.id, batchId, quantity: 5, batchOverrideReason: 'Shop asked for it' }] as any });
    await transfers.confirm(ada, t.id);
    const s = await shipments.create(ada, { transferId: t.id } as any);
    await shipments.assign(ada, s.id, { provision: 'internal' as any, driverId: randomUUID(), vehicleId: randomUUID() });
    await expectError(shipments.dispatch(ada, s.id, undefined), 'CHECK_REQUIRED');
    const h = await handovers.start(ada, { stage: HandoverStage.SHIPMENT_LOADING, shipmentId: s.id, lines: [{ key: s.lines[0].id, quantity: 5 }] });
    await handovers.count(chidi, h.id, [{ key: s.lines[0].id, quantity: 5 }], 'checker');
    expect((await transfers.get(T, t.id)).status).toBe('dispatched');
    rules = {};
  });

  it('readiness says where people are missing; owners hear when counting is loosened', async () => {
    const counters = new CountersService(db, { getOperational: async () => ({ countStagesApart: true, supervisorAfter: 2 }) } as any);
    const { branches } = await counters.readiness(T);
    expect(branches).toEqual([expect.objectContaining({ name: 'Abuja', problem: null, deciders: ['Amaka Eze', 'Halima Sani'] }), expect.objectContaining({ name: 'Lagos', problem: null })]);
    await db.query(`UPDATE role_assignments SET scope_type = 'branches', branch_ids = $2 WHERE tenant_id = $1 AND user_id = ANY($3)`, [T, [LAG], [ada, chidi, funke].map((u) => u.userId)]);
    expect((await counters.readiness(T)).branches[0].problem).toBe('3 people can count here. For different people at arrival and at departure it takes 4.');
    told = [];
    await handovers.rulesChanged(T, halima.userId, { pickChecker: { from: true, to: false }, repickMinutes: { from: 30, to: 60 } });
    expect(told).toEqual([expect.objectContaining({ to: [amaka.userId], detail: 'Halima Sani switched off: Atlas picks who checks.' })]);
  });

  it('the tamper check passes, then catches a record edited directly in the database', async () => {
    const before = await chain.verify(T);
    expect(before).toMatchObject({ ok: true }); // settled ones included
    expect(before.records).toBe(await db.getRepository(Handover).countBy({ status: 'confirmed' as any }));
    const [first] = await db.getRepository(Handover).find({ where: { number: 'HND-00001' } });
    await db.query(`UPDATE handovers SET lines = jsonb_set(lines, '{0,agreed}', '480') WHERE id = $1`, [first.id]);
    const after = await chain.verify(T);
    expect(after.ok).toBe(false);
    expect(after.problems).toEqual([expect.objectContaining({ recordId: first.id, problem: 'record changed after it was confirmed' })]);
  });
});
