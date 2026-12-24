/**
 * How one business is doing, for the people who run Atlas: figures only, no customers' names or order details
 * (reading those takes "Go into a business", which is recorded).
 *
 * The figures over time are the ones on the business's own dashboard, so both sides see the same numbers.
 */
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DashboardService } from '../dashboard/dashboard.service';
import { findModule } from '../settings/catalog';
import { InsightsQuery } from './dto/platform.dto';
import { PlatformErrors } from './platform.errors';

const DAY = 86_400_000;
/** Longer periods are drawn by week. */
const WEEKLY_FROM = 45;
const MAX_DAYS = 731;

/** Where each feature leaves its records. Features that only show things (reports, notifications) can't be measured this way. */
const RECORDS: Record<string, string> = {
  products: `SELECT created_at AS at FROM products WHERE tenant_id = $1`,
  locations: `SELECT created_at AS at FROM locations WHERE tenant_id = $1`,
  inventory: `SELECT created_at AS at FROM stock_movements WHERE tenant_id = $1`,
  transfers: `SELECT created_at AS at FROM transfers WHERE tenant_id = $1`,
  customers: `SELECT created_at AS at FROM partners WHERE tenant_id = $1 AND is_customer`,
  suppliers: `SELECT created_at AS at FROM partners WHERE tenant_id = $1 AND is_supplier`,
  orders: `SELECT created_at AS at FROM orders WHERE tenant_id = $1`,
  production: `SELECT created_at AS at FROM production_receipts WHERE tenant_id = $1`,
  fleet: `SELECT created_at AS at FROM vehicles WHERE tenant_id = $1 UNION ALL SELECT created_at FROM drivers WHERE tenant_id = $1`,
  shipments: `SELECT created_at AS at FROM shipments WHERE tenant_id = $1`,
  costs: `SELECT recorded_at AS at FROM delivery_costs WHERE tenant_id = $1`,
  ai_orders: `SELECT created_at AS at FROM order_captures WHERE tenant_id = $1`,
  assistant: `SELECT created_at AS at FROM assistant_questions WHERE tenant_id = $1`,
  ai_paperwork: `SELECT created_at AS at FROM document_captures WHERE tenant_id = $1`,
};

export type Mark = 'good' | 'watch' | 'bad';
export interface Check { key: string; name: string; mark: Mark; text: string }

export interface HealthInput {
  joined: number;
  activeWeek: number;
  /** Days since the last order or shipment; null = there has never been one. */
  quietDays: number | null;
  orders: number;
  /** 0 = nothing to compare with. */
  ordersBefore: number;
  onTime: number;
  late: number;
  featuresOn: number;
  featuresUsed: number;
}

const grade = (value: number, good: number, watch: number): Mark => (value >= good ? 'good' : value >= watch ? 'watch' : 'bad');
const pct = (part: number, whole: number) => Math.round((part / whole) * 100);

/** Plain checks, each saying why. One with nothing to judge by is left out. The score is their average (good 100, watch 50, bad 0). */
export function health(h: HealthInput): { score: number | null; checks: Check[] } {
  const checks: Check[] = [];
  const add = (key: string, name: string, mark: Mark, text: string) => checks.push({ key, name, mark, text });
  if (h.joined) add('people', 'People using it', grade(pct(h.activeWeek, h.joined), 60, 30), `${h.activeWeek} of ${h.joined} used Atlas in the last 7 days`);
  if (h.joined) {
    const text = h.quietDays === null ? 'No order or shipment yet' : h.quietDays === 0 ? 'Orders or shipments made today' : `Last order or shipment ${h.quietDays} ${h.quietDays === 1 ? 'day' : 'days'} ago`;
    add('work', 'Daily work', h.quietDays === null ? 'bad' : grade(-h.quietDays, -7, -30), text);
  }
  if (h.ordersBefore) {
    const change = pct(h.orders - h.ordersBefore, h.ordersBefore);
    add('growth', 'Orders', grade(change, -10, -40), change === 0 ? 'Same as the period before' : `${Math.abs(change)}% ${change > 0 ? 'more' : 'fewer'} than the period before`);
  }
  if (h.onTime + h.late) add('onTime', 'On-time delivery', grade(pct(h.onTime, h.onTime + h.late), 85, 70), `${pct(h.onTime, h.onTime + h.late)}% arrived on time`);
  if (h.featuresOn) add('features', 'Features in use', grade(pct(h.featuresUsed, h.featuresOn), 60, 30), `${h.featuresUsed} of ${h.featuresOn} have been used`);
  const points = { good: 100, watch: 50, bad: 0 };
  return { score: checks.length ? Math.round(checks.reduce((n, c) => n + points[c.mark], 0) / checks.length) : null, checks };
}

@Injectable()
export class TenantInsightsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly dashboard: DashboardService,
  ) {}

  async get(id: string, q: InsightsQuery) {
    const [business] = await this.db.query(`SELECT o.currency FROM tenants t LEFT JOIN organisation_settings o ON o.tenant_id = t.id WHERE t.id = $1`, [id]);
    if (!business) throw PlatformErrors.tenantNotFound();
    const { from, to } = this.dashboard.period(q);
    if (from > to) throw PlatformErrors.periodBackwards();
    const days = (Date.parse(to) - Date.parse(from)) / DAY + 1;
    if (days > MAX_DAYS) throw PlatformErrors.periodTooLong();
    const back = (n: number) => new Date(Date.parse(from) - n * DAY).toISOString().slice(0, 10);
    const earlier = { from: back(days), to: back(1) };

    const [trend, past, people, busiest, branches, orderStatus, shipmentStatus, fleet, features, last] = await Promise.all([
      this.dashboard.trends(id, 'all', { from, to, interval: days > WEEKLY_FROM ? 'week' : 'day' }),
      this.dashboard.trends(id, 'all', { ...earlier, interval: 'day' }),
      this.people(id, from, to, earlier),
      this.busiest(id, from, to),
      this.branches(id, from, to),
      this.db.query(`SELECT status, count(*)::int AS count FROM orders WHERE tenant_id = $1 AND order_date BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC, 1`, [id, from, to]),
      this.db.query(`SELECT status, count(*)::int AS count FROM shipments WHERE tenant_id = $1 AND created_at::date BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC, 1`, [id, from, to]),
      this.fleet(id),
      this.features(id, from, to),
      this.db.query(`SELECT (current_date - max(at)::date)::int AS days FROM (SELECT created_at AS at FROM orders WHERE tenant_id = $1 UNION ALL SELECT created_at FROM shipments WHERE tenant_id = $1) x`, [id]),
    ]);
    const now = sum(trend.rows);
    const before = sum(past.rows);
    const measured = features.filter((f) => f.total !== null);
    return {
      period: { from, to },
      interval: trend.interval,
      currency: business.currency ?? 'NGN',
      now,
      before,
      trend: trend.rows,
      people,
      busiest,
      branches,
      orderStatus,
      shipmentStatus,
      fleet,
      features,
      health: health({
        joined: people.joined, activeWeek: people.activeWeek, quietDays: last[0].days, orders: now.orders, ordersBefore: features.some((f) => f.key === 'orders') ? before.orders : 0, onTime: now.onTime, late: now.late,
        featuresOn: measured.length, featuresUsed: measured.filter((f) => f.total).length,
      }),
    };
  }

  /** Someone's sign-in is renewed as they work, so those tokens say who was here and when. */
  private async people(id: string, from: string, to: string, earlier: { from: string; to: string }) {
    const [row] = await this.db.query(
      `WITH seen AS (SELECT r.user_id, r.created_at FROM refresh_tokens r JOIN users u ON u.id = r.user_id AND u.status <> 'deactivated' WHERE r.tenant_id = $1)
       SELECT (SELECT count(*) FROM users WHERE tenant_id = $1 AND status <> 'deactivated')::int AS joined,
              (SELECT count(*) FROM invitations WHERE tenant_id = $1 AND status = 'pending' AND expires_at > now())::int AS invited,
              count(DISTINCT user_id) FILTER (WHERE created_at > now() - interval '7 days')::int AS "activeWeek",
              count(DISTINCT user_id) FILTER (WHERE created_at::date BETWEEN $2 AND $3)::int AS active,
              count(DISTINCT user_id) FILTER (WHERE created_at::date BETWEEN $4 AND $5)::int AS "activeBefore"
         FROM seen`,
      [id, from, to, earlier.from, earlier.to],
    );
    return row as { joined: number; invited: number; activeWeek: number; active: number; activeBefore: number };
  }

  private busiest(id: string, from: string, to: string) {
    return this.db.query(
      `SELECT u.id, u.full_name AS "fullName", count(*)::int AS actions, max(a.created_at) AS last
         FROM audit_logs a JOIN users u ON u.id = a.actor_user_id AND u.tenant_id = a.tenant_id
        WHERE a.tenant_id = $1 AND a.created_at::date BETWEEN $2 AND $3 GROUP BY u.id, u.full_name ORDER BY 3 DESC, 2 LIMIT 5`,
      [id, from, to],
    );
  }

  private branches(id: string, from: string, to: string) {
    return this.db.query(
      `SELECT b.id, b.name, coalesce(o.orders, 0)::int AS orders, coalesce(o.value, 0)::float AS value, coalesce(s.delivered, 0)::int AS delivered, coalesce(s.on_time, 0)::int AS "onTime", coalesce(s.late, 0)::int AS late
         FROM branches b
         LEFT JOIN (SELECT branch_id, count(*) AS orders, sum(total) AS value FROM orders WHERE tenant_id = $1 AND status <> 'cancelled' AND order_date BETWEEN $2 AND $3 GROUP BY 1) o ON o.branch_id = b.id
         LEFT JOIN (SELECT branch_id, count(*) AS delivered, count(*) FILTER (WHERE on_time) AS on_time, count(*) FILTER (WHERE on_time = false) AS late
                      FROM shipments WHERE tenant_id = $1 AND status = 'delivered' AND delivered_at::date BETWEEN $2 AND $3 GROUP BY 1) s ON s.branch_id = b.id
        WHERE b.tenant_id = $1 AND b.status = 'active' ORDER BY value DESC, orders DESC, b.name LIMIT 10`,
      [id, from, to],
    );
  }

  private async fleet(id: string) {
    const [row] = await this.db.query(
      `SELECT (SELECT count(*) FROM vehicles WHERE tenant_id = $1 AND status = 'active')::int AS vehicles,
              (SELECT count(*) FROM drivers WHERE tenant_id = $1 AND status = 'active')::int AS drivers,
              (SELECT count(*) FROM shipments WHERE tenant_id = $1 AND status IN ('dispatched', 'in_transit'))::int AS "onTheRoad"`,
      [id],
    );
    return row as { vehicles: number; drivers: number; onTheRoad: number };
  }

  /** Every feature it has: how many records, how many of them new in the period, and when it was last used. */
  private async features(id: string, from: string, to: string) {
    const on: { key: string }[] = await this.db.query(`SELECT module_key AS key FROM tenant_modules WHERE tenant_id = $1 AND enabled`, [id]);
    const rows = await Promise.all(
      on.filter(({ key }) => findModule(key)).map(async ({ key }) => {
        const name = findModule(key)!.name;
        if (!RECORDS[key]) return { key, name, total: null, added: null, last: null };
        const [r] = await this.db.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE at::date BETWEEN $2 AND $3)::int AS added, max(at) AS last FROM (${RECORDS[key]}) x`, [id, from, to]);
        return { key, name, ...r } as { key: string; name: string; total: number; added: number; last: Date | null };
      }),
    );
    return rows.sort((a, b) => (b.added ?? -1) - (a.added ?? -1) || (b.total ?? -1) - (a.total ?? -1) || a.name.localeCompare(b.name));
  }
}

const KEYS = ['orders', 'orderValue', 'delivered', 'onTime', 'late', 'costs'] as const;
const sum = (rows: Record<string, number>[]) => Object.fromEntries(KEYS.map((k) => [k, rows.reduce((n, r) => n + Number(r[k]), 0)])) as Record<(typeof KEYS)[number], number>;
