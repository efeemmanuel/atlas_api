/** Processes and jobs against a real Postgres database (atlas_test_processes). */
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { Role } from '../access/entities/role.entity';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { Branch } from '../branches/entities/branch.entity';
import { GoodsReceipt, GoodsReceiptLine } from '../inventory/entities/documents.entity';
import { Location } from '../locations/entities/location.entity';
import { Order, OrderLine } from '../orders/order.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { ProductionReceipt } from '../production/production-receipt.entity';
import { Product } from '../products/entities/product.entity';
import { MODULE_KEYS } from '../settings/catalog';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { TenantModule } from '../settings/entities/tenant-module.entity';
import { Shipment, ShipmentLine } from '../shipments/shipment.entity';
import { Transfer, TransferLine } from '../transfers/transfer.entity';
import { StepAction, StepDto } from './process.dto';
import { LinkType, MOMENT_KEYS, Process, ProcessRun, ProcessRunEvent, ProcessRunLink, ProcessRunStep, ProcessVersion } from './process.entity';
import { ProcessCount, ProcessGoods } from './goods.entity';
import { Handover, HandoverStage, HandoverStatus } from '../custody/handover.entity';
import { DayTotal } from '../facts/facts.entity';
import { Batch, StockBalance } from '../inventory/entities/stock.entity';
import { Recipe } from '../production/recipe.entity';
import { RecipesService } from '../production/recipes.service';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { PlansService } from './plans.service';
import { ProcessesService } from './processes.service';
import { RunsService } from './runs.service';
import { TEMPLATES } from './templates';

jest.setTimeout(60_000);
const code = (c: string) => ({ response: { code: c } });

describe('Processes (real database)', () => {
  let db: DataSource, processes: ProcessesService, runs: RunsService;
  let T: string, OTHER: string, LAGOS: string, KANO: string, rice: string, n = 0;
  let amaka: any, kemi: any, stranger: any;
  let scopes: Map<string, 'all' | string[]>;
  const audit: string[] = [];
  const repo = (e: any) => db.getRepository<any>(e);
  const step = (name: string, more: Partial<StepDto> = {}): StepDto => ({ name, ...more });

  async function person(tenantId: string, fullName: string, admin = true) {
    const u = await repo(User).save({ tenantId, fullName, email: `${fullName.split(' ')[0].toLowerCase()}${++n}@example.com`, passwordHash: 'x', status: 'active' });
    if (admin) {
      const role = (await repo(Role).findOneBy({ tenantId, isSystem: true })) ?? (await repo(Role).save({ tenantId, name: 'Administrator', isSystem: true }));
      await repo(RoleAssignment).save({ tenantId, userId: u.id, roleId: role.id });
    }
    return { tenantId, userId: u.id, email: u.email };
  }
  /** A process approved by the second person. */
  async function ready(steps: StepDto[], name = `Process ${++n}`) {
    const p = await processes.create(amaka, { name, steps });
    return processes.decide(kemi, p.id, p.versions[0].id, true, null);
  }
  const start = (processId: string, more: object = {}, user = amaka) => runs.start(user, { processId, branchId: LAGOS, title: 'Rice for Mama Ngozi', ...more }, 'all');
  type Run = Awaited<ReturnType<RunsService['get']>>;
  const act = (r: Run, at: number, action: StepAction, note?: string, user = amaka) => runs.act(user, r.id, r.steps[at].id, { action, note }, 'all');
  const look = (r: Run) => runs.get(amaka, r.id, 'all');
  const states = (r: Run) => r.steps.map((s) => s.status);
  const order = async (more: object = {}, quantity = 40) => {
    const o = await repo(Order).save({ tenantId: T, number: `ORD-${++n}`, branchId: LAGOS, customerPartnerId: LAGOS, deliveryAddress: {}, orderDate: '2026-12-01', currency: 'NGN', ...more });
    await repo(OrderLine).save({ tenantId: T, orderId: o.id, lineNumber: 1, productId: rice, quantity, unitPrice: 1, lineTotal: 1 });
    return o;
  };
  const shipment = async (more: object = {}, loaded: number | null = null) => {
    const x = await repo(Shipment).save({ tenantId: T, number: `SHP-${++n}`, branchId: LAGOS, sourceType: 'order', ...more });
    await repo(ShipmentLine).save({ tenantId: T, shipmentId: x.id, lineNumber: 1, productId: rice, quantityPlanned: 20, quantityLoaded: loaded, quantityDelivered: loaded });
    return x;
  };
  const link = (recordType: LinkType, recordId: string) => ({ recordType, recordId });

  beforeAll(async () => {
    db = await openTestDb('atlas_test_processes', [ProcessCount, ProcessGoods, Tenant, User, Role, RoleAssignment, PlatformAdmin, Branch, Location, Product, Order, OrderLine, Shipment, ShipmentLine, Transfer, TransferLine, GoodsReceipt, GoodsReceiptLine, ProductionReceipt, Handover, DayTotal, Batch, StockBalance, Recipe, Vehicle, OrganisationSettings, TenantModule, TenantSequence, Process, ProcessVersion, ProcessRun, ProcessRunStep, ProcessRunLink, ProcessRunEvent]);
    for (const name of ['Eze Foods', 'Okoro Riders']) {
      const t = await repo(Tenant).save({ name, slug: name.toLowerCase().replace(' ', '-'), countryCode: 'NG', country: 'NG' });
      await repo(OrganisationSettings).save({ tenantId: t.id, tradingName: name, country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', language: 'en', settings: {} });
      for (const moduleKey of name === 'Eze Foods' ? MODULE_KEYS : ['shipments', 'fleet']) await repo(TenantModule).save({ tenantId: t.id, moduleKey, enabled: true });
      if (T) OTHER = t.id;
      else T = t.id;
    }
    LAGOS = (await repo(Branch).save({ tenantId: T, code: 'LOS', name: 'Lagos', status: 'active' })).id;
    KANO = (await repo(Branch).save({ tenantId: T, code: 'KAN', name: 'Kano', status: 'active' })).id;
    rice = (await repo(Product).save({ tenantId: T, sku: 'RICE', name: 'Rice', unitCode: 'bag' })).id;
    [amaka, kemi, stranger] = [await person(T, 'Amaka Eze'), await person(T, 'Kemi Ade'), await person(OTHER, 'Bola Okoro')];
    const settings: any = { isModuleEnabled: async (t: string, k: string) => t === T || ['shipments', 'fleet'].includes(k) };
    const log: any = { record: async (e: any) => audit.push(e.action) };
    processes = new ProcessesService(db, settings, new SequencesService(db), log);
    const access: any = { getAccess: async () => scopes, requireScope: async (_u: any, p: string) => scopes.get(p) };
    const recipes = new RecipesService(db, { findUnit: async () => ({ allowsDecimals: true }) } as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    runs = new RunsService(db, access, settings, new SequencesService(db), log, { get: () => 'https://atlas.example.com/' } as any, new PlansService(db, access, settings, recipes), processes);
  });
  beforeEach(() => {
    scopes = new Map(['processes.view', 'processes.start', 'orders.view', 'shipments.view', 'transfers.view', 'inventory.view', 'production.view'].map((k) => [k, 'all']));
    audit.length = 0;
  });
  afterAll(() => db?.destroy());

  // ------------------------------------------------------------ maker and checker

  it('a new process waits for somebody else, and nothing starts from it before', async () => {
    const p = await processes.create(amaka, { name: 'Order to delivery', steps: [step('Pack')] });
    expect(p).toMatchObject({ currentVersionId: null, mine: true, mayDecide: false });
    expect(await processes.waitingFor(amaka)).toEqual([]);
    expect(await processes.waitingFor(kemi)).toMatchObject([{ processId: p.id, version: 1 }]);
    await expect(start(p.id)).rejects.toMatchObject(code('PROCESS_NOT_APPROVED'));
    await expect(processes.decide(amaka, p.id, p.versions[0].id, true, null)).rejects.toMatchObject(code('OWN_CHANGE'));
    const done = await processes.decide(kemi, p.id, p.versions[0].id, true, 'Good');
    expect(done.versions[0]).toMatchObject({ status: 'approved', decidedBy: 'Kemi Ade', by: 'Amaka Eze', decisionNote: 'Good' });
    await expect(processes.decide(kemi, p.id, p.versions[0].id, true, null)).rejects.toMatchObject(code('NOT_WAITING'));
    expect(audit).toEqual(['process.created', 'process.approved']);
  });

  it('a change leaves running jobs on the old version, and only one waits at a time', async () => {
    const p = await ready([step('Pack'), step('Send')]);
    const before = await start(p.id);
    const asked = await processes.change(kemi, p.id, { name: 'Better name', note: 'Add a check', steps: [step('Pack'), step('Check'), step('Send')] });
    expect(asked.name).toBe(p.name);
    await expect(processes.change(amaka, p.id, { name: 'X1', steps: [step('Pack')] })).rejects.toMatchObject(code('CHANGE_WAITING'));
    const now = await processes.decide(amaka, p.id, asked.versions[0].id, true, null);
    expect(now.name).toBe('Better name');
    expect(now.versions.map((v) => v.status)).toEqual(['approved', 'replaced']);
    expect((await look(before)).steps).toHaveLength(2);
    expect((await start(p.id)).steps).toHaveLength(3);
  });

  it('refusing needs a reason; only the maker withdraws', async () => {
    const p = await ready([step('Pack')]);
    const a = await processes.change(amaka, p.id, { name: p.name, steps: [step('Pack'), step('Ship')] });
    await expect(processes.decide(kemi, p.id, a.versions[0].id, false, null)).rejects.toMatchObject(code('NOTE_REQUIRED'));
    await expect(processes.withdraw(kemi, p.id, a.versions[0].id)).rejects.toMatchObject(code('NOT_YOURS'));
    expect((await processes.decide(kemi, p.id, a.versions[0].id, false, 'Too long')).versions[0].status).toBe('refused');
    const b = await processes.change(amaka, p.id, { name: p.name, steps: [step('Ship')] });
    expect((await processes.withdraw(amaka, p.id, b.versions[0].id)).versions.map((v) => v.status)).toEqual(['withdrawn', 'refused', 'approved']);
  });

  it('in a one-person business the maker may approve', async () => {
    const p = await processes.create(stranger, { name: 'Ride', steps: [step('Go', { doneWhen: 'goods_left' })] });
    expect(p.mayDecide).toBe(true);
    expect((await processes.decide(stranger, p.id, p.versions[0].id, true, null)).currentVersionId).toBeTruthy();
  });

  it('offers only what the business has features for', async () => {
    expect((await processes.options(OTHER)).templates.map((t) => t.key)).toEqual(['dispatch_ride', 'complaint']);
    await expect(processes.create(stranger, { name: 'Orders', steps: [step('Yes', { doneWhen: 'order_confirmed' })] })).rejects.toMatchObject(code('MOMENT_NOT_AVAILABLE'));
    expect((await processes.options(T)).templates).toHaveLength(TEMPLATES.length);
    expect(TEMPLATES.flatMap((t) => t.steps).every((s) => !s.doneWhen || MOMENT_KEYS.includes(s.doneWhen))).toBe(true);
  });

  it('keeps businesses apart', async () => {
    const p = await ready([step('Pack')]);
    const r = await start(p.id);
    await expect(processes.get(stranger, p.id)).rejects.toMatchObject(code('PROCESS_NOT_FOUND'));
    await expect(runs.get(stranger, r.id, 'all')).rejects.toMatchObject(code('RUN_NOT_FOUND'));
    await expect(runs.act(stranger, r.id, r.steps[0].id, { action: 'done' }, 'all')).rejects.toMatchObject(code('RUN_NOT_FOUND'));
    await expect(runs.start(stranger, { processId: p.id, branchId: LAGOS, title: 'Theirs' }, 'all')).rejects.toMatchObject(code('BRANCH_NOT_ALLOWED'));
    expect((await runs.list(stranger, { page: 1, limit: 20 }, 'all')).total).toBe(0);
  });

  // ------------------------------------------------------------ moving a job

  it('goes step by step, plans the times, and ends', async () => {
    const p = await ready([step('Pack', { minutes: 60 }), step('Load'), step('Send', { minutes: 30 })]);
    let r = await start(p.id);
    expect(states(r)).toEqual(['active', 'waiting', 'waiting']);
    expect(r.steps[1].plannedAt).toBeNull();
    expect(+r.steps[2].plannedAt! - +r.steps[0].plannedAt!).toBe(30 * 60_000);
    await expect(act(r, 1, 'done')).rejects.toMatchObject(code('STEP_NOT_CURRENT'));
    r = await act(r, 0, 'done');
    await expect(act(r, 1, 'skip')).rejects.toMatchObject(code('NOTE_REQUIRED'));
    r = await act(r, 1, 'skip', 'Collected by hand');
    r = await act(r, 0, 'reopen', 'Two bags short');
    expect(states(r)).toEqual(['active', 'skipped', 'waiting']);
    r = await act(r, 0, 'done');
    r = await act(r, 2, 'done');
    expect(r).toMatchObject({ status: 'done' });
    expect(r.history.map((h) => h.kind)).toEqual(['started', 'done', 'skipped', 'reopened', 'done', 'done', 'finished']);
    expect(r.history[2]).toMatchObject({ about: 'Load', note: 'Collected by hand', by: 'Amaka Eze' });
    await expect(act(r, 0, 'note', 'Late note')).rejects.toMatchObject(code('RUN_ENDED'));
  });

  it('a step that needs a check waits for a second person', async () => {
    const p = await ready([step('Count', { needsCheck: true }), step('Send')]);
    let r = await start(p.id);
    r = await act(r, 0, 'done');
    expect(r.steps[0]).toMatchObject({ status: 'checking', mayCheck: false });
    await expect(act(r, 0, 'check')).rejects.toMatchObject(code('OWN_STEP'));
    expect(await runs.needing(T, 'all', 'all', amaka.userId)).toEqual([]);
    expect(await runs.needing(T, 'all', 'all', kemi.userId)).toMatchObject([{ id: r.id, step: 'Count', problem: null }]);
    expect(await runs.needing(T, 'all', null, kemi.userId)).toEqual([]);
    r = await act(r, 0, 'send_back', 'Count again', kemi);
    expect(states(r)).toEqual(['active', 'waiting']);
    r = await act(r, 0, 'done');
    r = await act(r, 0, 'check', undefined, kemi);
    expect(states(r)).toEqual(['done', 'active']);
  });

  it('problems show in the list, the counts and the bell until solved', async () => {
    const p = await ready([step('Pack')]);
    let r = await start(p.id, { branchId: KANO });
    r = await act(r, 0, 'problem', 'Bags are torn');
    expect((await runs.list(amaka, { page: 1, limit: 20, show: 'problem' }, [KANO])).data).toMatchObject([{ id: r.id, problem: true, step: 'Pack', steps: 1, finished: 0 }]);
    expect((await runs.list(amaka, { page: 1, limit: 20, show: 'problem' }, [LAGOS])).total).toBe(0);
    expect(await runs.summary(T, undefined, [KANO])).toMatchObject({ running: 1, problem: 1, late: 0 });
    expect(await runs.needing(T, [KANO], null, kemi.userId)).toMatchObject([{ problem: 'Bags are torn' }]);
    await expect(runs.get(amaka, r.id, [LAGOS])).rejects.toMatchObject(code('RUN_NOT_FOUND'));
    await act(r, 0, 'solved');
    expect((await runs.summary(T, undefined, [KANO])).problem).toBe(0);
    await db.query(`UPDATE process_runs SET due_on = current_date - 2 WHERE id = $1`, [r.id]);
    expect((await runs.summary(T, undefined, [KANO])).late).toBe(1);
    expect((await runs.cancel(amaka, r.id, 'Not needed', 'all')).status).toBe('cancelled');
    expect((await runs.summary(T, undefined, [KANO])).late).toBe(0);
  });

  // ------------------------------------------------------- moved by real records

  it('the order and its shipments move the steps, and planned stands next to what happened', async () => {
    const p = await ready([step('Confirmed', { doneWhen: 'order_confirmed' }), step('Pack'), step('Rider', { doneWhen: 'driver_assigned' }), step('Gone', { doneWhen: 'goods_left' }), step('Delivered', { doneWhen: 'goods_delivered' })]);
    const o = await order();
    let r = await start(p.id, { links: [link('order', o.id)], plannedVehicles: 1 });
    expect(r.goods).toMatchObject([{ name: 'Rice', unit: 'bag', planned: 40, delivered: 0 }]);
    expect(states(r)[0]).toBe('active');
    await repo(Order).update(o.id, { status: 'confirmed', confirmedAt: new Date() });
    expect(await runs.syncAll()).toBe(1);
    expect(await runs.syncAll()).toBe(0);
    r = await look(r);
    expect(r.steps[0]).toMatchObject({ status: 'done', automatic: true, doneBy: null });
    await expect(act(r, 0, 'reopen', 'No')).rejects.toMatchObject(code('STEP_AUTOMATIC'));

    // Two shipments: gone only when both left. The real records may run ahead of "Pack".
    const a = await shipment({ orderId: o.id, status: 'dispatched', dispatchedAt: new Date(), vehicleId: KANO }, 20);
    const b = await shipment({ orderId: o.id, status: 'draft', vehicleId: LAGOS });
    expect(states(await look(r))).toEqual(['done', 'active', 'waiting', 'waiting', 'waiting']);
    await repo(Shipment).update(b.id, { status: 'dispatched', dispatchedAt: new Date() });
    await repo(ShipmentLine).update({ shipmentId: b.id }, { quantityLoaded: 20, quantityDelivered: 18 });
    r = await look(r);
    expect(states(r)).toEqual(['done', 'active', 'done', 'done', 'waiting']);
    await repo(Shipment).update([a.id, b.id], { status: 'delivered', deliveredAt: new Date() });
    expect(states(await look(r))[4]).toBe('waiting'); // the order itself isn't fulfilled yet
    await repo(Order).update(o.id, { status: 'fulfilled' });
    r = await act(r, 1, 'done');
    expect(r.status).toBe('done');
    expect(r.goods).toMatchObject([{ planned: 40, left: 40, delivered: 38 }]);
    expect(r.vehicles).toEqual({ planned: 1, actual: 2 });
  });

  it('receipts, production and transfers count too; drafts and voided ones do not', async () => {
    const p = await ready([step('Made', { doneWhen: 'goods_made', needsCheck: true }), step('In stock', { doneWhen: 'goods_received' }), step('Left', { doneWhen: 'transfer_sent' }), step('Arrived', { doneWhen: 'transfer_received' })]);
    const made = await repo(ProductionReceipt).save({ tenantId: T, number: `PRD-${++n}`, locationId: LAGOS, branchId: LAGOS, productId: rice, quantity: 60, producedAt: '2026-12-01', status: 'voided' });
    const grn = await repo(GoodsReceipt).save({ tenantId: T, number: `GRN-${++n}`, locationId: LAGOS, branchId: LAGOS, receivedAt: '2026-12-01' });
    await repo(GoodsReceiptLine).save({ tenantId: T, receiptId: grn.id, lineNumber: 1, productId: rice, quantity: 60 });
    const trf = await repo(Transfer).save({ tenantId: T, number: `TRF-${++n}`, sourceLocationId: LAGOS, destinationLocationId: KANO, sourceBranchId: LAGOS, destinationBranchId: KANO });
    await repo(TransferLine).save({ tenantId: T, transferId: trf.id, lineNumber: 1, productId: rice, quantityRequested: 10 });
    let r = await start(p.id, { goods: [{ productId: rice, planned: 50 }, { productId: rice, planned: 10 }], links: [link('production', made.id), link('goods_receipt', grn.id), link('transfer', trf.id)] });
    expect(states(r)).toEqual(['active', 'waiting', 'waiting', 'waiting']);
    expect(r.goods).toMatchObject([{ planned: 60, made: 0, received: 0 }]);
    await repo(ProductionReceipt).update(made.id, { status: 'posted' });
    await repo(GoodsReceipt).update(grn.id, { status: 'posted', postedAt: new Date() });
    await repo(Transfer).update(trf.id, { status: 'dispatched', dispatchedAt: new Date() });
    await repo(TransferLine).update({ transferId: trf.id }, { quantityDispatched: 10 });
    r = await look(r);
    expect(states(r)).toEqual(['checking', 'done', 'done', 'waiting']);
    expect(r.goods).toMatchObject([{ made: 60, received: 60, left: 10 }]);
    r = await act(r, 0, 'check', undefined, kemi);
    expect(states(r)).toEqual(['done', 'done', 'done', 'active']);
    await expect(act(r, 3, 'done')).rejects.toMatchObject(code('NOTE_REQUIRED'));
    expect((await act(r, 3, 'done', 'Seen on the phone')).status).toBe('done');
  });

  it('only records this person may see can be linked, once', async () => {
    const p = await ready([step('Pack')]);
    const o = await order();
    let r = await start(p.id);
    scopes.set('orders.view', [KANO]);
    await expect(runs.link(amaka, r.id, link('order', o.id), 'all')).rejects.toMatchObject(code('RECORD_NOT_FOUND'));
    expect((await runs.records(amaka, { type: 'order', q: o.number, limit: 30 })).data).toEqual([]);
    scopes.set('orders.view', [LAGOS]);
    expect((await runs.records(amaka, { type: 'order', q: o.number, limit: 30 })).data).toMatchObject([{ id: o.id }]);
    r = await runs.link(amaka, r.id, link('order', o.id), 'all');
    expect(r).toMatchObject({ links: [{ label: o.number }], goods: [{ planned: 40 }] });
    await expect(runs.link(amaka, r.id, link('order', o.id), 'all')).rejects.toMatchObject(code('ALREADY_LINKED'));
    expect((await runs.list(amaka, { page: 1, limit: 20, recordType: 'order', recordId: o.id }, 'all')).data).toMatchObject([{ id: r.id }]);
    expect((await runs.list(amaka, { page: 1, limit: 20, q: o.number }, 'all')).total).toBe(1);
    expect((await runs.unlink(amaka, r.id, r.links[0].id, 'all')).links).toEqual([]);
  });

  it('two people pressing Done at once count once', async () => {
    const p = await ready([step('Pack'), step('Send')]);
    const r = await start(p.id);
    const both = await Promise.allSettled([act(r, 0, 'done'), act(r, 0, 'done', undefined, kemi)]);
    expect(both.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await look(r)).history.filter((h) => h.kind === 'done')).toHaveLength(1);
  });

  it('learns how long steps really take', async () => {
    const p = await ready([step('Pack', { minutes: 10 })]);
    const r = await start(p.id);
    await db.query(`UPDATE process_run_steps SET started_at = now() - interval '45 minutes', planned_at = now() - interval '35 minutes' WHERE run_id = $1`, [r.id]);
    expect((await look(r)).steps[0].late).toBe(true);
    expect((await runs.list(amaka, { page: 1, limit: 20, show: 'late', q: r.number }, 'all')).total).toBe(1);
    expect((await act(r, 0, 'done')).steps[0].late).toBe(true);
    expect((await processes.get(amaka, p.id)).times).toEqual([{ position: 0, minutes: 45, times: 1 }]);
  });

  // ------------------------------------------------------------ sharing

  it('the shared page shows only marked steps, without names or notes, until it is closed', async () => {
    const none = await ready([step('Pack')]);
    await expect(runs.share(amaka, (await start(none.id)).id, true, 'all')).rejects.toMatchObject(code('NOTHING_TO_SHARE'));
    const p = await ready([step('Pack', { shared: true }), step('Secret price check'), step('Send', { shared: true })]);
    let r = await start(p.id, { note: 'Private' });
    r = await runs.share(amaka, r.id, true, 'all');
    expect(r.shareUrl).toMatch(/^https:\/\/atlas\.example\.com\/r\/[\w-]{24}$/);
    r = await act(r, 0, 'done', 'Bola counted');
    const token = r.shareUrl!.split('/r/')[1];
    const page = await runs.shared(token);
    expect(page.steps).toMatchObject([{ name: 'Pack', status: 'done' }, { name: 'Send', status: 'waiting' }]);
    expect(JSON.stringify(page)).not.toMatch(/Secret|Private|Bola|Amaka/);
    await runs.share(amaka, r.id, false, 'all');
    await expect(runs.shared(token)).rejects.toMatchObject(code('SHARE_CLOSED'));
    await expect(runs.shared("' OR 1=1")).rejects.toMatchObject(code('SHARE_CLOSED'));
  });

  it('a process that is switched off starts nothing new', async () => {
    const p = await ready([step('Pack')]);
    const r = await start(p.id);
    await processes.setActive(kemi, p.id, false);
    await expect(start(p.id)).rejects.toMatchObject(code('PROCESS_INACTIVE'));
    expect((await act(r, 0, 'done')).status).toBe('done');
    expect((await processes.list(T, { page: 1, limit: 20, show: 'off' })).data).toMatchObject([{ id: p.id, isActive: false }]);
  });

  // ---------------------------------------------------------------------- plans

  describe('plans', () => {
    const inDays = (d: number) => new Date(Date.now() + 3_600_000 + d * 86_400_000).toISOString().slice(0, 10); // Lagos
    let oil: string, palm: string, store: string;
    const all = ['inventory.view', 'recipes.view', 'vehicles.view', 'private.costs', 'private.prices', 'handovers.make'];
    const see = () => all.forEach((k) => scopes.set(k, 'all'));
    const make = (quantity: number, more: object = {}) => ({ template: 'make_and_ship', branchId: LAGOS, goods: [{ productId: oil, planned: quantity }], ...more });

    beforeAll(async () => {
      oil = (await repo(Product).save({ tenantId: T, sku: 'OIL', name: 'Palm oil 25L', unitCode: 'can', weightKg: 25, price: 30000 })).id;
      palm = (await repo(Product).save({ tenantId: T, sku: 'FRUIT', name: 'Palm fruit', unitCode: 'kg', costPrice: 200 })).id;
      store = (await repo(Location).save({ tenantId: T, branchId: LAGOS, code: 'IKJ', name: 'Ikeja Store', type: 'warehouse', address: {} })).id;
      await repo(Recipe).save({ tenantId: T, productId: oil, version: 1, status: 'active', makes: 10, allowance: 2, lines: [{ productId: palm, quantity: 1000, waste: 0 }], createdBy: amaka.userId });
      await repo(StockBalance).save({ tenantId: T, branchId: LAGOS, locationId: store, productId: palm, onHand: 30000, reserved: 5000 });
      for (const [capacity, capacityUnit] of [[10, 'tonnes'], [3000, 'kg'], [40, 'pallets']] as const) await repo(Vehicle).save({ tenantId: T, branchId: LAGOS, code: `VEH-${++n}`, registrationNumber: `KJA-${++n}`, type: 'truck', capacity, capacityUnit });
    });

    it('works out materials, loads and money, and says what it does not know', async () => {
      see();
      const e = await runs.estimate(amaka, make(400, { dueOn: inDays(30) }), 'all');
      expect(e.makes).toBe(true);
      expect(e.goods).toMatchObject([{ planned: 400, hasRecipe: true, perDay: null, days: null, short: null }]);
      expect(e.materials).toEqual([{ productId: palm, name: 'Palm fruit', unit: 'kg', needed: 40000, free: 25000, short: 15000 }]);
      expect(e.load).toEqual({ kg: 10000, unweighed: 0, vehicles: 1, trips: 1, fleet: 2 });
      expect(e.money).toEqual({ cost: 8_000_000, costUnknown: 0, value: 12_000_000, priceUnknown: 0 });
      expect(e.steps.find((s) => s.doneWhen === 'goods_made')).toMatchObject({ from: 'process', minutes: 1440 });
      expect(e.spareDays).toBeGreaterThan(20);
      expect((await runs.estimate(amaka, make(1000), 'all')).load).toMatchObject({ kg: 25000, vehicles: 2, trips: 2 });
      expect(await repo(Process).countBy({ tenantId: T, templateKey: 'make_and_ship' })).toBe(0); // looking saves nothing
    });

    it('uses what the branch really makes in a day, once it knows three days', async () => {
      see();
      const day = (d: number, quantity: number, branchId = LAGOS) => repo(DayTotal).save({ tenantId: T, source: 'stock', day: inDays(-d), kind: 'stock.production', branchId, productId: oil, count: 1, quantity });
      await day(1, 80); await day(2, 120); await day(3, 5000, KANO);
      expect((await runs.estimate(amaka, make(400), 'all')).goods[0].perDay).toBeNull();
      await day(4, 100);
      const e = await runs.estimate(amaka, make(450, { startsOn: inDays(1), dueOn: inDays(3) }), 'all');
      expect(e.goods[0]).toMatchObject({ perDay: 100, days: 4.5 });
      expect(e.steps.find((s) => s.doneWhen === 'goods_made')).toMatchObject({ from: 'output', minutes: 5 * 1440 });
      expect(e.startsAt.toISOString()).toBe(`${inDays(1)}T07:00:00.000Z`); // eight in Lagos
      expect(e.spareDays).toBeLessThan(0);
    });

    it('without a step that makes them, the goods have to be in stock', async () => {
      see();
      const e = await runs.estimate(amaka, { template: 'order_to_delivery', branchId: LAGOS, goods: [{ productId: palm, planned: 26000 }] }, 'all');
      expect(e).toMatchObject({ makes: false, materials: null, goods: [{ free: 25000, short: 1000 }], money: { cost: 5_200_000, value: null, priceUnknown: 1 }, load: { kg: 0, unweighed: 1, vehicles: null } });
    });

    it('shows recipes, stock, vehicles and money only to whoever may see them', async () => {
      scopes = new Map<string, 'all' | string[]>([['processes.start', 'all'], ['private.costs', 'all'], ['inventory.view', [KANO]]]);
      expect(await runs.estimate(amaka, make(400), 'all')).toMatchObject({ materials: null, goods: [{ free: null, hasRecipe: true }], load: { vehicles: null, fleet: 0 }, money: null });
      await expect(runs.estimate(amaka, make(400), [KANO])).rejects.toMatchObject(code('BRANCH_NOT_ALLOWED'));
      await expect(runs.estimate(stranger, make(400), 'all')).rejects.toMatchObject(code('PRODUCT_NOT_FOUND'));
    });

    it('a ready-made process needs no approval and is taken over once, a change to it does', async () => {
      expect((await processes.ways(T, 'production to')).data.map((w) => w.template)).toEqual(['make_and_ship', 'make_to_stock']);
      const [a, b] = await Promise.all([start(undefined as any, make(10)), start(undefined as any, make(20), kemi)]);
      expect(a.process.id).toBe(b.process.id);
      expect((await processes.ways(T, 'production to delivery')).data).toMatchObject([{ processId: a.process.id, template: null }]);
      const p = await processes.change(amaka, a.process.id, { name: 'Our way', steps: [step('Made', { doneWhen: 'goods_made' })] });
      await expect(processes.decide(amaka, p.id, p.versions[0].id, true, null)).rejects.toMatchObject(code('OWN_CHANGE'));
      await processes.withdraw(amaka, p.id, p.versions[0].id);
      await expect(runs.start(amaka, { branchId: LAGOS, title: 'Rice' } as any, 'all')).rejects.toMatchObject(code('PROCESS_REQUIRED'));
      await expect(runs.estimate(stranger, { ...make(1), goods: [] }, 'all')).rejects.toMatchObject({ status: 404 }); // no production there
    });

    it('waits for its day, can be changed, and starts by itself or by hand', async () => {
      const go = (more: object) => start(undefined as any, make(400, more));
      await expect(go({ startsOn: inDays(5), dueOn: inDays(4) })).rejects.toMatchObject(code('ENDS_BEFORE_START'));
      let r = await go({ startsOn: inDays(5), dueOn: inDays(20) });
      expect([r.status, ...new Set(states(r))]).toEqual(['planned', 'waiting']);
      await expect(act(r, 0, 'done')).rejects.toMatchObject(code('RUN_NOT_STARTED'));
      const was = r.steps[5].plannedAt!;
      r = await runs.change(amaka, r.id, { title: 'More oil', startsOn: inDays(7), dueOn: inDays(25), goods: [{ productId: oil, planned: 900 }] }, 'all');
      expect(r.history.at(-1)).toMatchObject({ kind: 'changed', note: expect.stringContaining('900 can Palm oil 25L, was 400') });
      expect(+r.steps[5].plannedAt! - +was).toBe((2 + 5) * 86_400_000); // two days later, and nine days to make them instead of four
      expect(await runs.list(amaka, { page: 1, limit: 20, show: 'planned' }, 'all')).toMatchObject({ total: 1, data: [{ title: 'More oil', startsOn: inDays(7) }] });
      await runs.syncAll();
      expect((await look(r)).status).toBe('planned');
      await repo(ProcessRun).update(r.id, { startsOn: inDays(0) });
      await Promise.all([runs.syncAll(), runs.syncAll()]);
      r = await look(r);
      expect([r.status, r.steps[0].status, r.history.filter((h) => h.kind === 'started').map((h) => h.by)]).toEqual(['running', 'active', [null]]);
      await expect(runs.begin(amaka, r.id, 'all')).rejects.toMatchObject(code('RUN_BEGUN'));
      const x = await runs.begin(amaka, (await go({ startsOn: inDays(5) })).id, 'all');
      expect([x.status, x.startsOn]).toEqual(['running', inDays(0)]);
      expect(Math.abs(+x.steps[0].plannedAt! - Date.now() - 86_400_000)).toBeLessThan(60_000); // counted from now
      await runs.cancel(amaka, x.id, 'Not needed', 'all');
      await expect(runs.change(amaka, x.id, { title: 'Again' }, 'all')).rejects.toMatchObject(code('RUN_ENDED'));
    });

    it('made means all of it, and goods two people still count come in by themselves', async () => {
      see();
      let r = await start((await ready([step('Made', { doneWhen: 'goods_made' })])).id, { goods: [{ productId: oil, planned: 100 }] });
      const made = async (quantity: number) => repo(ProductionReceipt).save({ tenantId: T, number: `PRD-${++n}`, locationId: store, branchId: LAGOS, productId: oil, quantity, producedAt: '2026-12-01', status: 'posted' });
      r = await runs.link(amaka, r.id, link('production', (await made(60)).id), 'all');
      expect([r.status, r.goods[0].made]).toEqual(['running', 60]);
      expect((await runs.needs(amaka, r.id, 'all'))!.materials).toMatchObject([{ needed: 4000 }]); // for the 40 still to make
      const h = await repo(Handover).save({ tenantId: T, number: `HND-${++n}`, stage: HandoverStage.PRODUCTION, branchId: LAGOS, locationId: store, lines: [], makerId: amaka.userId });
      const loading = await repo(Handover).save({ tenantId: T, number: `HND-${++n}`, stage: HandoverStage.SHIPMENT_LOADING, branchId: LAGOS, sourceId: LAGOS, lines: [], makerId: amaka.userId });
      await expect(runs.link(amaka, r.id, link('handover', loading.id), 'all')).rejects.toMatchObject(code('RECORD_NOT_FOUND'));
      r = await runs.link(amaka, r.id, link('handover', h.id), 'all');
      expect(r.status).toBe('running');
      await repo(Handover).update(h.id, { status: HandoverStatus.CONFIRMED, resultId: (await made(40)).id });
      r = await look(r);
      expect([r.status, r.goods[0].made]).toEqual(['done', 100]);
      expect(await runs.needs(amaka, r.id, 'all')).toBeNull();
    });
  });
});
