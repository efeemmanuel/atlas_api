/**
 * Every figure of the analytics, in one place: how it is added up from day_totals (`t`, with the product as `p`), and what somebody must be allowed to see for it.
 * Screens, files, forecasts and the assistant all ask for figures by these names, so they can never disagree.
 */
import { AccessMap } from './rights';

export const PARTS = ['sales', 'deliveries', 'costs', 'stock'] as const;
export type Part = (typeof PARTS)[number];
/** `feature`: the feature it comes from; off = the figure is not there. */
interface Measure { sum: string; part: Part; feature: string; needs?: string[]; /** Not shown while this feature is on: another figure says it better. */ unless?: string }

const PRICES = 'private.prices', COSTS = 'private.costs';
const of = (column: 'count' | 'quantity' | 'amount', ...kinds: string[]) => `coalesce(sum(t.${column}) FILTER (WHERE t.kind IN (${kinds.map((k) => `'${k}'`).join(',')})), 0)::float8`;
/** At what the goods cost today; a product without a cost price adds nothing. */
const worth = (...kinds: string[]) => `coalesce(sum(t.quantity * p.cost_price) FILTER (WHERE t.kind IN (${kinds.map((k) => `'${k}'`).join(',')})), 0)::float8`;

const all = <T extends Record<string, Measure>>(m: T) => m;
export const MEASURES = all({
  orders: { sum: of('count', 'orders'), part: 'sales', feature: 'orders' },
  cancelled: { sum: of('count', 'orders.cancelled'), part: 'sales', feature: 'orders' },
  units: { sum: of('quantity', 'sales'), part: 'sales', feature: 'orders' },
  /** By line, so it can be split by product; together it is what the orders come to. */
  orderValue: { sum: of('amount', 'sales'), part: 'sales', feature: 'orders', needs: [PRICES] },
  discounts: { sum: of('amount', 'discount'), part: 'sales', feature: 'orders', needs: [PRICES] },
  invoiced: { sum: of('amount', 'invoiced'), part: 'sales', feature: 'invoices', needs: [PRICES] },
  paid: { sum: of('amount', 'paid'), part: 'sales', feature: 'invoices', needs: [PRICES] },
  goodsCost: { sum: of('amount', 'invoiced.cost'), part: 'sales', feature: 'invoices', needs: [PRICES, COSTS] },
  /** Charged for goods whose cost isn't known: left out of the profit. */
  unknownCost: { sum: `(coalesce(sum(t.amount) FILTER (WHERE t.kind = 'invoiced' AND t.product_id IS NOT NULL), 0) - coalesce(sum(t.amount) FILTER (WHERE t.kind = 'invoiced.known'), 0))::float8`, part: 'sales', feature: 'invoices', needs: [PRICES, COSTS] },
  /** What was charged, less what those goods had cost. A service has no goods. */
  profit: { sum: `(coalesce(sum(t.amount) FILTER (WHERE t.kind = 'invoiced.known' OR (t.kind = 'invoiced' AND t.product_id IS NULL)), 0) - coalesce(sum(t.amount) FILTER (WHERE t.kind = 'invoiced.cost'), 0))::float8`, part: 'sales', feature: 'invoices', needs: [PRICES, COSTS] },
  /** The same for who makes no invoices: what was ordered, less what those goods cost today. */
  orderProfit: { sum: `(coalesce(sum(t.amount) FILTER (WHERE t.kind = 'sales' AND p.cost_price IS NOT NULL), 0) - coalesce(sum(t.quantity * p.cost_price) FILTER (WHERE t.kind = 'sales'), 0))::float8`, part: 'sales', feature: 'orders', needs: [PRICES, COSTS], unless: 'invoices' },

  delivered: { sum: of('count', 'trips', 'trips.late'), part: 'deliveries', feature: 'shipments' },
  late: { sum: of('count', 'trips.late'), part: 'deliveries', feature: 'shipments' },
  failed: { sum: of('count', 'trips.failed'), part: 'deliveries', feature: 'shipments' },

  deliveryCosts: { sum: of('amount', 'cost'), part: 'costs', feature: 'costs' },
  /** What customers pay for deliveries and waiting; the profit leaves out deliveries without a price. */
  deliveryIncome: { sum: of('amount', 'delivery.charge', 'delivery.waiting'), part: 'costs', feature: 'costs', needs: [PRICES] },
  deliveryProfit: { sum: `(coalesce(sum(t.amount) FILTER (WHERE t.kind IN ('delivery.charge', 'delivery.waiting')), 0) - coalesce(sum(t.amount) FILTER (WHERE t.kind = 'delivery.cost'), 0))::float8`, part: 'costs', feature: 'costs', needs: [PRICES] },
  fuel: { sum: of('quantity', 'fuel'), part: 'costs', feature: 'costs' },
  waitingHours: { sum: `round((coalesce(sum(t.quantity) FILTER (WHERE t.kind = 'wait'), 0) / 60)::numeric, 1)::float8`, part: 'deliveries', feature: 'shipments' },
  service: { sum: of('amount', 'vehicle_service'), part: 'costs', feature: 'fleet' },
  /** Vehicles given out: what the payment days asked for, and what came in. */
  hireCharged: { sum: of('amount', 'hire.charged'), part: 'costs', feature: 'hires', needs: [PRICES] },
  hirePaid: { sum: of('amount', 'hire.paid'), part: 'costs', feature: 'hires', needs: [PRICES] },
  /** Passenger transport: tickets paid less what went back, who travelled, and the seats that left empty. */
  ticketMoney: { sum: `(coalesce(sum(t.amount) FILTER (WHERE t.kind = 'ticket.paid'), 0) - coalesce(sum(t.amount) FILTER (WHERE t.kind = 'ticket.refunded'), 0))::float8`, part: 'costs', feature: 'passengers', needs: [PRICES] },
  passengers: { sum: of('count', 'bus.trip'), part: 'costs', feature: 'passengers' },
  emptySeats: { sum: of('quantity', 'bus.trip'), part: 'costs', feature: 'passengers' },
  /** Cash on delivery that reached the office, the part of it that is the clients', and what was missing when it was counted. */
  cashCollected: { sum: of('amount', 'cash.collected'), part: 'costs', feature: 'cash', needs: [PRICES] },
  cashForClients: { sum: of('amount', 'cash.for_client'), part: 'costs', feature: 'cash', needs: [PRICES] },
  cashShort: { sum: of('amount', 'cash.short'), part: 'costs', feature: 'cash', needs: [PRICES] },

  made: { sum: of('quantity', 'flow.made'), part: 'stock', feature: 'production' },
  bought: { sum: of('quantity', 'flow.bought'), part: 'stock', feature: 'inventory' },
  missing: { sum: of('quantity', 'flow.missing', 'goods.short'), part: 'stock', feature: 'inventory' },
  damaged: { sum: of('quantity', 'flow.damaged', 'goods.written_off'), part: 'stock', feature: 'inventory' },
  found: { sum: of('quantity', 'flow.found'), part: 'stock', feature: 'inventory' },
  missingValue: { sum: worth('flow.missing', 'goods.short'), part: 'stock', feature: 'inventory', needs: [COSTS] },
  damagedValue: { sum: worth('flow.damaged', 'goods.written_off'), part: 'stock', feature: 'inventory', needs: [COSTS] },
  foundValue: { sum: worth('flow.found'), part: 'stock', feature: 'inventory', needs: [COSTS] },
  /** Units missing or damaged whose cost isn't known: the money above leaves them out. */
  unvalued: { sum: `coalesce(sum(t.quantity) FILTER (WHERE t.kind IN ('flow.missing', 'goods.short', 'flow.damaged', 'goods.written_off') AND p.cost_price IS NULL), 0)::float8`, part: 'stock', feature: 'inventory', needs: [COSTS] },
  /** More material used than the recipes say; below zero is less. */
  extraMaterials: { sum: worth('material.difference'), part: 'stock', feature: 'production', needs: [COSTS] },
});
export type MeasureKey = keyof typeof MEASURES;
export const MEASURE_KEYS = Object.keys(MEASURES) as MeasureKey[];

/** A part shows when somebody may see it and one of its figures is there. */
export const partsOf = (access: AccessMap): Part[] => PARTS.filter((p) => access.has(`analytics.${p}`) && MEASURE_KEYS.some((k) => MEASURES[k].part === p && maySee(access, k)));
export const maySee = (access: AccessMap, key: MeasureKey) => {
  const m: Measure = MEASURES[key];
  return access.has(`analytics.${m.part}`) && access.has(`feature:${m.feature}`) && !(m.unless && access.has(`feature:${m.unless}`)) && (m.needs ?? []).every((n) => access.has(n));
};
