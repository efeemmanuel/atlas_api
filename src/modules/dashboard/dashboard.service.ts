/**
 * DashboardService (F30): one call, every card, straight from stored data.
 *
 *   - Only the branches in the user's reports.view scope (or the one branch asked for).
 *   - A card for a module that is off is left out (null), so the screen hides it.
 *   - "Period" figures (orders, deliveries, costs, on-time) use from–to; "now" figures (active
 *     shipments, stock, fleet, alerts, waiting handovers) are the current state.
 *   - Each card carries `link`: the existing list route with filters, for click-through.
 *
 * Plain SQL counts; no caching yet.
 */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { BranchScope } from '../access/access.service';
import { didWhat } from '../platform/activity-words';

export interface DashboardQuery {
  branchId?: string;
  from?: string;
  to?: string;
}

const ACTIVE = `('assigned','ready','dispatched','in_transit')`;
const num = (v: unknown) => (v == null ? 0 : Number(v));
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

/** The parts of analytics, each with its own permission. */
export const ANALYTICS_PARTS = ['sales', 'deliveries', 'costs'] as const;
export type AnalyticsPart = (typeof ANALYTICS_PARTS)[number];
export const analyticsParts = (access: { has: (key: string) => boolean }): AnalyticsPart[] => ANALYTICS_PARTS.filter((p) => access.has(`analytics.${p}`));

/** What a business does once it is set up. */
const FIRST = ['process', 'order', 'delivery'];

@Injectable()
export class DashboardService {
  constructor(private readonly dataSource: DataSource) {}

  /** The branches to count: null = all. An out-of-scope branchId gives an empty list (zeros). */
  branchesFor(scope: BranchScope, branchId?: string): string[] | null {
    if (branchId) return scope === 'all' || scope.includes(branchId) ? [branchId] : [];
    return scope === 'all' ? null : scope;
  }

  /** Default period: the last 30 days, today included. */
  period(q: DashboardQuery) {
    const to = q.to ?? new Date().toISOString().slice(0, 10);
    const from = q.from ?? new Date(new Date(to).getTime() - 29 * 86_400_000).toISOString().slice(0, 10);
    return { from, to };
  }

  /**
   * Figures over time for charts: one row per day or week in the period (empty buckets are zeros).
   * Orders by order date; deliveries and on-time by delivered date; costs by cost date.
   */
  async trends(tenantId: string, scope: BranchScope, q: DashboardQuery & { interval?: 'day' | 'week' }, parts: readonly AnalyticsPart[] = ANALYTICS_PARTS) {
    const branches = this.branchesFor(scope, q.branchId);
    const { from, to } = this.period(q);
    const unit = q.interval === 'week' ? 'week' : 'day';
    const rows = await this.q(
      `WITH buckets AS (
         SELECT generate_series(date_trunc('${unit}', $3::date), $4::date, interval '1 ${unit}')::date AS bucket
       ),
       o AS (SELECT date_trunc('${unit}', order_date)::date AS bucket, count(*)::int AS orders, coalesce(sum(total), 0)::float AS value
               FROM orders WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2)) AND order_date BETWEEN $3 AND $4 AND status <> 'cancelled'
              GROUP BY 1),
       s AS (SELECT date_trunc('${unit}', delivered_at)::date AS bucket, count(*)::int AS delivered,
                    count(*) FILTER (WHERE on_time)::int AS on_time, count(*) FILTER (WHERE on_time = false)::int AS late
               FROM shipments WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2)) AND status = 'delivered' AND delivered_at::date BETWEEN $3 AND $4
              GROUP BY 1),
       c AS (SELECT date_trunc('${unit}', c.cost_date)::date AS bucket, coalesce(sum(c.amount), 0)::float AS costs
               FROM delivery_costs c JOIN shipments sh ON sh.id = c.shipment_id
              WHERE c.tenant_id = $1 AND ($2::uuid[] IS NULL OR sh.branch_id = ANY($2)) AND c.cost_date BETWEEN $3 AND $4
              GROUP BY 1)
       SELECT to_char(b.bucket, 'YYYY-MM-DD') AS date, coalesce(o.orders, 0) AS orders, coalesce(o.value, 0) AS "orderValue",
              coalesce(s.delivered, 0) AS delivered, coalesce(s.on_time, 0) AS "onTime", coalesce(s.late, 0) AS late, coalesce(c.costs, 0) AS costs
         FROM buckets b LEFT JOIN o USING (bucket) LEFT JOIN s USING (bucket) LEFT JOIN c USING (bucket)
        ORDER BY b.bucket`,
      [tenantId, branches, from, to],
    );
    // A part they may not see is null, not zero.
    const blank = { ...(!parts.includes('sales') && { orders: null, orderValue: null }), ...(!parts.includes('deliveries') && { delivered: null, onTime: null, late: null }), ...(!parts.includes('costs') && { costs: null }) };
    return { period: { from, to }, interval: unit, parts, rows: (rows as any[]).map((r) => ({ ...r, ...blank })) as any[] };
  }

  async get(tenantId: string, userId: string, scope: BranchScope, q: DashboardQuery, cards: { [card: string]: boolean } = {}, can: (key: string) => boolean = () => false) {
    const branches = this.branchesFor(scope, q.branchId);
    const { from, to } = this.period(q);
    const on = new Set<string>((await this.dataSource.query(`SELECT module_key FROM tenant_modules WHERE tenant_id = $1 AND enabled`, [tenantId])).map((r: any) => r.module_key));
    const args = { tenantId, branches, from, to };
    const filter = q.branchId ? `&branchId=${q.branchId}` : '';

    const [orders, shipments, fleet, stock, transfers, costs, onTime, alerts, handovers, activity, start] = await Promise.all([
      on.has('orders') && cards.orders !== false ? this.orders(args) : null,
      on.has('shipments') ? this.shipments(args) : null,
      on.has('fleet') ? this.fleet(args) : null,
      on.has('inventory') ? this.stock(args) : null,
      on.has('transfers') ? this.transfers(args) : null,
      on.has('costs') && cards.costs !== false ? this.costs(args) : null,
      on.has('shipments') && cards.onTime !== false ? this.onTime(args) : null,
      on.has('alerts') ? this.alerts(args) : null,
      on.has('stock_records') ? this.handovers(args) : null,
      this.activity(tenantId, userId, scope),
      this.start(tenantId, on, can),
    ]);
    const link = (path: string, card: object | null) => (card ? { ...card, link: `${path}${path.includes('?') ? '' : '?'}${filter}`.replace('?&', '?') } : null);
    return {
      period: { from, to },
      branchId: q.branchId ?? null,
      orders: link('/orders?', orders),
      shipments: link('/shipments?', shipments),
      fleet: link('/vehicles?', fleet),
      stock: link('/stock?', stock),
      transfers: link('/transfers?status=dispatched', transfers),
      costs: link('/delivery-costs/report?', costs),
      onTime: link('/reports/on-time?', onTime),
      alerts: link('/notifications?', alerts),
      handovers: link('/handovers?mine=true', handovers),
      activity,
      start,
    };
  }

  /**
   * What a new business still has to do, in order: only what this person may do. Null once its first process, order and delivery exist
   * (whichever of them it has), so nobody who is up and running sees it.
   */
  private async start(tenantId: string, on: Set<string>, can: (key: string) => boolean) {
    const goods = on.has('plans') || on.has('inventory');
    const steps: [key: string, wanted: boolean, permission: string, done: string][] = [
      ['warehouse', goods, 'locations.manage', 'SELECT 1 FROM locations WHERE tenant_id = $1'],
      ['product', goods || on.has('orders'), 'products.create', 'SELECT 1 FROM products WHERE tenant_id = $1'],
      ['stock', on.has('inventory'), 'inventory.opening', 'SELECT 1 FROM stock_movements WHERE tenant_id = $1'],
      ['vehicle', on.has('fleet'), 'vehicles.manage', 'SELECT 1 FROM vehicles WHERE tenant_id = $1'],
      ['driver', on.has('fleet'), 'drivers.manage', 'SELECT 1 FROM drivers WHERE tenant_id = $1'],
      ['client', on.has('customers') && (on.has('orders') ? !on.has('plans') : on.has('shipments') && !goods), 'partners.create', 'SELECT 1 FROM partners WHERE tenant_id = $1 AND is_customer'],
      ['people', true, 'employees.invite', `SELECT 1 FROM users WHERE tenant_id = $1 UNION ALL SELECT 1 FROM invitations WHERE tenant_id = $1 AND status = 'pending' OFFSET 1`],
      ['process', on.has('plans'), 'processes.start', 'SELECT 1 FROM process_runs WHERE tenant_id = $1'],
      ['order', on.has('orders') && !on.has('plans'), 'orders.create', 'SELECT 1 FROM orders WHERE tenant_id = $1'],
      ['delivery', on.has('shipments'), 'shipments.manage', 'SELECT 1 FROM shipments WHERE tenant_id = $1'],
    ];
    const mine = steps.filter(([, wanted, permission]) => wanted && can(permission));
    if (!mine.some(([key]) => FIRST.includes(key))) return null;
    const [found] = await this.q(`SELECT ${mine.map(([key, , , sql]) => `EXISTS (${sql}) AS "${key}"`).join(', ')}`, [tenantId]);
    const list = mine.map(([key]) => ({ key, done: found[key] as boolean }));
    return list.every((x) => x.done || !FIRST.includes(x.key)) ? null : list;
  }

  // ================================================================== cards

  private async orders({ tenantId, branches, from, to }: Args) {
    const rows = await this.q(
      `SELECT o.branch_id, b.name AS branch, o.status, count(*)::int AS n, coalesce(sum(o.total), 0) AS value
         FROM orders o JOIN branches b ON b.id = o.branch_id
        WHERE o.tenant_id = $1 AND ($2::uuid[] IS NULL OR o.branch_id = ANY($2)) AND o.order_date BETWEEN $3 AND $4
        GROUP BY o.branch_id, b.name, o.status`,
      [tenantId, branches, from, to],
    );
    const byStatus: Record<string, number> = {};
    const perBranch = new Map<string, { branchId: string; branch: string; orders: number; value: number }>();
    for (const r of rows) {
      byStatus[r.status] = (byStatus[r.status] ?? 0) + r.n;
      if (r.status === 'cancelled' || r.status === 'draft') continue;
      const b = perBranch.get(r.branch_id) ?? { branchId: r.branch_id, branch: r.branch, orders: 0, value: 0 };
      b.orders += r.n;
      b.value += num(r.value);
      perBranch.set(r.branch_id, b);
    }
    return { total: rows.reduce((t, r) => t + r.n, 0), byStatus, perBranch: [...perBranch.values()] };
  }

  private async shipments({ tenantId, branches, from, to }: Args) {
    const [now] = await this.q(
      `SELECT count(*) FILTER (WHERE status IN ${ACTIVE})::int AS active,
              count(*) FILTER (WHERE status IN ('dispatched','in_transit'))::int AS on_the_road,
              count(*) FILTER (WHERE status IN ('draft','assigned','ready'))::int AS pending,
              count(*) FILTER (WHERE status = 'delivery_failed')::int AS failed
         FROM shipments WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2))`,
      [tenantId, branches],
    );
    const perBranch = await this.q(
      `SELECT s.branch_id AS "branchId", b.name AS branch, count(*)::int AS delivered
         FROM shipments s JOIN branches b ON b.id = s.branch_id
        WHERE s.tenant_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND s.status = 'delivered'
          AND s.delivered_at::date BETWEEN $3 AND $4
        GROUP BY s.branch_id, b.name ORDER BY delivered DESC`,
      [tenantId, branches, from, to],
    );
    return { active: now.active, onTheRoad: now.on_the_road, pending: now.pending, failed: now.failed, deliveredInPeriod: perBranch.reduce((t, r) => t + r.delivered, 0), perBranch };
  }

  private async fleet({ tenantId, branches }: Args) {
    const p = [tenantId, branches];
    const [[d], [v], service, docs, licences] = await Promise.all([
      this.q(`SELECT count(*) FILTER (WHERE availability = 'available' AND status = 'active')::int AS available, count(*) FILTER (WHERE availability = 'on_trip')::int AS on_trip, count(*) FILTER (WHERE status = 'active')::int AS active
                FROM drivers WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2))`, p),
      this.q(`SELECT count(*) FILTER (WHERE availability = 'available' AND status = 'active')::int AS available, count(*) FILTER (WHERE availability = 'on_trip')::int AS on_trip, count(*) FILTER (WHERE status = 'in_maintenance')::int AS in_maintenance, count(*) FILTER (WHERE status <> 'retired')::int AS active
                FROM vehicles WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2))`, p),
      this.q(`SELECT v.id AS "vehicleId", v.registration_number AS vehicle, s.next_due_at AS "dueAt", s.next_due_km AS "dueKm", v.odometer_km AS "odometerKm"
                FROM vehicle_service_schedules s JOIN vehicles v ON v.id = s.vehicle_id
               WHERE v.tenant_id = $1 AND ($2::uuid[] IS NULL OR v.branch_id = ANY($2)) AND v.status <> 'retired'
                 AND (s.next_due_at <= current_date + 30 OR (s.next_due_km IS NOT NULL AND v.odometer_km >= s.next_due_km - 500))
               ORDER BY s.next_due_at NULLS LAST LIMIT 20`, p),
      this.q(`SELECT v.id AS "vehicleId", v.registration_number AS vehicle, t.name AS document, d.expires_at AS "expiresAt"
                FROM vehicle_documents d JOIN vehicles v ON v.id = d.vehicle_id JOIN vehicle_document_types t ON t.id = d.document_type_id
               WHERE v.tenant_id = $1 AND ($2::uuid[] IS NULL OR v.branch_id = ANY($2)) AND v.status <> 'retired'
                 AND d.status = 'current' AND d.expires_at <= current_date + 30
               ORDER BY d.expires_at LIMIT 20`, p),
      this.q(`SELECT id AS "driverId", full_name AS driver, licence_expires_at AS "expiresAt" FROM drivers
               WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2)) AND status <> 'inactive' AND licence_expires_at <= current_date + 30
               ORDER BY licence_expires_at LIMIT 20`, p),
    ]);
    return {
      drivers: { active: d.active, available: d.available, onTrip: d.on_trip },
      vehicles: { active: v.active, available: v.available, onTrip: v.on_trip, inMaintenance: v.in_maintenance },
      serviceDue: service,
      documentsExpiring: docs,
      licencesExpiring: licences,
    };
  }

  private async stock({ tenantId, branches }: Args) {
    const p = [tenantId, branches];
    const [byLocation, low, [transit]] = await Promise.all([
      this.q(`SELECT l.id AS "locationId", l.name AS location, count(DISTINCT b.product_id) FILTER (WHERE b.on_hand > 0)::int AS products,
                     coalesce(sum(b.on_hand), 0)::float AS "onHand", coalesce(sum(b.reserved), 0)::float AS reserved
                FROM locations l LEFT JOIN stock_balances b ON b.location_id = l.id
               WHERE l.tenant_id = $1 AND ($2::uuid[] IS NULL OR l.branch_id = ANY($2)) AND l.status = 'active'
               GROUP BY l.id, l.name ORDER BY l.name`, p),
      this.q(`SELECT p.id AS "productId", p.name AS product, l.id AS "locationId", l.name AS location, p.reorder_level::float AS "reorderLevel",
                     coalesce(sum(b.on_hand - b.reserved), 0)::float AS available
                FROM stock_balances b JOIN products p ON p.id = b.product_id JOIN locations l ON l.id = b.location_id
               WHERE b.tenant_id = $1 AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2)) AND p.reorder_level IS NOT NULL
               GROUP BY p.id, p.name, l.id, l.name, p.reorder_level
              HAVING coalesce(sum(b.on_hand - b.reserved), 0) <= p.reorder_level
               ORDER BY available LIMIT 20`, p),
      this.q(`SELECT count(DISTINCT t.id)::int AS transfers, coalesce(sum(tl.quantity_dispatched), 0)::float AS quantity
                FROM transfers t JOIN transfer_lines tl ON tl.transfer_id = t.id
               WHERE t.tenant_id = $1 AND t.status = 'dispatched'
                 AND ($2::uuid[] IS NULL OR t.source_branch_id = ANY($2) OR t.destination_branch_id = ANY($2))`, p),
    ]);
    return { byLocation, lowStock: low, inTransit: transit };
  }

  private async transfers({ tenantId, branches }: Args) {
    const waiting = await this.q(
      `SELECT t.id, t.number, t.dispatched_at AS "dispatchedAt", sl.name AS "from", dl.name AS "to"
         FROM transfers t JOIN locations sl ON sl.id = t.source_location_id JOIN locations dl ON dl.id = t.destination_location_id
        WHERE t.tenant_id = $1 AND t.status = 'dispatched' AND ($2::uuid[] IS NULL OR t.destination_branch_id = ANY($2))
        ORDER BY t.dispatched_at LIMIT 20`,
      [tenantId, branches],
    );
    return { waitingToReceive: waiting.length, oldest: waiting };
  }

  private async costs({ tenantId, branches, from, to }: Args) {
    const [r] = await this.q(
      `SELECT coalesce(sum(c.amount), 0)::float AS total, count(DISTINCT c.shipment_id) FILTER (WHERE s.status = 'delivered')::int AS deliveries,
              coalesce(sum(c.amount) FILTER (WHERE s.status = 'delivered'), 0)::float AS delivered_total
         FROM delivery_costs c JOIN shipments s ON s.id = c.shipment_id
        WHERE c.tenant_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND c.cost_date BETWEEN $3 AND $4`,
      [tenantId, branches, from, to],
    );
    return { total: r.total, deliveries: r.deliveries, averagePerDelivery: r.deliveries ? Math.round((r.delivered_total / r.deliveries) * 100) / 100 : null };
  }

  /** On-time rate for deliveries in the period that had a promised window (on_time not null). */
  async onTime({ tenantId, branches, from, to }: Args) {
    const rows = await this.q(
      `SELECT s.branch_id, b.name AS branch, s.provision, s.driver_id, d.full_name AS driver, s.provider_name, s.on_time
         FROM shipments s JOIN branches b ON b.id = s.branch_id LEFT JOIN drivers d ON d.id = s.driver_id
        WHERE s.tenant_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND s.status = 'delivered'
          AND s.on_time IS NOT NULL AND s.delivered_at::date BETWEEN $3 AND $4`,
      [tenantId, branches, from, to],
    );
    const group = (keyOf: (r: any) => string | null, label: (r: any) => string) => {
      const m = new Map<string, { name: string; delivered: number; onTime: number; late: number; rate: number | null }>();
      for (const r of rows) {
        const k = keyOf(r);
        if (!k) continue;
        const g = m.get(k) ?? { name: label(r), delivered: 0, onTime: 0, late: 0, rate: null };
        g.delivered++;
        if (r.on_time) g.onTime++;
        else g.late++;
        m.set(k, g);
      }
      return [...m.values()].map((g) => ({ ...g, rate: pct(g.onTime, g.delivered) })).sort((a, b) => b.delivered - a.delivered);
    };
    const onTimeCount = rows.filter((r) => r.on_time).length;
    return {
      delivered: rows.length,
      onTime: onTimeCount,
      late: rows.length - onTimeCount,
      rate: pct(onTimeCount, rows.length),
      perBranch: group((r) => r.branch_id, (r) => r.branch),
      perDriver: group((r) => (r.provision === 'internal' ? r.driver_id : null), (r) => r.driver ?? 'Unknown'),
      perProvider: group((r) => (r.provision === 'external' ? (r.provider_name ?? 'Unnamed') : null), (r) => r.provider_name ?? 'Unnamed'),
    };
  }

  private async alerts({ tenantId, branches }: Args) {
    const rows = await this.q(
      `SELECT rule, count(*)::int AS n FROM alerts
        WHERE tenant_id = $1 AND status <> 'closed' AND ($2::uuid[] IS NULL OR branch_id = ANY($2) OR branch_id IS NULL)
        GROUP BY rule`,
      [tenantId, branches],
    );
    return { open: rows.reduce((t, r) => t + r.n, 0), byRule: Object.fromEntries(rows.map((r) => [r.rule, r.n])) };
  }

  private async handovers({ tenantId, branches, from, to }: Args) {
    const [r] = await this.q(
      `SELECT count(*) FILTER (WHERE status IN ('awaiting_check','recount','needs_supervisor'))::int AS waiting,
              count(*) FILTER (WHERE status IN ('recount','needs_supervisor'))::int AS recount,
              count(*) FILTER (WHERE status = 'confirmed' AND round > 1 AND confirmed_at::date BETWEEN $3 AND $4)::int AS confirmed_after_recount
         FROM handovers WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2))`,
      [tenantId, branches, from, to],
    );
    return { waiting: r.waiting, inRecount: r.recount, confirmedAfterRecount: r.confirmed_after_recount };
  }

  /** Last 20 changes (sign-ins and questions to Ask Atlas, which are private, left out). Branch-scoped users see only their own actions (audit lines carry no branch). */
  private async activity(tenantId: string, userId: string, scope: BranchScope) {
    const rows = await this.q(
      `SELECT a.created_at AS at, a.action, a.details, coalesce(t.name, 'the business') AS tenant, (SELECT x.full_name FROM users x WHERE a.entity_type = 'user' AND x.id = a.entity_id AND x.tenant_id = a.tenant_id) AS person, a.entity_type AS "entityType", a.entity_id AS "entityId", coalesce(u.full_name, 'Platform admin (' || p.full_name || ')') AS actor
         FROM audit_logs a LEFT JOIN tenants t ON t.id = a.tenant_id LEFT JOIN users u ON u.id = a.actor_user_id LEFT JOIN platform_admins p ON p.id = a.actor_user_id
        WHERE a.tenant_id = $1 AND ($2::boolean OR a.actor_user_id = $3) AND a.action NOT LIKE 'auth.%' AND a.action <> 'assistant.asked'
        ORDER BY a.created_at DESC LIMIT 20`,
      [tenantId, scope === 'all', userId],
    );
    return rows.map(({ details, person, tenant, ...a }) => ({ ...a, did: didWhat(a.action, details, person, tenant) }));
  }

  private q(sql: string, params: unknown[]): Promise<any[]> {
    return this.dataSource.query(sql, params);
  }
}

interface Args {
  tenantId: string;
  branches: string[] | null;
  from: string;
  to: string;
}
