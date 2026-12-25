/**
 * What trips say together, from fixed sums:
 *   vehicle    what one vehicle earned, cost and used in a period
 *   score      how a driver's trips went, part by part; a part with too little behind it is left out, and so is the whole when there are too few trips
 *   back       loads that wait near where a vehicle unloads and go the way it drives home
 */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { DriversService } from '../drivers/drivers.service';
import { leg } from '../routes/planner';
import { SettingsService } from '../settings/settings.service';
import { Shipment, ShipmentStatus as S } from '../shipments/shipment.entity';
import { measureOf } from '../vehicles/capacity';
import { VehiclesService } from '../vehicles/vehicles.service';
import { TRIP_FUEL } from './fuel';

const k2 = (n: number) => Math.round(n * 100) / 100;
const LEAST = 5;
export interface ScorePart { key: 'on_time' | 'delivered' | 'receipts' | 'answers' | 'checks'; good: number; of: number; percent: number | null }
const WEIGHT: Record<ScorePart['key'], number> = { on_time: 35, delivered: 25, receipts: 15, answers: 10, checks: 15 };

/** The average of the parts that are known, by weight. */
export function scoreOf(parts: Omit<ScorePart, 'percent'>[], trips: number) {
  const full: ScorePart[] = parts.map((p) => ({ ...p, percent: p.of >= LEAST ? Math.round((p.good / p.of) * 100) : null }));
  const known = full.filter((p) => p.percent !== null);
  const weight = known.reduce((t, p) => t + WEIGHT[p.key], 0);
  return { parts: full, trips, score: trips >= LEAST && weight ? Math.round(known.reduce((t, p) => t + p.percent! * WEIGHT[p.key], 0) / weight) : null };
}

@Injectable()
export class TripInsightsService {
  constructor(private readonly db: DataSource, private readonly drivers: DriversService, private readonly vehicles: VehiclesService, private readonly settings: SettingsService) {}

  async vehicle(user: AuthUser, id: string, days: number, scope: BranchScope, sees: { prices: boolean; servicing: boolean }) {
    const v = await this.vehicles.get(user.tenantId, id, scope);
    const hired = sees.prices && (await this.settings.isModuleEnabled(user.tenantId, 'hires'));
    const [[m], [service], [fuel], ops, org, [hire]] = await Promise.all([
      // The same trips on both sides: what left in this period, with all it earned and cost.
      this.db.query(
        `SELECT count(*)::int AS trips, sum(coalesce(s.charge, 0) + coalesce(s.waiting_charge, 0))::float8 AS earned, count(*) FILTER (WHERE s.charge IS NULL AND s.source_type <> 'transfer')::int AS unpriced, coalesce(sum(c.amount), 0)::float8 AS cost, count(s.charge)::int AS priced
           FROM shipments s LEFT JOIN LATERAL (SELECT sum(amount) AS amount FROM delivery_costs WHERE tenant_id = $1 AND shipment_id = s.id) c ON true
          WHERE s.tenant_id = $1 AND s.vehicle_id = $2 AND s.dispatched_at > now() - $3::int * interval '1 day' AND s.status <> 'cancelled'`, [user.tenantId, id, days]),
      this.db.query(`SELECT coalesce(sum(cost), 0)::float8 AS cost FROM vehicle_service_records WHERE tenant_id = $1 AND vehicle_id = $2 AND serviced_at > current_date - $3::int`, [user.tenantId, id, days]),
      this.db.query(`SELECT count(*)::int AS trips, sum(km)::float8 AS km, sum(litres)::float8 AS litres FROM (${TRIP_FUEL}) f WHERE f.vehicle_id = $2 AND f.at > now() - $3::int * interval '1 day'`, [user.tenantId, id, days]),
      this.settings.getOperational(user.tenantId), this.settings.getOrganisation(user.tenantId),
      // What drivers and clients owe for having it, by payment day; what was let off isn't earned.
      hired ? this.db.query(`SELECT count(*)::int AS n, coalesce(sum(CASE WHEN c.status = 'let_off' THEN c.paid ELSE c.amount END), 0)::float8 AS amount FROM hire_charges c JOIN vehicle_hires h ON h.id = c.hire_id
          WHERE c.tenant_id = $1 AND h.vehicle_id = $2 AND c.due_on > current_date - $3::int AND c.due_on <= current_date`, [user.tenantId, id, days]) : [{ n: 0, amount: 0 }],
    ]);
    const earned = sees.prices && m.priced ? k2(m.earned) : null, servicing = sees.servicing ? k2(service.cost) : null;
    const given = hire.n ? k2(hire.amount) : null, came = earned === null && given === null ? null : (earned ?? 0) + (given ?? 0);
    const perLitre = fuel.trips ? Math.round((fuel.km / fuel.litres) * 10) / 10 : null;
    return {
      days, currency: org.currency, trips: m.trips, earned, given, unpriced: sees.prices ? m.unpriced : 0, cost: k2(m.cost), servicing, left: came === null || servicing === null ? null : k2(came - m.cost - servicing),
      fuel: { trips: fuel.trips, km: fuel.km, litres: fuel.litres, perLitre, should: v.kmPerLitre, high: !!v.kmPerLitre && !!perLitre && fuel.trips >= 3 && v.kmPerLitre / perLitre > 1 + ops.fuelExtraPercent / 100 },
    };
  }

  async score(tenantId: string, driverId: string, scope: BranchScope) {
    await this.drivers.get(tenantId, driverId, scope);
    const DAYS = 90, ops = await this.settings.getOperational(tenantId), costsOn = await this.settings.isModuleEnabled(tenantId, 'costs');
    const [r] = await this.db.query(
      `WITH t AS (SELECT s.id, coalesce(s.route_id, s.id) AS trip, s.status::text AS status, s.on_time, s.delivered_at, s.dispatched_at FROM shipments s
                   WHERE s.tenant_id = $1 AND s.driver_id = $2 AND s.dispatched_at > now() - ${DAYS} * interval '1 day' AND s.status IN ('delivered','delivery_failed','returned'))
       SELECT (SELECT count(*)::int FROM t) AS trips,
              (SELECT count(*)::int FROM t WHERE on_time IS NOT NULL) AS timed, (SELECT count(*)::int FROM t WHERE on_time) AS "onTime", (SELECT count(*)::int FROM t WHERE status = 'delivered') AS delivered,
              (SELECT count(*)::int FROM road_events e WHERE e.tenant_id = $1 AND e.driver_id = $2 AND e.asked_at IS NOT NULL AND e.started_at > now() - ${DAYS} * interval '1 day') AS asked,
              (SELECT count(*)::int FROM road_events e WHERE e.tenant_id = $1 AND e.driver_id = $2 AND e.asked_at IS NOT NULL AND e.answered_at IS NOT NULL AND e.started_at > now() - ${DAYS} * interval '1 day') AS answered,
              -- Only trips that were checked: those from before the business asked for checks say nothing about the driver.
              (SELECT count(DISTINCT t.trip)::int FROM t JOIN trip_checks c ON c.tenant_id = $1 AND (c.shipment_id = t.id OR c.route_id = t.trip)) AS rounds,
              (SELECT count(DISTINCT t.trip)::int FROM t JOIN trip_checks c ON c.tenant_id = $1 AND c.by_user IS NULL AND (c.shipment_id = t.id OR c.route_id = t.trip)) AS checked,
              (SELECT count(*)::int FROM (SELECT coalesce(x.route_id, x.shipment_id) AS k FROM trip_money x WHERE x.tenant_id = $1 AND x.kind = 'given' AND x.status <> 'undone' AND coalesce(x.route_id, x.shipment_id) IN (SELECT trip FROM t WHERE coalesce(delivered_at, dispatched_at) < now() - interval '3 days') GROUP BY 1) g) AS paid,
              (SELECT count(*)::int FROM (SELECT coalesce(x.route_id, x.shipment_id) AS k, sum(CASE WHEN x.kind = 'given' THEN x.amount ELSE -x.amount END) AS open FROM trip_money x
                 WHERE x.tenant_id = $1 AND x.status IN ('waiting','counted') AND coalesce(x.route_id, x.shipment_id) IN (SELECT trip FROM t WHERE coalesce(delivered_at, dispatched_at) < now() - interval '3 days') GROUP BY 1 HAVING bool_or(x.kind = 'given')) g WHERE g.open <= 0) AS closed`, [tenantId, driverId]);
    return { days: DAYS, ...scoreOf([
      { key: 'on_time', good: r.onTime, of: r.timed }, { key: 'delivered', good: r.delivered, of: r.trips },
      ...(costsOn ? [{ key: 'receipts' as const, good: r.closed, of: r.paid }] : []), { key: 'answers', good: r.answered, of: r.asked },
      ...(ops.safetyCheck ? [{ key: 'checks' as const, good: r.checked, of: r.rounds }] : []),
    ], r.trips) };
  }

  /** Straight-line sums with a factor for roads, so they say "about". */
  async back(s: Shipment, scope: BranchScope) {
    const { returnKm } = await this.settings.getOperational(s.tenantId);
    const none = (why: string) => ({ data: [], why, near: returnKm });
    if (!s.vehicleId || !s.driverId) return none('own_vehicle');
    if (s.routeId || [S.DRAFT, S.CANCELLED].includes(s.status)) return none('no_way_back');
    const PLACES = `coalesce(f.latitude, (s.pickup_address->>'latitude')::numeric)::float8 AS "fromLat", coalesce(f.longitude, (s.pickup_address->>'longitude')::numeric)::float8 AS "fromLng", coalesce(f.name, s.pickup_address->>'line1') AS "from",
              coalesce(l.latitude, (s.destination_address->>'latitude')::numeric)::float8 AS "toLat", coalesce(l.longitude, (s.destination_address->>'longitude')::numeric)::float8 AS "toLng", coalesce(s.receiver_name, l.name) AS "to"`;
    const JOINS = `LEFT JOIN locations f ON f.id = s.origin_location_id AND f.tenant_id = s.tenant_id LEFT JOIN locations l ON l.id = s.destination_location_id AND l.tenant_id = s.tenant_id`;
    const [me] = await this.db.query(`SELECT ${PLACES} FROM shipments s ${JOINS} WHERE s.id = $1 AND s.tenant_id = $2`, [s.id, s.tenantId]);
    if ([me.fromLat, me.fromLng, me.toLat, me.toLng].some((x) => x === null)) return none('no_places');
    const v = await this.vehicles.get(s.tenantId, s.vehicleId), carries = measureOf(v.capacityUnit), kg = v.capacity && carries?.kind === 'kg' ? v.capacity * carries.times : null;
    const rows: any[] = await this.db.query(
      `SELECT s.id, s.number, s.source_type AS "sourceType", s.expected_delivery_to::text AS "dueBy", ${PLACES}, w.kg FROM shipments s ${JOINS}
         LEFT JOIN LATERAL (SELECT CASE WHEN bool_and(p.weight_kg IS NOT NULL) THEN sum(x.quantity_planned * p.weight_kg)::float8 END AS kg FROM shipment_lines x LEFT JOIN products p ON p.id = x.product_id AND p.tenant_id = s.tenant_id WHERE x.shipment_id = s.id) w ON true
        WHERE s.tenant_id = $1 AND s.status = 'draft' AND s.route_id IS NULL AND s.id <> $2 AND ($3::uuid[] IS NULL OR s.branch_id = ANY($3)) ORDER BY s.expected_delivery_to NULLS LAST LIMIT 500`, [s.tenantId, s.id, scope === 'all' ? null : scope]);
    const empty = leg([me.toLat, me.toLng], [me.fromLat, me.fromLng]).km;
    const data = rows.filter((r) => ![r.fromLat, r.fromLng, r.toLat, r.toLng].some((x) => x === null) && !(kg && r.kg && r.kg > kg)).map((r) => {
      const there = leg([me.toLat, me.toLng], [r.fromLat, r.fromLng]).km, loaded = leg([r.fromLat, r.fromLng], [r.toLat, r.toLng]).km, home = leg([r.toLat, r.toLng], [me.fromLat, me.fromLng]).km;
      return { id: r.id, number: r.number, from: r.from, to: r.to, dueBy: r.dueBy, awayKm: Math.round(there), emptyKm: Math.round(there + home), savedKm: Math.round(empty - there - home), extraKm: Math.max(0, Math.round(there + loaded + home - empty)), weightKg: r.kg };
      // Worth it when it really is the way home: a fifth less empty driving, and no more than half as far again in all.
    }).filter((r) => r.awayKm <= returnKm && r.savedKm >= empty * 0.2 && r.extraKm <= empty * 0.5).sort((a, b) => b.savedKm - b.extraKm - (a.savedKm - a.extraKm)).slice(0, 5);
    return { data, why: data.length ? null : 'nothing_near', near: returnKm, emptyKm: Math.round(empty), driverId: s.driverId, vehicleId: s.vehicleId };
  }
}
