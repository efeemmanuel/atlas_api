/** The process's own book of goods: what it still has, which goods go first, and the counts a step opens by itself. */
import { DataSource, EntityManager } from 'typeorm';
import { round3 } from '../inventory/stock.service';
import { CountKind, CountLine, Lot, ProcessCount } from './goods.entity';
import { ProcessErrors } from './processes.errors';
import type { ProcessRun, ProcessRunStep } from './process.entity';

type Db = DataSource | EntityManager;
export interface Left extends Lot { locationId: string }

/** What a process still has, the oldest goods first: joined ones before its own, then what expires first. */
export const leftOf = (db: Db, runId: string): Promise<Left[]> =>
  db.query(
    `SELECT g.origin_run_id AS "originRunId", g.product_id AS "productId", g.batch_id AS "batchId", g.location_id AS "locationId", sum(g.quantity)::float8 AS quantity
       FROM process_goods g JOIN process_runs o ON o.id = g.origin_run_id LEFT JOIN batches b ON b.id = g.batch_id
      WHERE g.run_id = $1 GROUP BY g.origin_run_id, g.product_id, g.batch_id, g.location_id, o.begun_at, b.expires_at HAVING sum(g.quantity) > 0
      ORDER BY o.begun_at NULLS LAST, b.expires_at NULLS LAST, g.origin_run_id, g.batch_id`,
    [runId],
  );

/** Takes an amount of one product out of these goods, the oldest first; the batches that really left go before that. */
export function take(from: Lot[], productId: string, amount: number, batches: (string | null)[] = []): Lot[] {
  const mine = from.filter((l) => l.productId === productId && l.quantity > 0);
  const order = [...mine.filter((l) => batches.includes(l.batchId)), ...mine.filter((l) => !batches.includes(l.batchId))];
  const out: Lot[] = [];
  let need = amount;
  for (const l of order) {
    if (need <= 0) break;
    const n = round3(Math.min(need, l.quantity));
    l.quantity = round3(l.quantity - n);
    need = round3(need - n);
    out.push({ originRunId: l.originRunId, productId, batchId: l.batchId, quantity: n });
  }
  return out;
}

export const sumOf = (lots: { productId: string; quantity: number }[], productId: string) => round3(lots.filter((l) => l.productId === productId).reduce((n, l) => n + l.quantity, 0));
export const gapOf = (l: Pick<CountLine, 'counted' | 'expected'>) => round3((l.counted ?? 0) - l.expected);

/** Lines to count, with what should be there. */
export async function linesFor(m: Db, tenantId: string, wanted: { productId: string; expected: number }[]): Promise<CountLine[]> {
  const products: { id: string; name: string; unit: string; batched: boolean; expires: boolean }[] = await m.query(
    `SELECT id, name, unit_code AS unit, is_batch_tracked AS batched, has_expiry AS expires FROM products WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenantId, wanted.map((w) => w.productId)]);
  return wanted.map((w) => {
    const p = products.find((x) => x.id === w.productId);
    if (!p) throw ProcessErrors.productNotFound();
    return { productId: p.id, name: p.name, unit: p.unit, batched: p.batched, expires: p.expires, expected: w.expected, counted: null };
  });
}

export async function openCount(m: EntityManager, run: ProcessRun, stepId: string, kind: CountKind, locationId: string, lines: CountLine[], more: Partial<ProcessCount> = {}): Promise<ProcessCount> {
  const [place] = await m.query(`SELECT branch_id AS branch FROM locations WHERE id = $1 AND tenant_id = $2`, [locationId, run.tenantId]);
  if (!place) throw ProcessErrors.locationNotFound();
  return m.save(ProcessCount, m.create(ProcessCount, { tenantId: run.tenantId, runId: run.id, stepId, kind, locationId, branchId: place.branch, lines, ...more }));
}

/** What an order still wants of the products this process has. */
export async function orderNeeds(m: Db, tenantId: string, orderId: string): Promise<{ status: string; number: string; locations: (string | null)[]; lines: { lineId: string; productId: string; locationId: string | null; quantity: number }[] }> {
  const [o] = await m.query(`SELECT number, status::text AS status FROM orders WHERE id = $1 AND tenant_id = $2`, [orderId, tenantId]);
  const lines = o ? await m.query(`SELECT id AS "lineId", product_id AS "productId", ship_from_location_id AS "locationId", (quantity - quantity_shipped)::float8 AS quantity FROM order_lines WHERE order_id = $1 AND tenant_id = $2 AND quantity > quantity_shipped ORDER BY line_number`, [orderId, tenantId]) : [];
  return { number: o?.number ?? '', status: o?.status ?? '', lines, locations: [...new Set<string | null>(lines.map((l: any) => l.locationId))] };
}
export const SENDABLE = ['confirmed', 'processing', 'partially_fulfilled'];

/**
 * The counts of the current step. Coming in: what was planned and hasn't come yet. A count: every warehouse where this process has goods. Going out: each confirmed
 * order on it that has no count yet. Moves are asked for by a person. A count already there for this turn isn't made again.
 */
export async function openCounts(m: EntityManager, run: ProcessRun, step: ProcessRunStep): Promise<ProcessCount[]> {
  const there = (await m.find(ProcessCount, { where: { runId: run.id, stepId: step.id } })).filter((c) => c.status !== 'cancelled');
  const thisTurn = there.filter((c) => c.status !== 'approved' || !step.startedAt || +c.createdAt >= +step.startedAt);
  if (step.goods === 'in') {
    if (thisTurn.length || !run.locationId) return [];
    const [came, goods] = [there.filter((c) => c.status === 'approved').flatMap((c) => c.lines), run.goods.filter((g) => g.productId)];
    const wanted = goods.map((g) => ({ productId: g.productId!, expected: round3(Math.max(0, g.planned - came.filter((l) => l.productId === g.productId).reduce((n, l) => n + (l.counted ?? 0), 0))) })).filter((w) => w.expected > 0);
    return wanted.length ? [await openCount(m, run, step.id, 'in', run.locationId, await linesFor(m, run.tenantId, wanted))] : [];
  }
  if (step.goods === 'count') {
    if (thisTurn.length) return [];
    const left = await leftOf(m, run.id);
    const made: ProcessCount[] = [];
    for (const place of new Set(left.map((l) => l.locationId))) {
      const here = left.filter((l) => l.locationId === place);
      made.push(await openCount(m, run, step.id, 'count', place, await linesFor(m, run.tenantId, [...new Set(here.map((l) => l.productId))].map((productId) => ({ productId, expected: sumOf(here, productId) })))));
    }
    return made;
  }
  if (step.goods !== 'out') return [];
  const orders: { id: string }[] = await m.query(
    `SELECT o.id FROM process_run_links k JOIN orders o ON o.id = k.record_id AND o.tenant_id = k.tenant_id
      WHERE k.run_id = $1 AND k.record_type = 'order' AND o.status::text = ANY($2) AND NOT EXISTS (SELECT 1 FROM process_counts c WHERE c.run_id = $1 AND c.order_id = o.id AND c.status <> 'cancelled') ORDER BY k.created_at`,
    [run.id, SENDABLE],
  );
  const made: ProcessCount[] = [];
  for (const o of orders) {
    const c = await openOrder(m, run, step.id, o.id);
    if (c) made.push(c);
  }
  return made;
}

/** The count of what goes out for one order. Null: this process has nothing it asks for. */
export async function openOrder(m: EntityManager, run: ProcessRun, stepId: string, orderId: string): Promise<ProcessCount | null> {
  const [need, left] = [await orderNeeds(m, run.tenantId, orderId), await leftOf(m, run.id)];
  // An order leaves from one warehouse; the first one where this process has something for it.
  const place = need.locations.find((p) => p && need.lines.some((l) => l.locationId === p && sumOf(left.filter((x) => x.locationId === p), l.productId) > 0));
  if (!place) return null;
  const here = left.filter((l) => l.locationId === place);
  const wanted = [...new Set(need.lines.filter((l) => l.locationId === place).map((l) => l.productId))]
    .map((productId) => ({ productId, expected: Math.min(sumOf(need.lines.filter((l) => l.locationId === place), productId), sumOf(here, productId)) })).filter((w) => w.expected > 0);
  return openCount(m, run, stepId, 'out', place, await linesFor(m, run.tenantId, wanted), { orderId });
}
