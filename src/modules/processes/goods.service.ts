/**
 * GoodsService: the counts of a process.
 *   Whoever counts isn't told what should be there. Whoever approves is somebody else, sees both numbers, and writes down why they differ and who pays.
 *   Where not everything needs a second person (access/approvals.ts), a count that matches closes by itself; one that differs still waits.
 *   Only an approved count moves stock, through the same records as everywhere in Atlas (goods receipts, transfers, shipments, adjustments), so goods matching
 *   and analytics see it by themselves. What was approved is what the next step expects.
 */
import { HttpException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService, BranchScope } from '../access/access.service';
import { needsSecond } from '../access/approvals';
import { holdersOf } from '../access/holders';
import { AdjustmentsService } from '../inventory/adjustments.service';
import { ReceiptsService } from '../inventory/receipts.service';
import { round3, StockService } from '../inventory/stock.service';
import { NoticesService } from '../notices/notices.service';
import { ProductionService } from '../production/production.service';
import { Product } from '../products/entities/product.entity';
import { SettingsService } from '../settings/settings.service';
import { Shipment, ShipmentLine } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { TransferLine } from '../transfers/transfer.entity';
import { TransfersService } from '../transfers/transfers.service';
import { factsOf } from './facts';
import { gapOf, Left, leftOf, linesFor, openCount, openOrder, orderNeeds, SENDABLE, sumOf, take } from './goods.book';
import { ApproveCountDto, CountDto, MoveDto } from './goods.dto';
import { BookKind, CountLine, Lot, ProcessCount, ProcessGoods } from './goods.entity';
import { ProcessRun, ProcessRunStep } from './process.entity';
import { ProcessErrors } from './processes.errors';
import { needsOther } from './processes.service';
import { RunsService } from './runs.service';

const within = (scope: BranchScope | undefined, branchId: string) => scope === 'all' || !!scope?.includes(branchId);

@Injectable()
export class GoodsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly runs: RunsService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly stock: StockService,
    private readonly receipts: ReceiptsService,
    private readonly production: ProductionService,
    private readonly transfers: TransfersService,
    private readonly shipments: ShipmentsService,
    private readonly adjustments: AdjustmentsService,
    private readonly notices: NoticesService,
  ) {}

  // =================================================================== counting

  async count(user: AuthUser, runId: string, countId: string, dto: CountDto) {
    const matches = await this.db.transaction(async (m) => {
      const { run, c } = await this.lock(m, user, runId, countId, 'processes.count');
      if (c.status !== 'open') throw ProcessErrors.notNow();
      // Whoever wrote down what should come already knows the answer; whoever counted the goods away does too.
      const knows = c.kind === 'in' ? run.startedBy === user.userId : c.kind === 'arrive' && !!(await m.query(`SELECT 1 FROM process_counts WHERE run_id = $1 AND kind = 'send' AND record_id = $2 AND counted_by = $3`, [runId, c.recordId, user.userId])).length;
      if (knows && (await needsOther(m, user.tenantId, user.userId, 'processes.count', c.branchId, 'important'))) throw c.kind === 'in' ? ProcessErrors.planned() : ProcessErrors.countedAway();

      const given = new Map<string, CountDto['lines']>();
      for (const l of dto.lines) given.set(l.productId, [...(given.get(l.productId) ?? []), l]);
      const extra = [...given.keys()].filter((id) => !c.lines.some((l) => l.productId === id));
      if (extra.length && c.kind !== 'in') throw ProcessErrors.productNotFound();
      const all = [...c.lines, ...(extra.length ? await linesFor(m, user.tenantId, extra.map((productId) => ({ productId, expected: 0 }))) : [])];
      const lines: CountLine[] = [];
      for (const l of all) {
        const mine = given.get(l.productId);
        if (!mine) throw ProcessErrors.countAll(l.name);
        if (mine.length > 1 && !(l.batched && c.kind === 'in')) throw ProcessErrors.countOnce(l.name);
        const product = await m.findOneByOrFail(Product, { id: l.productId, tenantId: user.tenantId });
        for (const x of mine) {
          if (!x.quantity) continue;
          await this.stock.assertQuantity(user.tenantId, product, x.quantity);
          if (c.kind === 'in' && run.comesFrom !== 'stock') await this.stock.checkIncomingLine(user.tenantId, { productId: l.productId, quantity: x.quantity, batchNumber: x.batchNumber, expiresAt: x.expiresAt });
        }
        lines.push({ ...l, counted: round3(mine.reduce((n, x) => n + x.quantity, 0)), ...(l.batched && c.kind === 'in' && { entries: mine.map((x) => ({ batchNumber: x.batchNumber ?? null, expiresAt: x.expiresAt ?? null, quantity: x.quantity })) }) });
      }
      Object.assign(c, { lines, note: dto.note ?? null, status: 'counted', countedBy: user.userId, countedAt: new Date() });
      await m.save(ProcessCount, c);
      const step = await m.findOneByOrFail(ProcessRunStep, { id: c.stepId });
      await this.runs.note(m, run, 'counted', step.name, dto.note ?? null, user.userId);
      await this.runs.log(m, user, 'process_run.counted', run, { step: step.name, lines: lines.map((l) => `${l.counted} ${l.unit} ${l.name}`) });
      return lines.every((l) => gapOf(l) === 0) && !(await needsSecond(m, user.tenantId, user.userId, 'routine'));
    });
    // The count is kept whatever happens here: with no driver chosen yet, for example, it waits for somebody to approve it.
    if (matches) await this.settle(user, runId, countId).catch((e) => { if (!(e instanceof HttpException)) throw e; });
    return this.seen(user, runId);
  }

  async sendBack(user: AuthUser, runId: string, countId: string, why: string) {
    const tell = await this.db.transaction(async (m) => {
      const { run, c } = await this.lock(m, user, runId, countId, 'processes.approve');
      if (c.status !== 'counted') throw ProcessErrors.notNow();
      const [who, step] = [c.countedBy, await m.findOneByOrFail(ProcessRunStep, { id: c.stepId })];
      c.rounds = [...c.rounds, { lines: c.lines.map((l) => ({ productId: l.productId, counted: l.counted })), by: who, at: c.countedAt!.toISOString(), sentBackBy: user.userId, why }];
      // What wasn't expected was only the counter's own addition.
      Object.assign(c, { status: 'open', countedBy: null, countedAt: null, note: null, lines: c.lines.filter((l) => l.expected > 0).map(({ entries: _, ...l }) => ({ ...l, counted: null })) });
      await m.save(ProcessCount, c);
      await this.runs.note(m, run, 'recount', step.name, why, user.userId);
      await this.runs.log(m, user, 'process_run.recount', run, { step: step.name, why });
      return () => this.notices.tell(user.tenantId, [who], { title: `Please count again: ${run.title}`, detail: `${step.name}. ${why}`, href: `/plans/${run.id}` });
    });
    await tell();
    return this.seen(user, runId);
  }

  // =================================================================== approving

  async approve(user: AuthUser, runId: string, countId: string, dto: ApproveCountDto) {
    await this.settle(user, runId, countId, dto);
    return this.seen(user, runId);
  }

  /** Without `dto` it matched, and closes in the name of whoever counted. */
  private async settle(user: AuthUser, runId: string, countId: string, dto?: ApproveCountDto) {
    const tell = await this.db.transaction(async (m) => {
      const { run, c } = await this.lock(m, user, runId, countId, dto ? 'processes.approve' : 'processes.count');
      if (c.status !== 'counted') throw ProcessErrors.notNow();
      if (dto && c.countedBy === user.userId && (await needsOther(m, user.tenantId, user.userId, 'processes.approve', c.branchId, 'important'))) throw ProcessErrors.ownCount();
      const short = c.lines.filter((l) => gapOf(l) < 0);
      const differs = c.lines.some((l) => gapOf(l) !== 0);
      if (differs && !dto?.gapReason) throw ProcessErrors.gapReason();
      // Fewer going out than asked for isn't a loss: the rest is still in the warehouse, and the last count shows it.
      const lost = short.length > 0 && c.kind !== 'out' && c.kind !== 'send';
      if (lost && !dto?.payer) throw ProcessErrors.whoPays();
      if (dto?.payer && dto.payer !== 'business' && !dto.payerName) throw ProcessErrors.payerName();
      Object.assign(c, {
        status: 'approved', approvedBy: dto ? user.userId : null, approvedAt: new Date(), gapReason: differs ? dto!.gapReason : null,
        ...(lost && { payer: dto!.payer, payerName: dto!.payer === 'business' ? null : dto!.payerName, payAmount: dto!.payer === 'business' ? null : (dto!.payAmount ?? null) }),
      });
      const step = await m.findOneByOrFail(ProcessRunStep, { id: c.stepId });
      const next = await this.carryOut(m, user, run, c);
      await m.save(ProcessCount, c);
      const said = c.lines.filter((l) => gapOf(l) !== 0).map((l) => `${l.name}: ${l.counted} of ${l.expected} ${l.unit}`).join(', ');
      await this.runs.note(m, run, 'approved', step.name, [said, c.gapReason].filter(Boolean).join('. ').slice(0, 500) || (dto ? null : 'The count matched'), dto ? user.userId : null);
      await this.runs.log(m, user, dto ? 'process_run.count_approved' : 'process_run.count_matched', run, { step: step.name, ...(said && { gap: said, reason: c.gapReason, payer: c.payer, payerName: c.payerName }) });

      // Coming in and counting finish when every count is approved. Moves and orders can go on until somebody says that was all.
      const waiting = await m.count(ProcessCount, { where: [{ runId, stepId: step.id, status: 'open' }, { runId, stepId: step.id, status: 'counted' }] });
      if ((c.kind === 'in' || c.kind === 'count') && !waiting) await m.update(ProcessRunStep, step.id, { status: 'done', doneAt: new Date(), doneBy: user.userId });
      await this.runs.moveOn(m, run, (await factsOf(m, [runId])).get(runId));
      const arrivals = next ? (await holdersOf(m, user.tenantId, 'processes.count', next.branchId)).map((p) => p.id).filter((id) => id !== c.countedBy) : [];
      const owners = lost ? (await holdersOf(m, user.tenantId, 'processes.close', c.branchId)).map((p) => p.id).filter((id) => id !== user.userId) : [];
      return async () => {
        await this.notices.tell(user.tenantId, arrivals, { title: `Goods are on their way to you: ${run.title}`, detail: `Count them when they arrive. ${run.number}`, href: `/plans/${run.id}` });
        await this.notices.tell(user.tenantId, owners, { title: `Goods are missing: ${run.title}`, detail: `${said}. ${c.gapReason}`, href: `/plans/${run.id}` });
      };
    });
    await tell();
  }

  /** The real records behind an approved count, and the process's own book. Gives the count of the arrival when goods were sent on. */
  private async carryOut(m: EntityManager, user: AuthUser, run: ProcessRun, c: ProcessCount): Promise<ProcessCount | null> {
    const T = user.tenantId;
    const counted = c.lines.filter((l) => l.counted! > 0);
    const left = (await leftOf(m, run.id)).filter((l) => l.locationId === c.locationId);
    const own = (l: Omit<Lot, 'originRunId'>): Lot => ({ originRunId: run.id, ...l });

    if (c.kind === 'in') {
      if (!counted.length) return null;
      if (run.comesFrom === 'stock') {
        const lots: Lot[] = [];
        for (const l of counted) lots.push(...(await this.unclaimed(m, T, c.locationId, l)).map((x) => own({ productId: l.productId, ...x })));
        await this.book(m, run, c, 'in', lots, 1);
        return null;
      }
      const incoming = counted.flatMap((l) => (l.entries ?? [{ batchNumber: null, expiresAt: null, quantity: l.counted! }]).filter((e) => e.quantity > 0).map((e) => ({ productId: l.productId, quantity: e.quantity, batchNumber: e.batchNumber ?? undefined, expiresAt: e.expiresAt ?? undefined })));
      if (run.comesFrom === 'made') {
        for (const x of incoming) {
          const made = await this.production.createIn(m, user, { ...x, locationId: c.locationId, note: `Process ${run.number}` });
          await this.book(m, run, c, 'in', [own({ productId: x.productId, batchId: made.batchId, quantity: x.quantity })], 1);
          Object.assign(c, { recordType: 'production', recordId: made.id });
        }
        return null;
      }
      const id = await this.receipts.createIn(m, user, { locationId: c.locationId, supplierPartnerId: run.supplierPartnerId ?? undefined, reference: run.number, note: `Process ${run.number}: ${run.title}`.slice(0, 1000), lines: incoming });
      const { lines } = await this.receipts.postIn(m, user, id);
      Object.assign(c, { recordType: 'goods_receipt', recordId: id });
      await this.book(m, run, c, 'in', lines.map((l) => own({ productId: l.productId, batchId: l.batchId, quantity: l.quantity })), 1);
      return null;
    }

    if (c.kind === 'count') {
      const changes: { productId: string; batchId: string | null; counted: number; change: number }[] = [];
      for (const l of c.lines) {
        const gap = gapOf(l);
        if (gap < 0) {
          const lots = take(left, l.productId, -gap);
          for (const p of await this.inStock(m, T, c.locationId, l, -gap, lots.map((x) => x.batchId))) changes.push({ productId: l.productId, batchId: p.batchId, counted: l.counted!, change: -p.quantity });
          await this.book(m, run, c, 'missing', lots, -1);
        } else if (gap > 0) {
          const like = left.find((x) => x.productId === l.productId);
          changes.push({ productId: l.productId, batchId: like?.batchId ?? null, counted: l.counted!, change: gap });
          await this.book(m, run, c, 'found', [{ originRunId: like?.originRunId ?? run.id, productId: l.productId, batchId: like?.batchId ?? null, quantity: gap }], 1);
        }
      }
      const id = await this.adjustments.fromCount(m, user, { locationId: c.locationId, branchId: c.branchId, number: run.number, lines: changes }, (i) => ProcessErrors.heldForOrders(i.product.name));
      if (id) Object.assign(c, { recordType: 'stock_adjustment', recordId: id });
      return null;
    }

    if (c.kind === 'send') {
      if (!counted.length) return null;
      for (const l of counted) if (l.counted! > sumOf(left, l.productId)) throw ProcessErrors.notThatMany(l.name, sumOf(left, l.productId), l.unit);
      const lots = counted.flatMap((l) => take(left, l.productId, l.counted!));
      const lines: { productId: string; batchId?: string; quantity: number; batchOverrideReason: string }[] = [];
      for (const l of counted) for (const p of await this.inStock(m, T, c.locationId, l, l.counted!, lots.filter((x) => x.productId === l.productId).map((x) => x.batchId))) lines.push({ productId: l.productId, batchId: p.batchId ?? undefined, quantity: p.quantity, batchOverrideReason: `The goods of ${run.number}` });
      const id = await this.transfers.sendNow(m, user, { sourceLocationId: c.locationId, destinationLocationId: c.otherLocationId!, note: `Process ${run.number}`, lines });
      Object.assign(c, { recordType: 'transfer', recordId: id });
      await this.book(m, run, c, 'sent', lots, -1);
      return openCount(m, run, c.stepId, 'arrive', c.otherLocationId!, counted.map(({ entries: _, ...l }) => ({ ...l, expected: l.counted!, counted: null })), { otherLocationId: c.locationId, lots, recordType: 'transfer', recordId: id });
    }

    if (c.kind === 'arrive') {
      for (const l of c.lines) if (l.counted! > l.expected) throw ProcessErrors.moreThanSent(l.name, l.expected, l.unit);
      const sent = await m.find(TransferLine, { where: { transferId: c.recordId!, tenantId: T }, order: { lineNumber: 'ASC' } });
      const got = new Map(c.lines.map((l) => [l.productId, l.counted!]));
      await this.transfers.receiveIn(m, user, c.recordId!, sent.map((t) => {
        const n = round3(Math.min(got.get(t.productId) ?? 0, t.quantityDispatched ?? 0));
        got.set(t.productId, round3((got.get(t.productId) ?? 0) - n));
        return { lineId: t.id, quantity: n, ...(n < (t.quantityDispatched ?? 0) && { shortfallReason: c.gapReason! }) };
      }));
      const lots = c.lots.map((l) => ({ ...l }));
      await this.book(m, run, c, 'arrived', c.lines.flatMap((l) => take(lots, l.productId, l.counted!)), 1);
      // Never in the warehouse of this process, so it isn't taken from it: only written down.
      await m.update(ProcessCount, c.id, { lots: lots.filter((l) => l.quantity > 0) });
      c.lots = lots.filter((l) => l.quantity > 0);
      return null;
    }

    // Going out, for one order.
    if (!counted.length) return null;
    for (const l of counted) if (l.counted! > l.expected) throw ProcessErrors.moreThanOrdered(l.name, l.expected, l.unit);
    const need = await orderNeeds(m, T, c.orderId!);
    if (!SENDABLE.includes(need.status)) throw ProcessErrors.orderNotReady(need.number);
    let shipment: Shipment;
    const spread = <L extends { productId: string | null; quantity: number }>(lines: L[]) => {
      const todo = new Map(counted.map((l) => [l.productId, l.counted!]));
      const out = lines.map((l) => { const n = round3(Math.min(todo.get(l.productId!) ?? 0, l.quantity)); todo.set(l.productId!, round3((todo.get(l.productId!) ?? 0) - n)); return { l, n }; });
      return { out, over: [...todo].find(([, n]) => n > 0)?.[0] };
    };
    if (await this.settings.isModuleEnabled(T, 'shipments')) {
      // With Logistics somebody chooses the driver first; Atlas follows the goods from here.
      const [ready] = await m.query(`SELECT id FROM shipments WHERE tenant_id = $1 AND order_id = $2 AND origin_location_id = $3 AND status::text IN ('assigned','ready') ORDER BY created_at LIMIT 1`, [T, c.orderId, c.locationId]);
      if (!ready) throw ProcessErrors.driverFirst(need.number);
      const planned = await m.find(ShipmentLine, { where: { shipmentId: ready.id, tenantId: T }, order: { lineNumber: 'ASC' } });
      const { out, over } = spread(planned.map((l) => ({ id: l.id, productId: l.productId, quantity: l.quantityPlanned })));
      if (over) throw ProcessErrors.notOnShipment(counted.find((l) => l.productId === over)!.name);
      await this.shipments.dispatchIn(m, user, ready.id, out.map(({ l, n }) => ({ lineId: l.id, quantity: n })));
      shipment = await m.findOneByOrFail(Shipment, { id: ready.id });
    } else {
      const { out } = spread(need.lines.filter((l) => l.locationId === c.locationId));
      shipment = await this.shipments.handOver(m, user, c.orderId!, out.filter((x) => x.n > 0).map(({ l, n }) => ({ sourceLineId: l.lineId, quantity: n })), 'Collected at the warehouse');
    }
    Object.assign(c, { recordType: 'shipment', recordId: shipment.id });
    const gone = await m.find(ShipmentLine, { where: { shipmentId: shipment.id, tenantId: T } });
    await this.book(m, run, c, 'out', counted.flatMap((l) => take(left, l.productId, l.counted!, gone.filter((g) => g.productId === l.productId).flatMap((g) => g.batches.map((b) => b.batchId)))), -1);
    return null;
  }

  private async book(m: EntityManager, run: ProcessRun, c: ProcessCount, kind: BookKind, lots: Lot[], sign: 1 | -1) {
    if (lots.length) await m.insert(ProcessGoods, lots.map((l) => ({ tenantId: run.tenantId, runId: run.id, kind, countId: c.id, originRunId: l.originRunId, productId: l.productId, batchId: l.batchId, locationId: c.locationId, quantity: sign * l.quantity })));
  }

  /** Which batches it can really be taken from: this process's own first, then what expires first. */
  private async inStock(m: EntityManager, tenantId: string, locationId: string, l: CountLine, amount: number, batches: (string | null)[]) {
    const rows: { batchId: string | null; quantity: number }[] = await m.query(
      `SELECT s.batch_id AS "batchId", (s.on_hand - s.reserved)::float8 AS quantity FROM stock_balances s LEFT JOIN batches b ON b.id = s.batch_id
        WHERE s.tenant_id = $1 AND s.location_id = $2 AND s.product_id = $3 AND s.on_hand > s.reserved ORDER BY b.expires_at NULLS LAST, s.id`, [tenantId, locationId, l.productId]);
    const got = take(rows.map((r) => ({ ...r, productId: l.productId, originRunId: '' })), l.productId, amount, batches);
    if (sumOf(got, l.productId) < amount) throw ProcessErrors.heldForOrders(l.name);
    return got.map(({ batchId, quantity }) => ({ batchId, quantity }));
  }

  /** Goods already in the warehouse, that no other process has. */
  private async unclaimed(m: EntityManager, tenantId: string, locationId: string, l: CountLine) {
    const [{ here, held }] = await m.query(
      `SELECT (SELECT coalesce(sum(on_hand), 0) FROM stock_balances WHERE tenant_id = $1 AND location_id = $2 AND product_id = $3)::float8 AS here,
              (SELECT coalesce(sum(quantity), 0) FROM process_goods WHERE tenant_id = $1 AND location_id = $2 AND product_id = $3)::float8 AS held`, [tenantId, locationId, l.productId]);
    if (l.counted! > round3(here - held)) throw ProcessErrors.notInStock(l.name, Math.max(0, round3(here - held)), l.unit);
    return this.inStock(m, tenantId, locationId, l, l.counted!, []);
  }

  // ================================================================ asking for a count

  /** Goods to another warehouse: how many leave is counted there, and again on arrival. */
  async move(user: AuthUser, runId: string, dto: MoveDto) {
    await this.db.transaction(async (m) => {
      const run = await this.open(m, user, runId);
      const step = await this.current(m, run, 'move');
      if (dto.fromLocationId === dto.toLocationId) throw ProcessErrors.samePlace();
      await this.runs.assertPlace(user.tenantId, dto.toLocationId);
      const left = (await leftOf(m, runId)).filter((l) => l.locationId === dto.fromLocationId);
      const busy = await m.find(ProcessCount, { where: [{ runId, kind: 'send', locationId: dto.fromLocationId, status: 'open' }, { runId, kind: 'send', locationId: dto.fromLocationId, status: 'counted' }] });
      const lines = await linesFor(m, user.tenantId, dto.lines.map((l) => ({ productId: l.productId, expected: l.quantity })));
      for (const l of lines) {
        const free = round3(sumOf(left, l.productId) - busy.flatMap((c) => c.lines).filter((x) => x.productId === l.productId).reduce((n, x) => n + x.expected, 0));
        if (l.expected > free) throw ProcessErrors.notThatMany(l.name, Math.max(0, free), l.unit);
      }
      await openCount(m, run, step.id, 'send', dto.fromLocationId, lines, { otherLocationId: dto.toLocationId });
      await this.runs.note(m, run, 'asked', step.name, lines.map((l) => l.name).join(', ').slice(0, 500), user.userId);
      await this.runs.log(m, user, 'process_run.move_asked', run, { lines: lines.map((l) => `${l.expected} ${l.unit} ${l.name}`) });
    });
    return this.seen(user, runId);
  }

  /** What is still to go of an order that left in part. */
  async rest(user: AuthUser, runId: string, orderId: string) {
    await this.db.transaction(async (m) => {
      const run = await this.open(m, user, runId);
      const step = await this.current(m, run, 'out');
      if (!(await m.query(`SELECT 1 FROM process_run_links WHERE run_id = $1 AND record_type = 'order' AND record_id = $2`, [runId, orderId])).length) throw ProcessErrors.recordNotFound();
      if (await m.exists(ProcessCount, { where: [{ runId, orderId, status: 'open' }, { runId, orderId, status: 'counted' }] })) throw ProcessErrors.countOpen();
      const need = await orderNeeds(m, user.tenantId, orderId);
      if (!SENDABLE.includes(need.status)) throw ProcessErrors.orderNotReady(need.number);
      if (!(await openOrder(m, run, step.id, orderId))) throw ProcessErrors.nothingForOrder(need.number);
      await this.runs.note(m, run, 'asked', step.name, need.number, user.userId);
    });
    return this.seen(user, runId);
  }

  /** A count nobody needs after all, before anybody approved it. */
  async drop(user: AuthUser, runId: string, countId: string) {
    await this.db.transaction(async (m) => {
      const run = await this.open(m, user, runId);
      const c = await m.findOneBy(ProcessCount, { id: countId, runId });
      // Goods on the road have to be counted when they arrive, and those coming in have their step to skip.
      if (!c || (c.kind !== 'send' && c.kind !== 'out') || (c.status !== 'open' && c.status !== 'counted')) throw ProcessErrors.notNow();
      await m.update(ProcessCount, c.id, { status: 'cancelled' });
      const step = await m.findOneByOrFail(ProcessRunStep, { id: c.stepId });
      await this.runs.note(m, run, 'dropped', step.name, null, user.userId);
      await this.runs.log(m, user, 'process_run.count_dropped', run, { step: step.name });
    });
    return this.seen(user, runId);
  }

  // =========================================================== joining and closing

  /** What another process has left comes to this one. It stays marked as that one's goods, and leaves first. */
  async join(user: AuthUser, runId: string, fromId: string) {
    if (runId === fromId) throw ProcessErrors.recordNotFound();
    await this.db.transaction(async (m) => {
      const scope = await this.access.requireScope(user, 'processes.start');
      const locked = new Map<string, ProcessRun>();
      for (const id of [runId, fromId].sort()) locked.set(id, await this.runs.find(m, user.tenantId, id, scope, true));
      const [run, from] = [locked.get(runId)!, locked.get(fromId)!];
      if (!run.hasGoods || !from.hasGoods || (run.status !== 'planned' && run.status !== 'running') || (from.status !== 'running' && from.status !== 'done')) throw ProcessErrors.cantJoin();
      const open = (id: string, kinds: string[]) => m.query(`SELECT 1 FROM process_counts WHERE run_id = $1 AND status IN ('open','counted') AND kind = ANY($2) LIMIT 1`, [id, kinds]);
      if ((await open(fromId, ['in', 'count', 'send', 'arrive', 'out'])).length || (await open(runId, ['count'])).length) throw ProcessErrors.countOpen();
      const left = await leftOf(m, fromId);
      if (!left.length) throw ProcessErrors.nothingLeft(from.number);
      await m.insert(ProcessGoods, left.flatMap((l) => [
        { tenantId: user.tenantId, ...l, runId: fromId, kind: 'passed_on' as const, quantity: -l.quantity, otherRunId: runId },
        { tenantId: user.tenantId, ...l, runId, kind: 'joined' as const, otherRunId: fromId },
      ]));
      await this.runs.note(m, run, 'joined', from.number, null, user.userId);
      await this.runs.note(m, from, 'joined', run.number, null, user.userId);
      await this.runs.log(m, user, 'process_run.joined', run, { from: from.number });
    });
    return this.seen(user, runId);
  }

  /** Processes with goods left over, to join to this one. */
  async joinable(user: AuthUser, runId: string) {
    const scope = await this.access.requireScope(user, 'processes.start');
    const run = await this.runs.find(this.db.manager, user.tenantId, runId, scope);
    return this.db.query(
      `SELECT r.id, r.number, r.title, r.status, r.begun_at AS "begunAt", (SELECT jsonb_agg(jsonb_build_object('name', x.name, 'unit', x.unit, 'quantity', x.quantity) ORDER BY x.name) FROM (
                SELECT p.name, p.unit_code AS unit, sum(g.quantity)::float8 AS quantity FROM process_goods g JOIN products p ON p.id = g.product_id WHERE g.run_id = r.id GROUP BY p.id HAVING sum(g.quantity) > 0) x) AS goods
         FROM process_runs r WHERE r.tenant_id = $1 AND r.id <> $2 AND r.has_goods AND r.status IN ('running','done') AND ($3::uuid[] IS NULL OR r.branch_id = ANY($3))
          AND NOT EXISTS (SELECT 1 FROM process_counts c WHERE c.run_id = r.id AND c.status IN ('open','counted'))
          AND EXISTS (SELECT 1 FROM process_goods g WHERE g.run_id = r.id GROUP BY g.product_id HAVING sum(g.quantity) > 0) ORDER BY r.begun_at LIMIT 30`,
      [user.tenantId, run.id, scope === 'all' ? null : scope],
    );
  }

  async close(user: AuthUser, runId: string, note: string | null) {
    await this.db.transaction(async (m) => {
      const run = await this.runs.find(m, user.tenantId, runId, await this.access.requireScope(user, 'processes.close'), true);
      if (!run.hasGoods || run.status !== 'running') throw ProcessErrors.ended();
      const steps = await m.find(ProcessRunStep, { where: { runId }, order: { position: 'ASC' } });
      const todo = steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
      if (todo) throw ProcessErrors.stepsLeft(todo.name);
      await m.update(ProcessRun, runId, { status: 'done', finishedAt: new Date(), closedBy: user.userId });
      await this.runs.note(m, run, 'closed', null, note, user.userId);
      await this.runs.log(m, user, 'process_run.closed', run, { note });
    });
    return this.seen(user, runId);
  }

  /** Whoever had to pay for what was missing has paid. */
  async paid(user: AuthUser, runId: string, countId: string, paid: boolean) {
    await this.db.transaction(async (m) => {
      const run = await this.runs.find(m, user.tenantId, runId, await this.access.requireScope(user, 'processes.close'), true);
      const c = await m.findOneBy(ProcessCount, { id: countId, runId, status: 'approved' });
      if (!c?.payer || c.payer === 'business' || !!c.paidAt === paid) throw ProcessErrors.notNow();
      await m.update(ProcessCount, c.id, { paidAt: paid ? new Date() : null, paidNotedBy: user.userId });
      await this.runs.note(m, run, paid ? 'paid' : 'unpaid', c.payerName?.slice(0, 100) ?? null, null, user.userId);
      await this.runs.log(m, user, paid ? 'process_run.gap_paid' : 'process_run.gap_unpaid', run, { payerName: c.payerName, amount: c.payAmount });
    });
    return this.seen(user, runId);
  }

  // ==================================================================== helpers

  /** The run and one of its counts, for somebody who holds this permission where the counting happens. */
  private async lock(m: EntityManager, user: AuthUser, runId: string, countId: string, permission: string) {
    const scope = await this.access.requireScope(user, permission);
    const run = await this.runs.find(m, user.tenantId, runId, 'all', true);
    const c = await m.findOneBy(ProcessCount, { id: countId, runId });
    if (!c || !within(scope, c.branchId)) throw ProcessErrors.countNotFound();
    if (run.status !== 'running') throw ProcessErrors.ended();
    return { run, c };
  }
  private async open(m: EntityManager, user: AuthUser, runId: string) {
    const run = await this.runs.find(m, user.tenantId, runId, await this.access.requireScope(user, 'processes.update'), true);
    if (run.status === 'planned') throw ProcessErrors.notStarted();
    if (run.status !== 'running') throw ProcessErrors.ended();
    return run;
  }
  private async current(m: EntityManager, run: ProcessRun, goods: 'move' | 'out') {
    const step = await m.findOneBy(ProcessRunStep, { runId: run.id, status: 'active', goods });
    if (!step) throw ProcessErrors.notNow();
    return step;
  }
  private async seen(user: AuthUser, runId: string) {
    return this.runs.get(user, runId, await this.access.requireScope(user, 'processes.view'));
  }
}
export type { Left };
