/** What one person sees of the goods of a process. What should be there stays hidden from whoever may still count it. */
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { round3 } from '../inventory/stock.service';
import { BranchScope } from '../access/access.service';
import { gapOf } from './goods.book';
import { CountKind, ProcessCount } from './goods.entity';
import { ProcessRun, ProcessRunStep } from './process.entity';
import { namesOf, needsOther } from './processes.service';

type Held = Map<string, BranchScope>;
const may = (held: Held, permission: string, branchId: string) => { const s = held.get(permission); return s === 'all' || !!s?.includes(branchId); };

/** Counts still to be made that this person could make. Whoever wrote down what comes in knows it already. */
const blindTo = (user: AuthUser, held: Held, run: Pick<ProcessRun, 'startedBy'>, c: Pick<ProcessCount, 'kind' | 'status' | 'branchId'>) =>
  c.status === 'open' && may(held, 'processes.count', c.branchId) && !(c.kind === 'in' && run.startedBy === user.userId);

/** Counts, but neither approves nor closes: until a process is closed, such a person learns no number but their own. */
export const onlyCounts = (user: AuthUser, held: Held, run: Pick<ProcessRun, 'branchId' | 'status' | 'startedBy'>) =>
  (run.status === 'planned' || run.status === 'running') && run.startedBy !== user.userId && may(held, 'processes.count', run.branchId) && !may(held, 'processes.approve', run.branchId) && !may(held, 'processes.close', run.branchId);

export async function goodsView(m: EntityManager | DataSource, user: AuthUser, run: ProcessRun, held: Held, steps: ProcessRunStep[]) {
  if (!run.hasGoods) return null;
  const T = run.tenantId;
  const counts = await m.getRepository(ProcessCount).find({ where: { runId: run.id }, order: { createdAt: 'ASC', id: 'ASC' } });
  const shown = counts.filter((c) => c.status !== 'cancelled');
  const [name, places, orders, book, joins, documents, soloCount, soloApprove, [supplier]] = await Promise.all([
    namesOf(m, T, [run.closedBy, ...counts.flatMap((c) => [c.countedBy, c.approvedBy, ...c.rounds.flatMap((r) => [r.by, r.sentBackBy])])]),
    m.query(`SELECT id, name FROM locations WHERE tenant_id = $1 AND (id = ANY($2::uuid[]) OR id IN (SELECT location_id FROM process_goods WHERE run_id = $3))`, [T, counts.flatMap((c) => [c.locationId, c.otherLocationId]).filter(Boolean), run.id]),
    m.query(`SELECT o.id, o.number, p.name AS customer, p.tier::text AS tier, o.status::text AS status, (SELECT coalesce(sum(greatest(l.quantity - l.quantity_shipped, 0)), 0)::float8 FROM order_lines l WHERE l.order_id = o.id) AS "stillToGo",
               (SELECT s.id FROM shipments s WHERE s.tenant_id = $1 AND s.order_id = o.id AND s.status::text NOT IN ('cancelled','returned') ORDER BY s.created_at DESC LIMIT 1) AS "shipmentId",
               (SELECT s.status::text FROM shipments s WHERE s.tenant_id = $1 AND s.order_id = o.id AND s.status::text NOT IN ('cancelled','returned') ORDER BY s.created_at DESC LIMIT 1) AS "shipmentStatus"
               FROM process_run_links k JOIN orders o ON o.id = k.record_id AND o.tenant_id = k.tenant_id JOIN partners p ON p.id = o.customer_partner_id WHERE k.run_id = $2 AND k.record_type = 'order' ORDER BY k.created_at`, [T, run.id]),
    m.query(`SELECT g.product_id AS "productId", p.name, p.unit_code AS unit, g.kind, g.location_id AS "locationId", g.origin_run_id AS "originRunId", sum(g.quantity)::float8 AS quantity
               FROM process_goods g JOIN products p ON p.id = g.product_id WHERE g.run_id = $1 GROUP BY g.product_id, p.name, p.unit_code, g.kind, g.location_id, g.origin_run_id`, [run.id]),
    m.query(`SELECT r.id, r.number, r.title, g.kind, sum(abs(g.quantity))::float8 AS quantity FROM process_goods g JOIN process_runs r ON r.id = g.other_run_id WHERE g.run_id = $1 GROUP BY r.id, g.kind ORDER BY r.number`, [run.id]),
    m.query(`SELECT id, number FROM goods_receipts WHERE tenant_id = $1 AND id = ANY($2::uuid[]) UNION ALL SELECT id, number FROM transfers WHERE tenant_id = $1 AND id = ANY($2::uuid[]) UNION ALL SELECT id, number FROM shipments WHERE tenant_id = $1 AND id = ANY($2::uuid[])
             UNION ALL SELECT id, number FROM stock_adjustments WHERE tenant_id = $1 AND id = ANY($2::uuid[]) UNION ALL SELECT id, number FROM production_receipts WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [T, counts.map((c) => c.recordId).filter(Boolean)]),
    needsOther(m, T, user.userId, 'processes.count', run.branchId, 'important').then((x) => !x),
    needsOther(m, T, user.userId, 'processes.approve', run.branchId, 'important').then((x) => !x),
    run.supplierPartnerId ? m.query(`SELECT id, name FROM partners WHERE id = $1 AND tenant_id = $2`, [run.supplierPartnerId, T]) : [],
  ]);
  const place = (id: string | null) => places.find((p: any) => p.id === id)?.name ?? null;
  const costs: { id: string; cost: number | null }[] = held.has('private.costs') ? await m.query(`SELECT id, cost_price::float8 AS cost FROM products WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [T, counts.flatMap((c) => c.lines.map((l) => l.productId))]) : [];

  const hidden = shown.filter((c) => blindTo(user, held, run, c));
  const hides = (...kinds: CountKind[]) => hidden.some((c) => kinds.includes(c.kind));
  const only = onlyCounts(user, held, run);
  /** What was counted before tells what should be there now, so it is kept back too. */
  const secret = only || hides('count', 'arrive') || (hides('in') && !book.length);
  const orderFor = (o: any) => (only || hidden.some((c) => c.orderId === o.id) ? { ...o, stillToGo: null, more: o.stillToGo > 0 } : { ...o, more: o.stillToGo > 0 });
  const step = (c: ProcessCount) => steps.find((s) => s.id === c.stepId);

  const sheets = shown.map((c) => {
    // Whoever approved it knows it already.
    const masked = only || (secret && c.status === 'approved' && c.approvedBy !== user.userId);
    const blind = hidden.includes(c) || masked;
    const knows = (c.kind === 'in' && run.startedBy === user.userId) || (c.kind === 'arrive' && counts.some((x) => x.kind === 'send' && x.recordId === c.recordId && x.countedBy === user.userId));
    const settled = c.status === 'approved';
    const worth = settled && c.kind !== 'out' && c.kind !== 'send' && held.has('private.costs') ? c.lines.reduce<number | null>((n, l) => {
      const cost = costs.find((x) => x.id === l.productId)?.cost;
      return gapOf(l) >= 0 ? n : cost == null || n === null ? null : n - gapOf(l) * cost;
    }, 0) : undefined;
    return {
      id: c.id, stepId: c.stepId, step: step(c)?.name ?? '', kind: c.kind, status: c.status, place: place(c.locationId), other: place(c.otherLocationId), order: orders.filter((o: any) => o.id === c.orderId).map(orderFor)[0] ?? null, note: c.note,
      lines: c.lines.map((l) => ({ ...l, expected: blind ? null : l.expected, ...(masked && c.countedBy !== user.userId && { counted: null, entries: undefined }), gap: blind || l.counted === null ? null : gapOf(l) })),
      countedBy: name(c.countedBy), countedAt: c.countedAt, approvedBy: name(c.approvedBy), approvedAt: c.approvedAt, /** Nobody had to look: what was counted is what should be there. */ matched: settled && !c.approvedBy, ...(masked ? { gapReason: null, payer: null, payerName: null, payAmount: null, paidAt: null } : { gapReason: c.gapReason, payer: c.payer, payerName: c.payerName, payAmount: c.payAmount, paidAt: c.paidAt, worth }),
      record: c.recordId && c.recordType ? { type: c.recordType, id: c.recordId, number: documents.find((d: any) => d.id === c.recordId)?.number ?? '' } : null,
      // The numbers of an earlier count would give away what was wrong with it.
      rounds: c.rounds.map((r) => ({ by: name(r.by), at: r.at, sentBackBy: name(r.sentBackBy), why: r.why, lines: blind ? [] : r.lines })),
      you: {
        count: c.status === 'open' && may(held, 'processes.count', c.branchId) && (!knows || soloCount),
        /** Why somebody who counts may not count this one. */
        knows: c.status === 'open' && may(held, 'processes.count', c.branchId) && knows && !soloCount,
        approve: c.status === 'counted' && may(held, 'processes.approve', c.branchId) && (c.countedBy !== user.userId || soloApprove),
        own: c.status === 'counted' && c.countedBy === user.userId && !soloApprove,
        drop: (c.kind === 'send' || c.kind === 'out') && (c.status === 'open' || c.status === 'counted') && may(held, 'processes.update', run.branchId),
        pay: settled && !masked && !!c.payer && c.payer !== 'business' && may(held, 'processes.close', run.branchId),
      },
    };
  });

  // Every product's way through the process. Hidden while this person could still count what is there.
  const flow = secret ? null : [...new Map(book.map((b: any) => [b.productId, b])).values()].map((p: any) => {
    const of = (...kinds: string[]) => round3(book.filter((b: any) => b.productId === p.productId && kinds.includes(b.kind)).reduce((n: number, b: any) => n + b.quantity, 0));
    const inCounts = (kinds: CountKind[], f: (l: ProcessCount['lines'][number]) => number) => round3(shown.filter((c) => c.status === 'approved' && kinds.includes(c.kind)).flatMap((c) => c.lines).filter((l) => l.productId === p.productId).reduce((n, l) => n + f(l), 0));
    const lost = (l: ProcessCount['lines'][number]) => Math.max(0, -gapOf(l));
    const lostOnTheWay = inCounts(['arrive'], lost);
    return {
      productId: p.productId, name: p.name, unit: p.unit, expected: hides('in') ? null : inCounts(['in'], (l) => l.expected), came: of('in'), joined: of('joined'), out: -of('out'), passedOn: -of('passed_on'), found: of('found'),
      missing: round3(-of('missing') + lostOnTheWay), onTheWay: round3(-of('sent') - of('arrived') - lostOnTheWay), left: of('in', 'joined', 'out', 'passed_on', 'found', 'missing', 'sent', 'arrived'),
      places: places.map((x: any) => ({ id: x.id, name: x.name, quantity: round3(book.filter((b: any) => b.productId === p.productId && b.locationId === x.id).reduce((n: number, b: any) => n + b.quantity, 0)) })).filter((x: any) => x.quantity > 0),
    };
  });
  const going = run.status === 'running';
  /** What is where, so goods can be moved on. Without the amounts while those are hidden. */
  const here = places.map((x: any) => ({ id: x.id, name: x.name, goods: [...new Map(book.map((b: any) => [b.productId, b])).values()].map((p: any) => ({
    productId: p.productId, name: p.name, unit: p.unit, quantity: round3(book.filter((b: any) => b.productId === p.productId && b.locationId === x.id).reduce((n: number, b: any) => n + b.quantity, 0)),
  })).filter((g) => g.quantity > 0).map((g) => ({ ...g, quantity: flow ? g.quantity : null })) })).filter((x: any) => x.goods.length);
  return {
    comesFrom: run.comesFrom, supplier: supplier ?? null, sheets, flow, here, orders: orders.map(orderFor),
    joins: joins.map((j: any) => ({ id: j.id, number: j.number, title: j.title, from: j.kind === 'joined', quantity: secret ? null : j.quantity })),
    closedBy: name(run.closedBy),
    hidesPlanned: only || hides('in'),
    you: {
      open: run.status === 'planned' && may(held, 'processes.open', run.branchId) && (run.startedBy !== user.userId || !(await needsOther(m, T, user.userId, 'processes.open', run.branchId, 'routine'))),
      ownDraft: run.status === 'planned' && run.startedBy === user.userId,
      close: going && may(held, 'processes.close', run.branchId) && steps.every((s) => s.status === 'done' || s.status === 'skipped'),
      join: (going || run.status === 'planned') && may(held, 'processes.start', run.branchId),
      cancel: run.status === 'planned' || !book.length,
    },
  };
}
