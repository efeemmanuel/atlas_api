/**
 * DashboardService (F30): one call, every card, straight from stored data.
 *
 *   - Only the branches in the user's dashboard.view scope (or the one branch asked for).
 *   - "Period" figures (deliveries, on-time) use from–to; "now" figures (active
 *     deliveries, fleet, alerts) are the current state.
 *   - Each card carries `link`: the existing list route with filters, for click-through.
 *
 * Plain SQL counts; no caching yet.
 */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { BranchScope } from '../access/access.service';
import { didWhat } from '../platform/activity-words';
import { isLate, ofBusiness } from '../shipments/late';

export interface DashboardQuery {
  branchId?: string;
  from?: string;
  to?: string;
}

const ACTIVE = `('assigned','ready','dispatched','in_transit')`;
/** A day is a day of the business, not of the server: the same day "Close the day" counts. */
export const ZONE = ofBusiness('$1').zone;
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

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

  /** Deliveries over time for charts, by the day they were made: one row per day or week in the period (empty ones are zeros). */
  async trends(tenantId: string, scope: BranchScope, q: DashboardQuery & { interval?: 'day' | 'week' }) {
    const { from, to } = this.period(q);
    const unit = q.interval === 'week' ? 'week' : 'day';
    const rows: { date: string; delivered: number; onTime: number; late: number }[] = await this.q(
      `WITH buckets AS (SELECT generate_series(date_trunc('${unit}', $3::date), $4::date, interval '1 ${unit}')::date AS bucket),
       s AS (SELECT date_trunc('${unit}', delivered_at AT TIME ZONE ${ZONE})::date AS bucket, count(*)::int AS delivered,
                    count(*) FILTER (WHERE on_time)::int AS on_time, count(*) FILTER (WHERE on_time = false)::int AS late
               FROM shipments WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2)) AND status = 'delivered' AND (delivered_at AT TIME ZONE ${ZONE})::date BETWEEN $3 AND $4
              GROUP BY 1)
       SELECT to_char(b.bucket, 'YYYY-MM-DD') AS date, coalesce(s.delivered, 0) AS delivered, coalesce(s.on_time, 0) AS "onTime", coalesce(s.late, 0) AS late
         FROM buckets b LEFT JOIN s USING (bucket) ORDER BY b.bucket`,
      [tenantId, this.branchesFor(scope, q.branchId), from, to],
    );
    return { period: { from, to }, interval: unit, rows };
  }

  async get(tenantId: string, userId: string, scope: BranchScope, q: DashboardQuery, can: (key: string) => boolean = () => false, cash: BranchScope | null = null) {
    const branches = this.branchesFor(scope, q.branchId);
    const { from, to } = this.period(q);
    const args = { tenantId, branches, from, to };
    const filter = q.branchId ? `?branchId=${q.branchId}` : '';
    const [shipments, fleet, onTime, alerts, activity, start, needs] = await Promise.all([this.shipments(args), this.fleet(args), this.onTime(args), this.alerts(args), this.activity(tenantId, userId, scope), this.start(tenantId, can), this.needs(args, cash === null ? null : { branches: this.branchesFor(cash, q.branchId) })]);
    const link = <T extends object>(path: string, card: T) => ({ ...card, link: path + filter });
    return {
      period: { from, to },
      branchId: q.branchId ?? null,
      shipments: link('/shipments', shipments),
      fleet: link('/vehicles', fleet),
      onTime: link('/reports/on-time', onTime),
      alerts: link('/notifications', alerts),
      activity,
      start,
      needs,
    };
  }

  /** What a new business still has to do, in order: only what this person may do. Null once there is a first delivery, so nobody who is up and running sees it. */
  // A shop's goods always leave from its own address; a dispatch company picks up somewhere else each time.
  private async start(tenantId: string, can: (key: string) => boolean) {
    const steps: [key: string, permission: string, done: string][] = [
      ['place', 'settings.manage', `SELECT 1 FROM branches WHERE tenant_id = $1 AND address->>'latitude' IS NOT NULL`],
      ['vehicle', 'fleet.manage', 'SELECT 1 FROM vehicles WHERE tenant_id = $1'],
      ['driver', 'fleet.manage', 'SELECT 1 FROM drivers WHERE tenant_id = $1'],
      ['client', 'partners.manage', 'SELECT 1 FROM partners WHERE tenant_id = $1'],
      ['delivery', 'shipments.manage', 'SELECT 1 FROM shipments WHERE tenant_id = $1'],
    ];
    if (!can('shipments.manage')) return null;
    const [{ own }] = await this.q(`SELECT EXISTS (SELECT 1 FROM organisation_settings WHERE tenant_id = $1 AND settings->>'delivers' = 'own') AS own`, [tenantId]);
    const mine = steps.filter(([key, permission]) => can(permission) && key !== (own ? 'client' : 'place'));
    const [found] = await this.q(`SELECT ${mine.map(([key, , sql]) => `EXISTS (${sql}) AS "${key}"`).join(', ')}`, [tenantId]);
    return found.delivery ? null : mine.map(([key]) => ({ key, done: found[key] as boolean }));
  }

  // ================================================================== cards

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
          AND (s.delivered_at AT TIME ZONE ${ZONE})::date BETWEEN $3 AND $4
        GROUP BY s.branch_id, b.name ORDER BY delivered DESC`,
      [tenantId, branches, from, to],
    );
    return { active: now.active, onTheRoad: now.on_the_road, pending: now.pending, failed: now.failed, deliveredInPeriod: perBranch.reduce((t, r) => t + r.delivered, 0), perBranch };
  }

  /** What needs somebody this minute, counted when asked: the notifications are only made once an hour. `missing` is null for whoever may not see cash. */
  private async needs({ tenantId, branches }: Args, cash: { branches: string[] | null } | null) {
    const [[late], [road], [money]] = await Promise.all([
      this.q(`SELECT count(*)::int AS n FROM shipments s WHERE s.tenant_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND s.status <> 'delivery_failed' AND ${isLate('s', ofBusiness('$1'))}`, [tenantId, branches]),
      this.q(`SELECT count(*) FILTER (WHERE e.kind = 'sos')::int AS sos, count(*) FILTER (WHERE e.kind <> 'sos')::int AS road
                FROM road_events e JOIN shipments s ON s.id = e.shipment_id AND s.tenant_id = $1
               WHERE e.tenant_id = $1 AND e.ended_at IS NULL AND e.handled_at IS NULL AND (e.kind <> 'visit' OR e.danger) AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2))`, [tenantId, branches]),
      cash ? this.q(`SELECT coalesce(sum(h.short), 0)::float8 AS missing FROM cash_handovers h WHERE h.tenant_id = $1 AND h.short > 0 AND ($2::uuid[] IS NULL OR h.branch_id = ANY($2))`, [tenantId, cash.branches]) : [{ missing: null }],
    ]);
    return { late: late.n as number, sos: road.sos as number, road: road.road as number, missing: money.missing as number | null };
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

  /** On-time rate for deliveries in the period that had a promised window (on_time not null). */
  async onTime({ tenantId, branches, from, to }: Args) {
    const rows = await this.q(
      `SELECT s.branch_id, b.name AS branch, s.provision, s.driver_id, d.full_name AS driver, s.provider_name, s.on_time
         FROM shipments s JOIN branches b ON b.id = s.branch_id LEFT JOIN drivers d ON d.id = s.driver_id
        WHERE s.tenant_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND s.status = 'delivered'
          AND s.on_time IS NOT NULL AND (s.delivered_at AT TIME ZONE ${ZONE})::date BETWEEN $3 AND $4`,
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

  /** Last 20 changes (sign-ins left out). Branch-scoped users see only their own actions (audit lines carry no branch). */
  private async activity(tenantId: string, userId: string, scope: BranchScope) {
    const rows = await this.q(
      `SELECT a.created_at AS at, a.action, a.details, coalesce(t.name, 'the business') AS tenant, (SELECT x.full_name FROM users x WHERE a.entity_type = 'user' AND x.id = a.entity_id AND x.tenant_id = a.tenant_id) AS person, a.entity_type AS "entityType", a.entity_id AS "entityId", coalesce(u.full_name, 'Platform admin (' || p.full_name || ')') AS actor
         FROM audit_logs a LEFT JOIN tenants t ON t.id = a.tenant_id LEFT JOIN users u ON u.id = a.actor_user_id LEFT JOIN platform_admins p ON p.id = a.actor_user_id
        WHERE a.tenant_id = $1 AND ($2::boolean OR a.actor_user_id = $3) AND a.action NOT LIKE 'auth.%'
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
