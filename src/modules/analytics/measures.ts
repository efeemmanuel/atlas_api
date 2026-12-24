/**
 * Every figure of the analytics, in one place: how it is added up from day_totals (`t`, with the product as `p`), and what somebody must be allowed to see for it.
 * Screens, files, forecasts and the assistant all ask for figures by these names, so they can never disagree.
 */
import { AccessMap } from './rights';

export const PARTS = ['sales', 'deliveries', 'costs', 'stock'] as const;
export type Part = (typeof PARTS)[number];
interface Measure { sum: string; part: Part; needs?: string[] }

const PRICES = 'private.prices', COSTS = 'private.costs';
const of = (column: 'count' | 'quantity' | 'amount', ...kinds: string[]) => `coalesce(sum(t.${column}) FILTER (WHERE t.kind IN (${kinds.map((k) => `'${k}'`).join(',')})), 0)::float8`;
/** At what the goods cost today; a product without a cost price adds nothing. */
const worth = (...kinds: string[]) => `coalesce(sum(t.quantity * p.cost_price) FILTER (WHERE t.kind IN (${kinds.map((k) => `'${k}'`).join(',')})), 0)::float8`;

const all = <T extends Record<string, Measure>>(m: T) => m;
export const MEASURES = all({
  orders: { sum: of('count', 'orders'), part: 'sales' },
  cancelled: { sum: of('count', 'orders.cancelled'), part: 'sales' },
  units: { sum: of('quantity', 'sales'), part: 'sales' },
  /** By line, so it can be split by product; together it is what the orders come to. */
  orderValue: { sum: of('amount', 'sales'), part: 'sales', needs: [PRICES] },
  discounts: { sum: of('amount', 'discount'), part: 'sales', needs: [PRICES] },
  invoiced: { sum: of('amount', 'invoiced'), part: 'sales', needs: [PRICES] },
  paid: { sum: of('amount', 'paid'), part: 'sales', needs: [PRICES] },
  goodsCost: { sum: of('amount', 'invoiced.cost'), part: 'sales', needs: [PRICES, COSTS] },
  /** Charged for goods whose cost isn't known: left out of the profit. */
  unknownCost: { sum: `(coalesce(sum(t.amount) FILTER (WHERE t.kind = 'invoiced' AND t.product_id IS NOT NULL), 0) - coalesce(sum(t.amount) FILTER (WHERE t.kind = 'invoiced.known'), 0))::float8`, part: 'sales', needs: [PRICES, COSTS] },
  /** What was charged, less what those goods had cost. A service has no goods. */
  profit: { sum: `(coalesce(sum(t.amount) FILTER (WHERE t.kind = 'invoiced.known' OR (t.kind = 'invoiced' AND t.product_id IS NULL)), 0) - coalesce(sum(t.amount) FILTER (WHERE t.kind = 'invoiced.cost'), 0))::float8`, part: 'sales', needs: [PRICES, COSTS] },

  delivered: { sum: of('count', 'trips', 'trips.late'), part: 'deliveries' },
  late: { sum: of('count', 'trips.late'), part: 'deliveries' },
  failed: { sum: of('count', 'trips.failed'), part: 'deliveries' },

  deliveryCosts: { sum: of('amount', 'cost'), part: 'costs' },
  service: { sum: of('amount', 'vehicle_service'), part: 'costs' },

  made: { sum: of('quantity', 'flow.made'), part: 'stock' },
  bought: { sum: of('quantity', 'flow.bought'), part: 'stock' },
  missing: { sum: of('quantity', 'flow.missing', 'goods.short'), part: 'stock' },
  damaged: { sum: of('quantity', 'flow.damaged', 'goods.written_off'), part: 'stock' },
  found: { sum: of('quantity', 'flow.found'), part: 'stock' },
  missingValue: { sum: worth('flow.missing', 'goods.short'), part: 'stock', needs: [COSTS] },
  damagedValue: { sum: worth('flow.damaged', 'goods.written_off'), part: 'stock', needs: [COSTS] },
  foundValue: { sum: worth('flow.found'), part: 'stock', needs: [COSTS] },
  /** Units missing or damaged whose cost isn't known: the money above leaves them out. */
  unvalued: { sum: `coalesce(sum(t.quantity) FILTER (WHERE t.kind IN ('flow.missing', 'goods.short', 'flow.damaged', 'goods.written_off') AND p.cost_price IS NULL), 0)::float8`, part: 'stock', needs: [COSTS] },
  /** More material used than the recipes say; below zero is less. */
  extraMaterials: { sum: worth('material.difference'), part: 'stock', needs: [COSTS] },
  counts: { sum: of('count', 'handover', 'handover.recounted', 'handover.settled'), part: 'stock' },
  /** Two people counted differently at first. */
  countsDiffered: { sum: of('count', 'handover.recounted', 'handover.settled'), part: 'stock' },
});
export type MeasureKey = keyof typeof MEASURES;
export const MEASURE_KEYS = Object.keys(MEASURES) as MeasureKey[];

export const partsOf = (access: AccessMap): Part[] => PARTS.filter((p) => access.has(`analytics.${p}`));
export const maySee = (access: AccessMap, key: MeasureKey) => {
  const m: Measure = MEASURES[key];
  return access.has(`analytics.${m.part}`) && (m.needs ?? []).every((n) => access.has(n));
};
