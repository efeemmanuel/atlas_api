/**
 * AnalyticsService: figures over time, side by side and compared, all read from the permanent store (modules/facts).
 *   figures   totals now and before, and one row per day, week, month or quarter
 *   rank      the same figures per product, customer, branch, warehouse or reason
 *   trips     drivers, vehicles and areas by their trips
 *   roads     how fast the business's own vehicles moved, where and at which hour
 *   seasons   what each month and weekday is usually like
 *   ahead     forecasts (forecast.ts), and how long the stock lasts
 * A figure somebody may not see isn't worked out for them at all.
 */
import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { BranchScope } from '../access/access.service';
import { addDays, addMonths, daysBetween } from '../billing/days';
import { AheadQuery, AnalyticsQuery, RankQuery } from './analytics.dto';
import { forecast, Week } from './forecast';
import { MeasureKey, MEASURE_KEYS, MEASURES, maySee, partsOf } from './measures';
import { AccessMap } from './rights';

export type Unit = 'day' | 'week' | 'month' | 'quarter';
export interface Range { from: string; to: string }
export type Figures = Partial<Record<MeasureKey, number>>;
interface Where extends Range { branches: string[] | null; product?: string; partner?: string }

const LONGEST = 5 * 366;
/** Fewer trips than this say nothing about a driver, an area or an hour. */
export const FEW_TRIPS = 5;
/** A square needs this many passes at an hour before its speed counts. */
const PASSES = 3;
const AHEAD = { week: 8, max: 26 };

const DIMENSION = {
  products: { column: 'product_id', table: 'products', name: 'x.name', keys: ['invoiced', 'orderValue', 'units', 'profit', 'discounts', 'made', 'missing', 'missingValue', 'damaged'] },
  customers: { column: 'partner_id', table: 'partners', name: 'x.name', keys: ['invoiced', 'orderValue', 'orders', 'profit', 'paid', 'delivered', 'late'] },
  branches: { column: 'branch_id', table: 'branches', name: 'x.name', keys: ['invoiced', 'orderValue', 'orders', 'profit', 'delivered', 'late', 'failed', 'deliveryCosts', 'missingValue', 'damagedValue'] },
  warehouses: { column: 'location_id', table: 'locations', name: 'x.name', keys: ['missingValue', 'missing', 'damagedValue', 'damaged', 'foundValue', 'found', 'made', 'bought', 'counts', 'countsDiffered'] },
  reasons: { column: 'reason', table: null, name: null, keys: ['missingValue', 'missing', 'damagedValue', 'damaged'] },
} as const satisfies Record<string, { column: string; table: string | null; name: string | null; keys: readonly MeasureKey[] }>;
export type Dimension = keyof typeof DIMENSION;
export const DIMENSIONS = Object.keys(DIMENSION) as Dimension[];
/** Which permission shows the names. Without it, or its module, there is no such list. */
const NAMES: Record<Dimension, string | null> = { products: 'products.view', customers: 'partners.view', branches: null, warehouses: 'locations.view', reasons: null };
/** Reasons only exist where goods were lost; costs and payments use the same column for something else. */
const REASON_KINDS = `t.kind IN ('flow.missing', 'flow.damaged', 'goods.short', 'goods.written_off')`;
const REASON = `coalesce(t.reason, CASE t.kind WHEN 'goods.short' THEN 'Short at the customer' WHEN 'goods.written_off' THEN 'Written off after a failed delivery' ELSE 'No reason written' END)`;

export interface RankRow { id: string; name: string; before: number | null; [figure: string]: string | number | null }

@Injectable()
export class AnalyticsService {
  constructor(private readonly db: DataSource) {}

  // ================================================================ what is asked

  async context(tenantId: string, scope: BranchScope, q: AnalyticsQuery) {
    const [s] = await this.db.query(`SELECT currency, timezone, (now() AT TIME ZONE timezone)::date::text AS today FROM organisation_settings WHERE tenant_id = $1`, [tenantId]);
    const to = q.to ?? s.today;
    const from = q.from ?? addDays(to, -29);
    const length = daysBetween(from, to) + 1;
    if (length < 1 || length > LONGEST) throw new BadRequestException({ code: 'BAD_PERIOD', message: length < 1 ? 'The last day is before the first.' : 'Choose at most five years.' });
    const before: Range = q.against === 'year' ? { from: addMonths(from, -12), to: addMonths(to, -12) } : { from: addDays(from, -length), to: addDays(from, -1) };
    const by: Unit = q.by && !(q.by === 'day' && length > 400) ? q.by : (length <= 45 ? 'day' : length <= 200 ? 'week' : 'month');
    const branches = q.branchId ? (scope === 'all' || scope.includes(q.branchId) ? [q.branchId] : []) : scope === 'all' ? null : scope;
    // A business that wasn't on Atlas yet didn't sell nothing: with such a past, nothing is called up or down.
    const [{ since }] = await this.db.query(`SELECT min(day)::text AS since FROM day_totals WHERE tenant_id = $1`, [tenantId]);
    return { since: since as string | null, comparable: !!since && since <= before.from, tenantId, currency: s.currency as string, timezone: s.timezone as string, today: s.today as string, period: { from, to }, before, by, branches };
  }

  /** Everything recorded before this moment is in the figures; the store takes in what is new every ten minutes. */
  async upTo(): Promise<Date | null> {
    return (await this.db.query(`SELECT min(until) AS until FROM fact_progress WHERE source <> 'roads'`))[0].until;
  }

  // ================================================================ figures

  /** Totals now and before, and a row per day, week, month or quarter. */
  async figures(access: AccessMap, c: Context, only?: readonly MeasureKey[]) {
    const keys = (only ?? MEASURE_KEYS).filter((k) => maySee(access, k));
    const [now, before, rows, was] = await Promise.all([
      this.sum(c.tenantId, keys, { ...c.period, branches: c.branches }), this.sum(c.tenantId, keys, { ...c.before, branches: c.branches }),
      this.series(c.tenantId, keys, { ...c.period, branches: c.branches }, c.by), this.series(c.tenantId, keys, { ...c.before, branches: c.branches }, c.by),
    ]);
    return { period: c.period, against: c.before, since: c.since, comparable: c.comparable, by: c.by, parts: partsOf(access), now, before, rows, was };
  }

  async sum(tenantId: string, keys: readonly MeasureKey[], w: Where): Promise<Figures> {
    if (!keys.length) return {};
    return (await this.db.query(`SELECT ${this.columns(keys)} FROM ${this.from(w)}`, this.args(tenantId, w)))[0];
  }

  /** Nothing left out: a week without anything is a row of zeros. */
  async series(tenantId: string, keys: readonly MeasureKey[], w: Where, by: Unit): Promise<({ date: string } & Figures)[]> {
    if (!keys.length) return [];
    return this.db.query(
      `SELECT to_char(b.at, 'YYYY-MM-DD') AS date, ${keys.map((k) => `coalesce(f."${k}", 0) AS "${k}"`).join(', ')}
         FROM (SELECT generate_series(date_trunc('${by}', $2::date::timestamp), $3::date::timestamp, interval '${by === 'quarter' ? '3 months' : `1 ${by}`}') AS at) b
         LEFT JOIN (SELECT date_trunc('${by}', t.day::timestamp) AS at, ${this.columns(keys)} FROM ${this.from(w)} GROUP BY 1) f ON f.at = b.at
        ORDER BY b.at`,
      this.args(tenantId, w),
    );
  }

  private columns = (keys: readonly MeasureKey[]) => keys.map((k) => `${MEASURES[k].sum} AS "${k}"`).join(', ');
  private from = (w: Where) => `day_totals t LEFT JOIN products p ON p.id = t.product_id
      WHERE t.tenant_id = $1 AND t.day BETWEEN $2::date AND $3::date AND ($4::uuid[] IS NULL OR t.branch_id = ANY($4))${w.product ? ' AND t.product_id = $5::uuid' : ''}${w.partner ? ` AND t.partner_id = $${w.product ? 6 : 5}::uuid` : ''}`;
  private args = (tenantId: string, w: Where) => [tenantId, w.from, w.to, w.branches, ...(w.product ? [w.product] : []), ...(w.partner ? [w.partner] : [])];

  // ================================================================ side by side

  dimensions(access: AccessMap): Dimension[] {
    return DIMENSIONS.filter((d) => (!NAMES[d] || access.has(NAMES[d])) && DIMENSION[d].keys.some((k) => maySee(access, k)));
  }

  /** The biggest first, by `sort` or the first figure this person may see. `before` is that figure in the period before. */
  async rank(access: AccessMap, c: Context, q: Pick<RankQuery, 'of' | 'sort' | 'limit'>): Promise<{ of: Dimension; by: MeasureKey | null; columns: MeasureKey[]; total: number; data: RankRow[] }> {
    const d = DIMENSION[q.of];
    const columns = this.dimensions(access).includes(q.of) ? ([...d.keys] as MeasureKey[]).filter((k) => maySee(access, k)) : [];
    if (!columns.length) return { of: q.of, by: null, columns: [], total: 0, data: [] };
    const column = q.of === 'reasons' ? REASON : `t.${d.column}`;
    const w: Where = { ...c.period, branches: c.branches };
    const args = this.args(c.tenantId, w);
    const also = q.of === 'reasons' ? `AND ${REASON_KINDS}` : `AND ${column} IS NOT NULL`;
    const wanted = q.sort && columns.includes(q.sort) ? q.sort : null;
    let rows: any[] = [], by: MeasureKey = wanted ?? columns[0];
    // Not asked for one: the first with anything in it (a business that doesn't invoice is ranked by its orders).
    const grouped = `SELECT ${column} AS id, ${this.columns(columns)} FROM ${this.from(w)} ${also} GROUP BY 1`;
    if (!wanted) {
      const [any] = await this.db.query(`SELECT ${columns.map((k) => `bool_or(abs(g."${k}") > 0) AS "${k}"`).join(', ')} FROM (${grouped}) g`, args);
      by = columns.find((k) => any[k]) ?? columns[0];
    }
    rows = await this.db.query(
      `SELECT g.*, ${d.table ? `coalesce(${d.name}, 'Removed')` : 'g.id'} AS name, count(*) OVER ()::int AS total FROM (${grouped}) g ${d.table ? `LEFT JOIN ${d.table} x ON x.id = g.id AND x.tenant_id = $1` : ''}
        WHERE ${columns.map((k) => `g."${k}" <> 0`).join(' OR ')} ORDER BY g."${by}" DESC, name, g.id LIMIT $${args.length + 1}`,
      [...args, q.limit ?? 50],
    );
    const was = rows.length ? await this.grouped(c.tenantId, column, by, { ...c.before, branches: c.branches }, also) : new Map<string, number>();
    return { of: q.of, by, columns, total: rows[0]?.total ?? 0, data: rows.map(({ total: _, ...r }) => ({ ...r, before: was.get(r.id) ?? 0 })) };
  }

  private async grouped(tenantId: string, column: string, key: MeasureKey, w: Where, also: string): Promise<Map<string, number>> {
    const rows: { id: string; v: number }[] = await this.db.query(`SELECT ${column} AS id, ${MEASURES[key].sum} AS v FROM ${this.from(w)} ${also} GROUP BY 1`, this.args(tenantId, w));
    return new Map(rows.map((r) => [r.id, r.v]));
  }

  /** What changed most between the two periods, up and down, by product or customer: these explain a change in the total. */
  async movers(access: AccessMap, c: Context, of: 'products' | 'customers' | 'branches', key: MeasureKey): Promise<{ id: string; name: string; now: number; before: number }[]> {
    if (!maySee(access, key) || !this.dimensions(access).includes(of)) return [];
    const d = DIMENSION[of], column = `t.${d.column}`, also = `AND ${column} IS NOT NULL`;
    const [now, before] = await Promise.all([this.grouped(c.tenantId, column, key, { ...c.period, branches: c.branches }, also), this.grouped(c.tenantId, column, key, { ...c.before, branches: c.branches }, also)]);
    const all = [...new Set([...now.keys(), ...before.keys()])].map((id) => ({ id, now: now.get(id) ?? 0, before: before.get(id) ?? 0 })).filter((x) => x.now !== x.before)
      .sort((a, b) => Math.abs(b.now - b.before) - Math.abs(a.now - a.before)).slice(0, 10);
    const names: { id: string; name: string }[] = all.length ? await this.db.query(`SELECT x.id, ${d.name} AS name FROM ${d.table} x WHERE x.tenant_id = $1 AND x.id = ANY($2)`, [c.tenantId, all.map((x) => x.id)]) : [];
    return all.map((x) => ({ ...x, name: names.find((n) => n.id === x.id)?.name ?? 'Removed' }));
  }

  // ================================================================ trips and roads

  /** Drivers and vehicles with what their trips say on top: distance, speed, standing still. */
  async trips(access: AccessMap, c: Context, of: 'drivers' | 'vehicles' | 'areas') {
    if (!access.has('analytics.deliveries') || (of !== 'areas' && !access.has(`${of}.view`))) return [];
    const column = { drivers: 'driver_id', vehicles: 'vehicle_id', areas: 'area' }[of];
    const name = { drivers: 'd.full_name', vehicles: 'd.registration_number', areas: 'g.id' }[of];
    const rows = await this.db.query(
      `WITH trips AS (SELECT ${column} AS id, * FROM trip_facts WHERE tenant_id = $1 AND day BETWEEN $2 AND $3 AND ($4::uuid[] IS NULL OR branch_id = ANY($4)) AND ${column} IS NOT NULL),
       hours AS (SELECT id, hour, count(*) AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes) AS usual FROM trips WHERE outcome = 'delivered' GROUP BY 1, 2 HAVING count(*) >= ${PASSES}),
       g AS (SELECT id, count(*)::int AS trips, count(*) FILTER (WHERE outcome = 'delivered')::int AS delivered, count(*) FILTER (WHERE outcome = 'failed')::int AS failed,
                    count(*) FILTER (WHERE on_time)::int AS "onTime", count(*) FILTER (WHERE on_time = false)::int AS late,
                    round((percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes) FILTER (WHERE outcome = 'delivered'))::numeric)::int AS minutes,
                    round(sum(km)::numeric)::float8 AS km, (sum(km) / nullif(sum(greatest(minutes - coalesce(still_minutes, 0), 1)) FILTER (WHERE km IS NOT NULL), 0) * 60)::float8 AS kmh,
                    (sum(still_minutes)::float8 / nullif(sum(minutes) FILTER (WHERE km IS NOT NULL), 0)) AS still,
                    round(avg(traffic_minutes))::int AS "trafficMinutes"
               FROM trips GROUP BY 1)
       SELECT g.*, coalesce(${name}, 'Removed') AS name,
              (SELECT h.hour FROM hours h WHERE h.id = g.id ORDER BY h.usual, h.hour LIMIT 1) AS "bestHour", (SELECT round(min(h.usual)) FROM hours h WHERE h.id = g.id)::int AS "bestMinutes",
              (SELECT h.hour FROM hours h WHERE h.id = g.id ORDER BY h.usual DESC, h.hour LIMIT 1) AS "worstHour", (SELECT round(max(h.usual)) FROM hours h WHERE h.id = g.id)::int AS "worstMinutes"
         FROM g ${of === 'areas' ? '' : `LEFT JOIN ${of} d ON d.id = g.id AND d.tenant_id = $1`} ORDER BY g.trips DESC, name LIMIT 200`,
      [c.tenantId, c.period.from, c.period.to, c.branches],
    );
    if (of === 'areas') return rows as TripRow[];
    // What each cost and what was short on arrival, next to its trips.
    const keys = (['deliveryCosts', 'service', 'missing', 'missingValue'] as const).filter((k) => maySee(access, k) && (k !== 'service' || of === 'vehicles') && (!k.startsWith('missing') || of === 'drivers'));
    const extra: any[] = keys.length ? await this.db.query(`SELECT t.${column} AS id, ${this.columns(keys)} FROM ${this.from({ ...c.period, branches: c.branches })} AND t.${column} IS NOT NULL GROUP BY 1`, this.args(c.tenantId, { ...c.period, branches: c.branches })) : [];
    return (rows as TripRow[]).map((r) => ({ ...r, ...Object.fromEntries(keys.map((k) => [k, extra.find((x) => x.id === r.id)?.[k] ?? 0])) }));
  }

  /**
   * How fast the business's own vehicles moved. A road is slow at an hour compared with how fast the same square of road is at its best, so a
   * village street isn't called congested for being a village street. All branches: a road has no branch.
   */
  async roads(access: AccessMap, c: Context) {
    if (!access.has('analytics.deliveries')) return { hours: [], places: [], passes: 0 };
    const args = [c.tenantId, `${c.period.from.slice(0, 7)}-01`, c.period.to];
    const mine = `road_speeds WHERE tenant_id = $1 AND month BETWEEN $2::date AND $3::date`;
    const [hours, places] = await Promise.all([
      this.db.query(`SELECT weekday AS day, hour, (sum(km) / sum(minutes) * 60)::float8 AS kmh, sum(passes)::int AS passes FROM ${mine} GROUP BY 1, 2 HAVING sum(passes) >= ${PASSES} AND sum(minutes) > 0 ORDER BY 1, 2`, args),
      this.db.query(
        `WITH at_hour AS (SELECT lat, lng, hour, sum(passes) AS passes, sum(km) AS km, sum(minutes) AS minutes, sum(km) / sum(minutes) * 60 AS kmh FROM ${mine} GROUP BY 1, 2, 3 HAVING sum(passes) >= ${PASSES} AND sum(minutes) > 0),
         square AS (SELECT lat, lng, sum(passes)::int AS passes, (sum(km) / sum(minutes) * 60)::float8 AS kmh, max(kmh)::float8 AS best, count(*)::int AS hours,
                           (array_agg(hour ORDER BY kmh))[1] AS "slowHour", min(kmh)::float8 AS "slowKmh", (sum(minutes) - sum(km / best_kmh * 60))::float8 AS lost
                      FROM (SELECT *, max(kmh) OVER (PARTITION BY lat, lng) AS best_kmh FROM at_hour) a GROUP BY 1, 2)
         SELECT s.*, (s.lat + 0.5) / 100.0 AS latitude, (s.lng + 0.5) / 100.0 AS longitude, near.area
           FROM square s LEFT JOIN LATERAL (
             SELECT f.area FROM trip_facts f WHERE f.tenant_id = $1 AND f.area IS NOT NULL AND abs(f.to_lat - (s.lat + 0.5) / 100.0) < 0.04 AND abs(f.to_lng - (s.lng + 0.5) / 100.0) < 0.04
              ORDER BY (f.to_lat - (s.lat + 0.5) / 100.0) ^ 2 + (f.to_lng - (s.lng + 0.5) / 100.0) ^ 2 LIMIT 1) near ON true
          ORDER BY s.lost DESC, s.passes DESC LIMIT 150`,
        args,
      ),
    ]);
    return {
      hours: hours as { day: number; hour: number; kmh: number; passes: number }[],
      // One hour alone can't be compared with a better one.
      places: (places as any[]).map((p) => ({ ...p, latitude: Number(p.latitude), longitude: Number(p.longitude), slow: p.hours > 1 && p.best > 0 ? 1 - p.kmh / p.best : null })) as RoadPlace[],
      passes: (hours as { passes: number }[]).reduce((t, h) => t + h.passes, 0),
    };
  }

  // ================================================================ seasons and what is ahead

  /** The last 24 whole months, and what a usual Monday, Tuesday… is like. A season shows once the same month has come round twice. */
  async seasons(access: AccessMap, c: Context, of: MeasureKey, productId?: string) {
    if (!maySee(access, of)) return null;
    const first = await this.first(c, of, productId);
    if (!first) return { of, months: [], weekdays: [], wholeYear: false };
    const thisMonth = `${c.today.slice(0, 7)}-01`;
    const start = [addMonths(thisMonth, -24), `${first.slice(0, 7)}-01`].sort()[1];
    const w: Where = { from: start, to: addDays(thisMonth, -1), branches: c.branches, product: productId };
    const recent: Where = { ...w, from: [addDays(c.today, -84), first].sort()[1], to: addDays(c.today, -1) };
    const [months, days] = await Promise.all([start < thisMonth ? this.series(c.tenantId, [of], w, 'month') : [], recent.from <= recent.to ? this.series(c.tenantId, [of], recent, 'day') : []]);
    const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() || 7;
    return {
      of, wholeYear: months.length > 12, months: months.map((m) => ({ date: m.date, value: m[of]! })),
      weekdays: days.length < 28 ? [] : [1, 2, 3, 4, 5, 6, 7].map((n) => { const v = days.filter((d) => weekday(d.date) === n).map((d) => d[of]!); return { day: n, value: v.reduce((a, b) => a + b, 0) / v.length }; }),
    };
  }

  /** The weeks to come, for one figure, or for one product of it. */
  async ahead(access: AccessMap, c: Context, q: Pick<AheadQuery, 'of' | 'productId' | 'weeks'>) {
    const of = q.of ?? 'orders';
    if (!maySee(access, of)) return null;
    const weeks = await this.weeks(c, of, q.productId);
    return { of, history: weeks.slice(-26), forecast: forecast(weeks, Math.min(q.weeks ?? AHEAD.week, AHEAD.max)) };
  }

  /** Whole weeks (Monday to Sunday) from the first one with anything in it. */
  private async weeks(c: Context, of: MeasureKey, product?: string): Promise<Week[]> {
    const first = await this.first(c, of, product);
    if (!first) return [];
    const monday = (d: string) => addDays(d, 1 - (new Date(`${d}T00:00:00Z`).getUTCDay() || 7));
    // It may have begun in the middle of a week.
    const from = monday(first) === first ? first : addDays(monday(first), 7), to = addDays(monday(c.today), -1);
    if (from > to) return [];
    return (await this.series(c.tenantId, [of], { from: [from, addDays(monday(c.today), -7 * 156)].sort()[1], to, branches: c.branches, product }, 'week')).map((r) => ({ date: r.date, value: r[of]! }));
  }

  private async first(c: Context, of: MeasureKey, product?: string): Promise<string | null> {
    const kinds = [...MEASURES[of].sum.matchAll(/'([a-z_.]+)'/g)].map((m) => m[1]);
    return (await this.db.query(`SELECT min(day)::text AS day FROM day_totals WHERE tenant_id = $1 AND kind = ANY($2) AND ($3::uuid[] IS NULL OR branch_id = ANY($3)) AND ($4::uuid IS NULL OR product_id = $4)`, [c.tenantId, kinds, c.branches, product ?? null]))[0].day;
  }

  /** How long the free stock lasts at the speed it left in the last four weeks. The one that runs out first comes first. */
  async runsOut(access: AccessMap, c: Context) {
    if (!access.has('analytics.stock') || !access.has('inventory.view') || !access.has('products.view')) return null;
    const rows: { id: string; name: string; unit: string; free: number; perWeek: number; days: number }[] = await this.db.query(
      `WITH went AS (SELECT product_id, sum(-quantity) / 4.0 AS week, count(DISTINCT day) AS days FROM day_totals
                      WHERE tenant_id = $1 AND kind IN ('stock.issue', 'stock.consumption') AND day >= $2::date - 28 AND day < $2::date AND ($3::uuid[] IS NULL OR branch_id = ANY($3)) GROUP BY 1 HAVING sum(-quantity) > 0),
       free AS (SELECT product_id, sum(on_hand - reserved) AS free FROM stock_balances WHERE tenant_id = $1 AND ($3::uuid[] IS NULL OR branch_id = ANY($3)) GROUP BY 1)
       SELECT p.id, p.name, p.unit_code AS unit, greatest(0, coalesce(f.free, 0))::float8 AS free, w.week::float8 AS "perWeek", floor(greatest(0, coalesce(f.free, 0)) / w.week * 7)::int AS days
         FROM went w JOIN products p ON p.id = w.product_id AND p.tenant_id = $1 AND p.status = 'active' LEFT JOIN free f ON f.product_id = w.product_id
        WHERE w.days >= ${PASSES} ORDER BY days, w.week DESC LIMIT 100`,
      [c.tenantId, c.today, c.branches],
    );
    return rows.map((r) => ({ ...r, runsOutOn: r.days <= 365 ? addDays(c.today, r.days) : null }));
  }
}

export type Context = Awaited<ReturnType<AnalyticsService['context']>>;
export interface TripRow { id: string; name: string; trips: number; delivered: number; failed: number; onTime: number; late: number; minutes: number | null; km: number | null; kmh: number | null; still: number | null; trafficMinutes: number | null; bestHour: number | null; bestMinutes: number | null; worstHour: number | null; worstMinutes: number | null; deliveryCosts?: number; service?: number; missing?: number; missingValue?: number }
export interface RoadPlace { lat: number; lng: number; latitude: number; longitude: number; passes: number; kmh: number; best: number; slow: number | null; slowHour: number; slowKmh: number; lost: number; area: string | null }
