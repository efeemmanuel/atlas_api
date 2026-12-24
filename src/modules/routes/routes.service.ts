/**
 * RoutesService: one vehicle, one day, many deliveries in the order that takes the least time.
 *
 *  - The order and every number come from sums (planner.ts), roads and traffic from TomTom when there is a key, otherwise from how fast this
 *    business's own vehicles drove there before, otherwise from the distance. `source` always says which.
 *  - Planning gives all the shipments to the driver and vehicle at once. Nothing leaves until somebody sends it out; then all of it does, or nothing.
 *  - How far along a route is comes from its shipments. Once one has left, the route can't be changed.
 *  - Too heavy, too late or a crew with another route that day is said, not refused: the person planning knows more than Atlas.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { todayIn } from '../billing/days';
import { LocationsService } from '../locations/locations.service';
import { SettingsService } from '../settings/settings.service';
import { Provision, Shipment } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { Point, TrafficService } from '../tracking/traffic.service';
import { VehiclesService } from '../vehicles/vehicles.service';
import { bestOrder, leg, Place, Speeds } from './planner';
import { Route, RouteStop } from './route.entity';
import { ListRoutesQuery, PlanRouteDto, PreviewRouteDto, SaveRouteDto, WaitingQuery } from './routes.dto';
import { RouteErrors } from './routes.errors';

const WAITING = ['draft', 'assigned', 'ready'];
/** Stops closer together than this are one stop. */
const SAME_KM = 0.05;
const MOST_WAITING = 200;
const DRIVER_AND_VEHICLE = `LEFT JOIN drivers d ON d.id = r.driver_id AND d.tenant_id = r.tenant_id LEFT JOIN vehicles v ON v.id = r.vehicle_id AND v.tenant_id = r.tenant_id`;
const PROGRESS = `LEFT JOIN LATERAL (SELECT count(*)::int AS shipments, count(*) FILTER (WHERE s.status = 'delivered')::int AS delivered, count(*) FILTER (WHERE s.status = 'delivery_failed')::int AS failed,
    count(*) FILTER (WHERE s.status IN ('delivered','returned'))::int AS finished, min(s.dispatched_at) AS left_at, max(s.delivered_at) AS last_at FROM shipments s WHERE s.route_id = r.id AND s.tenant_id = r.tenant_id) p ON true`;
const STATUS = `CASE WHEN r.cancelled_at IS NOT NULL OR p.shipments = 0 THEN 'cancelled' WHEN p.finished = p.shipments THEN 'done' WHEN p.left_at IS NOT NULL THEN 'on_road' ELSE 'planned' END`;
const ROW = `r.id, r.number, r.day::text AS day, r.leaves_at AS "leavesAt", r.back_at AS "backAt", r.branch_id AS "branchId", r.km::float8 AS km, r.minutes, r.traffic_minutes AS "trafficMinutes", r.source,
  r.driver_id AS "driverId", d.full_name AS driver, r.vehicle_id AS "vehicleId", v.registration_number AS vehicle, v.type AS "vehicleType", l.name AS "start", p.shipments, p.delivered, p.failed, p.finished, p.left_at AS "leftAt", ${STATUS} AS status`;
/** What a stop shows, for the form and the page. */
const CARGO = `s.id, s.number, s.status::text AS status, s.source_type::text AS "sourceType", s.provision::text AS provision, s.branch_id AS "branchId", s.route_id AS "routeId", s.expected_delivery_to::text AS "dueBy", s.driver_id AS "driverId", s.transfer_id AS "transferId",
  s.dispatched_at AS "dispatchedAt", (SELECT a.arrives_at FROM shipment_arrivals a WHERE a.shipment_id = s.id AND a.checked_at > now() - interval '20 minutes' AND s.status IN ('dispatched','in_transit')) AS "expectedAt", s.delivered_at AS "deliveredAt", s.origin_location_id AS "originId", o.name AS origin, o.latitude::float8 AS "originLat", o.longitude::float8 AS "originLng", s.pickup_address AS pickup,
  coalesce(s.receiver_name, t.name, s.number) AS receiver, coalesce(t.latitude, (s.destination_address->>'latitude')::numeric)::float8 AS lat, coalesce(t.longitude, (s.destination_address->>'longitude')::numeric)::float8 AS lng,
  coalesce(nullif(concat_ws(', ', s.destination_address->>'line1', s.destination_address->>'city'), ''), t.name) AS address, g.kg, g.m3, g.unweighed, g.unmeasured, g.items`;
const CARGO_FROM = `FROM shipments s LEFT JOIN locations o ON o.id = s.origin_location_id AND o.tenant_id = s.tenant_id LEFT JOIN locations t ON t.id = s.destination_location_id AND t.tenant_id = s.tenant_id
  LEFT JOIN LATERAL (SELECT coalesce(sum(q.n * q.weight_kg), 0)::float8 AS kg, coalesce(sum(q.n * q.volume_m3), 0)::float8 AS m3, count(*) FILTER (WHERE q.weight_kg IS NULL)::int AS unweighed, count(*) FILTER (WHERE q.volume_m3 IS NULL)::int AS unmeasured,
      json_agg(json_build_object('name', q.name, 'quantity', q.n::float8, 'unit', q.unit_code) ORDER BY q.line_number) AS items
    FROM (SELECT coalesce(x.quantity_loaded, x.quantity_planned) AS n, y.weight_kg, y.volume_m3, y.unit_code, x.line_number, coalesce(y.name, x.description) AS name FROM shipment_lines x LEFT JOIN products y ON y.id = x.product_id AND y.tenant_id = x.tenant_id WHERE x.shipment_id = s.id) q) g ON true`;

export interface Cargo {
  id: string; number: string; status: string; sourceType: string; provision: string | null; branchId: string; routeId: string | null; dueBy: string | null; driverId: string | null; transferId: string | null;
  dispatchedAt: Date | null; expectedAt: Date | null; deliveredAt: Date | null; originId: string | null; origin: string | null; originLat: number | null; originLng: number | null; pickup: { line1?: string; city?: string; latitude?: number; longitude?: number } | null;
  receiver: string; lat: number | null; lng: number | null; address: string | null; kg: number; m3: number; unweighed: number; unmeasured: number; items: { name: string; quantity: number; unit: string | null }[] | null;
}
/** What the person asking may see besides shipments. */
export interface Sees { drivers: boolean; vehicles: boolean; costs: boolean }
export interface Start { id: string; name: string; branchId: string; lat: number; lng: number }

@Injectable()
export class RoutesService {
  constructor(
    private readonly db: DataSource,
    private readonly shipments: ShipmentsService,
    private readonly vehicles: VehiclesService,
    private readonly locations: LocationsService,
    private readonly traffic: TrafficService,
    private readonly settings: SettingsService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================ reading

  private async clock(tenantId: string) {
    const [{ timezone }] = await this.db.query('SELECT timezone FROM organisation_settings WHERE tenant_id = $1', [tenantId]);
    return { timezone: timezone as string, today: todayIn(timezone) };
  }

  async list(tenantId: string, q: ListRoutesQuery, scope: BranchScope, sees: Sees) {
    const params: unknown[] = [tenantId];
    const add = (v: unknown) => `$${params.push(v)}`;
    const where = [
      'r.tenant_id = $1',
      ...(scope === 'all' ? [] : [`r.branch_id = ANY(${add(scope)}::uuid[])`]),
      ...(q.branchId ? [`r.branch_id = ${add(q.branchId)}`] : []),
      ...(q.driverId ? [`r.driver_id = ${add(q.driverId)}`] : []),
      ...(q.vehicleId ? [`r.vehicle_id = ${add(q.vehicleId)}`] : []),
      ...(q.from ? [`r.day >= ${add(q.from)}`] : []),
      ...(q.to ? [`r.day <= ${add(q.to)}`] : []),
    ];
    if (q.search) {
      const s = add(`%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      where.push(`(r.number ILIKE ${s} ${sees.drivers ? `OR d.full_name ILIKE ${s}` : ''} ${sees.vehicles ? `OR v.registration_number ILIKE ${s}` : ''} OR EXISTS (SELECT 1 FROM shipments x WHERE x.route_id = r.id AND (x.number ILIKE ${s} OR x.receiver_name ILIKE ${s})))`);
    }
    const from = `FROM routes r ${DRIVER_AND_VEHICLE} LEFT JOIN locations l ON l.id = r.start_location_id ${PROGRESS} WHERE ${where.join(' AND ')}`;
    const counted: { status: string; n: number }[] = await this.db.query(`SELECT ${STATUS} AS status, count(*)::int AS n ${from} GROUP BY 1`, params);
    const counts = Object.fromEntries(['planned', 'on_road', 'done', 'cancelled'].map((s) => [s, counted.find((c) => c.status === s)?.n ?? 0]));
    const total = q.status ? counts[q.status] : counted.reduce((t, c) => t + c.n, 0);
    const only = q.status ? `AND ${STATUS} = ${add(q.status)}` : '';
    const data: any[] = await this.db.query(`SELECT ${ROW} ${from} ${only} ORDER BY r.day DESC, r.leaves_at DESC, r.number DESC LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`, params);
    return { data: data.map((r) => shown(r, sees)), counts, total, page: q.page, limit: q.limit };
  }

  /** Shipments that haven't left and could go on a route, what is due first on top; and the warehouses it can start at. */
  async waiting(tenantId: string, q: WaitingQuery, scope: BranchScope) {
    const data: Cargo[] = await this.db.query(
      `SELECT ${CARGO} ${CARGO_FROM}
        WHERE s.tenant_id = $1 AND s.status::text = ANY($2) AND coalesce(s.provision::text, '') <> 'external' AND (s.route_id IS NULL OR s.route_id = $3)
          AND ($4::uuid[] IS NULL OR s.branch_id = ANY($4)) AND ($5::uuid IS NULL OR s.branch_id = $5 OR s.route_id = $3)
        ORDER BY s.route_id NULLS LAST, s.expected_delivery_to NULLS LAST, s.number LIMIT ${MOST_WAITING}`,
      [tenantId, WAITING, q.routeId ?? null, scope === 'all' ? null : scope, q.branchId ?? null],
    );
    // Whoever plans routes chooses where they start, also without the right to open the warehouses themselves.
    const starts: { id: string; name: string; onMap: boolean }[] = await this.db.query(
      `SELECT id, name, latitude IS NOT NULL AND longitude IS NOT NULL AS "onMap" FROM locations WHERE tenant_id = $1 AND status = 'active' AND ($2::uuid[] IS NULL OR branch_id = ANY($2)) AND ($3::uuid IS NULL OR branch_id = $3) ORDER BY name`,
      [tenantId, scope === 'all' ? null : scope, q.branchId ?? null]);
    return { data, most: MOST_WAITING, starts };
  }

  async get(tenantId: string, id: string, scope: BranchScope, sees: Sees) {
    const [r] = await this.db.query(
      `SELECT ${ROW}, r.start_location_id AS "startLocationId", l.latitude::float8 AS "startLat", l.longitude::float8 AS "startLng", r.comes_back AS "comesBack", r.stop_minutes AS "stopMinutes", r.own_order AS "ownOrder", r.stops, r.path, r.note, r.created_at AS "createdAt", p.last_at AS "lastAt",
              coalesce((SELECT full_name FROM users WHERE id = r.created_by AND tenant_id = $1), (SELECT full_name FROM platform_admins WHERE id = r.created_by)) AS "plannedBy"
         FROM routes r ${DRIVER_AND_VEHICLE} LEFT JOIN locations l ON l.id = r.start_location_id ${PROGRESS} WHERE r.tenant_id = $1 AND r.id = $2 AND ($3::uuid[] IS NULL OR r.branch_id = ANY($3))`,
      [tenantId, id, scope === 'all' ? null : scope],
    );
    if (!r) throw RouteErrors.notFound();
    const cargo: Cargo[] = await this.db.query(`SELECT ${CARGO} ${CARGO_FROM} WHERE s.tenant_id = $1 AND s.route_id = $2`, [tenantId, id]);
    const [vehicle, [driven], costs, [seen]] = await Promise.all([
      this.db.query('SELECT capacity::float8 AS capacity, capacity_unit AS unit FROM vehicles WHERE tenant_id = $1 AND id = $2', [tenantId, r.vehicleId]).then((x: any[]) => x[0]),
      this.db.query('SELECT sum(km)::float8 AS km, count(km)::int AS seen FROM trip_facts WHERE tenant_id = $1 AND shipment_id = ANY($2::uuid[])', [tenantId, cargo.map((c) => c.id)]),
      sees.costs ? this.costs(tenantId, r.vehicleId, r.km, cargo.map((c) => c.id)) : null,
      r.status === 'on_road' ? this.db.query(
        `SELECT latitude::float8 AS lat, longitude::float8 AS lng, heading, seen_at AS "seenAt" FROM vehicle_positions WHERE tenant_id = $1 AND (vehicle_id = $2 OR shipment_id = ANY($3::uuid[])) AND seen_at >= $4 ORDER BY seen_at DESC LIMIT 1`,
        [tenantId, r.vehicleId, cargo.map((c) => c.id), r.leftAt]) : [],
    ]);
    const stops = (r.stops as RouteStop[]).filter((s) => cargo.some((c) => c.id === s.shipmentId)).map((s) => ({ ...s, ...words(s, cargo.find((c) => c.id === s.shipmentId)!) }));
    return { ...shown(r, sees), position: seen ?? null, stops, load: loadOf(stops, cargo, vehicle), actual: { km: driven.seen ? driven.km : null, minutes: r.leftAt && r.status === 'done' && r.lastAt ? Math.round((+r.lastAt - +r.leftAt) / 60_000) : null }, costs };
  }

  /** What this vehicle's own past says a kilometre costs. Too few trips: no figure, rather than a made-up one. */
  private async costs(tenantId: string, vehicleId: string, km: number, ids: string[]) {
    const [[past], [spent]] = await Promise.all([
      this.db.query(
        `SELECT count(*)::int AS trips, sum(f.km)::float8 AS km, sum(c.amount)::float8 AS amount FROM trip_facts f JOIN (SELECT shipment_id, sum(amount) AS amount FROM delivery_costs WHERE tenant_id = $1 GROUP BY 1) c ON c.shipment_id = f.shipment_id
          WHERE f.tenant_id = $1 AND f.vehicle_id = $2 AND f.km > 0 AND f.day > current_date - 180`, [tenantId, vehicleId]),
      this.db.query('SELECT coalesce(sum(amount), 0)::float8 AS amount FROM delivery_costs WHERE tenant_id = $1 AND shipment_id = ANY($2::uuid[])', [tenantId, ids]),
    ]);
    const perKm = past.trips >= 5 && past.km >= 50 ? past.amount / past.km : null;
    return { trips: past.trips, perKm: perKm && Math.round(perKm * 100) / 100, expected: perKm && Math.round(perKm * km), spent: spent.amount };
  }

  // ================================================================ planning

  /** The order, the times, the load and what to look out for. Saves nothing. */
  async preview(tenantId: string, dto: PreviewRouteDto, scope: BranchScope, sees: Sees) {
    const { today } = await this.clock(tenantId);
    if (dto.day < today) throw RouteErrors.inPast();
    const [cargo, start, vehicle] = await Promise.all([
      this.cargo(this.db.manager, tenantId, dto.shipmentIds, scope, dto.routeId),
      this.start(tenantId, dto.startLocationId, scope),
      dto.vehicleId ? this.vehicles.get(tenantId, dto.vehicleId) : null,
    ]);
    const plan = await this.plan(tenantId, dto, cargo, start, vehicle?.type ?? null);
    const others: { number: string }[] = dto.vehicleId ? await this.db.query(
      `SELECT r.number FROM routes r ${PROGRESS} WHERE r.tenant_id = $1 AND r.day = $2 AND r.vehicle_id = $3 AND r.id IS DISTINCT FROM $4 AND ${STATUS} IN ('planned','on_road')`, [tenantId, dto.day, dto.vehicleId, dto.routeId ?? null]) : [];
    const stops = plan.stops.map((s) => ({ ...s, ...words(s, cargo.find((c) => c.id === s.shipmentId)!) }));
    return {
      ...plan, stops, start, load: loadOf(stops, cargo, vehicle && { capacity: vehicle.capacity, unit: vehicle.capacityUnit }), otherRoutes: others.map((o) => o.number),
      late: cargo.filter((c) => c.dueBy && c.dueBy < dto.day).map((c) => ({ number: c.number, dueBy: c.dueBy })),
      costs: sees.costs && dto.vehicleId ? await this.costs(tenantId, dto.vehicleId, plan.km, []) : null,
    };
  }

  private async plan(tenantId: string, dto: PlanRouteDto, cargo: Cargo[], start: Start, vehicleType: string | null) {
    const [{ at }]: { at: Date }[] = await this.db.query(`SELECT ($1::date + $2::time) AT TIME ZONE timezone AS at FROM organisation_settings WHERE tenant_id = $3`, [dto.day, dto.time, tenantId]);
    const all = cargo.flatMap((c) => placesOf(c, start));
    const known = all.filter((p): p is Place => p.lat !== null && p.lng !== null);
    const from: Point = [start.lat, start.lng], end = dto.comesBack === false ? null : from;
    const speeds = await this.speeds(tenantId, [from, ...known.map((p): Point => [p.lat, p.lng])], dto.day, dto.time);

    const best = bestOrder(from, known, end, speeds).map((i) => known[i]);
    const key = (p: { shipmentId: string; kind: string }) => p.kind + p.shipmentId;
    let order = [...all.filter((p) => p.lat === null && p.kind === 'pickup'), ...best, ...all.filter((p) => p.lat === null && p.kind === 'drop')];
    if (dto.order) {
      const asked = dto.order.map((o) => all.find((p) => key(p) === key(o)));
      const early = asked.some((p, n) => p?.kind === 'drop' && asked.findIndex((x) => x?.kind === 'pickup' && x.shipmentId === p.shipmentId) > n);
      if (asked.length !== all.length || asked.some((p) => !p) || new Set(asked).size !== all.length || early) throw RouteErrors.wrongOrder();
      order = asked as typeof all;
    }
    const sum = (places: Place[]) => {
      const way = [from, ...places.map((p): Point => [p.lat, p.lng]), ...(end ? [end] : [])];
      return way.slice(1).map((p, n) => leg(way[n], p, speeds));
    };
    const total = (legs: { km: number; minutes: number }[]) => ({ km: legs.reduce((t, l) => t + l.km, 0), minutes: legs.reduce((t, l) => t + l.minutes, 0) });

    const mapped = order.filter((p): p is Place => p.lat !== null && p.lng !== null);
    const sums = sum(mapped);
    // What the order is worth: against going in the order the shipments were made, or what an own order takes longer than the best.
    const mine = total(sums), other = total(sum(dto.order ? best : known));
    const difference = { km: Math.round(Math.abs(mine.km - other.km) * 10) / 10, minutes: Math.round(Math.abs(mine.minutes - other.minutes)) };

    const way = mapped.length ? await this.traffic.along([from, ...mapped.map((p): Point => [p.lat, p.lng]), ...(end ? [end] : [])], vehicleType, at) : null;
    const legs = way?.legs ?? sums.map((l) => ({ ...l, trafficMinutes: 0 }));
    const learned = mine.km > 0 && sums.reduce((t, l) => t + l.known * l.km, 0) / mine.km >= 0.5;
    const all_ = total(legs);
    let clock = +at, n = 0, stood = false;
    const stops: RouteStop[] = order.map((p) => {
      const base = { shipmentId: p.shipmentId, kind: p.kind };
      if (p.lat === null || p.lng === null) return { ...base, lat: null, lng: null, km: null, minutes: null, arrivesAt: null };
      const l = legs[n++];
      // Two shipments for the same door are one stop.
      const same = stood && l.km < SAME_KM;
      clock += l.minutes * 60_000 + (stood && !same ? dto.stopMinutes ?? 15 : 0) * 60_000;
      stood = true;
      return { ...base, lat: p.lat, lng: p.lng, km: Math.round(l.km * 10) / 10, minutes: Math.round(l.minutes), arrivesAt: new Date(clock).toISOString() };
    });
    const last = end ? legs[legs.length - 1] : null;
    const backAt = end && mapped.length ? new Date(clock + (last!.minutes + (dto.stopMinutes ?? 15)) * 60_000) : null;
    return {
      leavesAt: at, stops, ownOrder: !!dto.order, km: Math.round(all_.km * 10) / 10, minutes: Math.round(all_.minutes), trafficMinutes: legs.reduce((t, l) => t + l.trafficMinutes, 0), backAt,
      source: way ? 'traffic' as const : learned ? 'learned' as const : 'guess' as const, path: way?.path ?? null, difference,
    };
  }

  /** How fast the business's own vehicles drove around here, at about this time of the day (weekdays and weekends apart). */
  private async speeds(tenantId: string, places: Point[], day: string, time: string): Promise<Speeds> {
    const lats = places.map((p) => p[0]), lngs = places.map((p) => p[1]);
    const rows: { lat: number; lng: number; kmh: number }[] = await this.db.query(
      `SELECT lat, lng, (sum(km) / sum(minutes) * 60)::float8 AS kmh FROM road_speeds
        WHERE tenant_id = $1 AND lat BETWEEN $2 AND $3 AND lng BETWEEN $4 AND $5 AND month > current_date - 400 AND abs(hour - $6::int) <= 1 AND (weekday > 5) = (extract(isodow FROM $7::date) > 5)
        GROUP BY 1, 2 HAVING sum(passes) >= 3 AND sum(minutes) > 0 AND sum(km) > 0`,
      [tenantId, Math.floor(Math.min(...lats) * 100) - 1, Math.floor(Math.max(...lats) * 100) + 1, Math.floor(Math.min(...lngs) * 100) - 1, Math.floor(Math.max(...lngs) * 100) + 1, Number(time.slice(0, 2)), day],
    );
    return new Map(rows.map((r) => [`${r.lat}|${r.lng}`, Math.min(110, Math.max(3, r.kmh))]));
  }

  private async start(tenantId: string, id: string, scope: BranchScope): Promise<Start> {
    const l = await this.locations.assertActiveLocation(tenantId, id, scope);
    if (l.latitude == null || l.longitude == null) throw RouteErrors.startNotOnMap(l.name);
    return { id: l.id, name: l.name, branchId: l.branchId, lat: Number(l.latitude), lng: Number(l.longitude) };
  }

  /** The shipments, in the order they were made, each one free to go on this route. */
  private async cargo(m: EntityManager, tenantId: string, ids: string[], scope: BranchScope, routeId?: string): Promise<Cargo[]> {
    if (!ids.length) throw RouteErrors.noShipments();
    const cargo: Cargo[] = await m.query(`SELECT ${CARGO} ${CARGO_FROM} WHERE s.tenant_id = $1 AND s.id = ANY($2::uuid[]) AND ($3::uuid[] IS NULL OR s.branch_id = ANY($3)) ORDER BY s.created_at, s.number`, [tenantId, ids, scope === 'all' ? null : scope]);
    if (cargo.length !== ids.length) throw RouteErrors.shipmentNotFound();
    for (const c of cargo) {
      if (!WAITING.includes(c.status)) throw RouteErrors.notWaiting(c.number);
      if (c.provision === 'external') throw RouteErrors.external(c.number);
      if (c.routeId && c.routeId !== routeId) throw RouteErrors.onOther(c.number, (await m.query('SELECT number FROM routes WHERE id = $1 AND tenant_id = $2', [c.routeId, tenantId]))[0]?.number ?? 'another route');
    }
    return cargo;
  }

  async create(user: AuthUser, dto: SaveRouteDto, scope: BranchScope) {
    const id = await this.save(user, dto, scope);
    await this.record(user, 'route.planned', id);
    return { id };
  }

  async change(user: AuthUser, id: string, dto: SaveRouteDto, scope: BranchScope) {
    await this.db.transaction((m) => this.open(m, user.tenantId, id, scope));
    await this.save(user, dto, scope, id);
    await this.record(user, 'route.changed', id);
    return { id };
  }

  private async save(user: AuthUser, dto: SaveRouteDto, scope: BranchScope, id?: string) {
    const { tenantId } = user;
    const { today } = await this.clock(tenantId);
    if (dto.day < today) throw RouteErrors.inPast();
    const start = await this.start(tenantId, dto.startLocationId, scope);
    const vehicle = await this.vehicles.get(tenantId, dto.vehicleId);
    // Asked outside the transaction: TomTom may take a while.
    const plan = await this.plan(tenantId, dto, await this.cargo(this.db.manager, tenantId, dto.shipmentIds, scope, id), start, vehicle.type);
    const { difference: _, ...planned } = plan;
    return this.db.transaction(async (m) => {
      const was = id ? await this.open(m, tenantId, id, scope) : null;
      await this.lock(m, tenantId, [...dto.shipmentIds, ...(was?.aboard.map((s) => s.id) ?? [])]);
      await this.cargo(m, tenantId, dto.shipmentIds, scope, id);
      const route = await m.save(Route, m.create(Route, {
        ...(was?.route ?? { tenantId, number: await this.sequences.next(tenantId, 'RTE', m), createdBy: user.userId }),
        ...planned, branchId: start.branchId, day: dto.day, startLocationId: start.id, comesBack: dto.comesBack !== false, stopMinutes: dto.stopMinutes ?? 15, driverId: dto.driverId, vehicleId: dto.vehicleId, note: dto.note || null,
      }));
      for (const s of was?.aboard ?? []) if (!dto.shipmentIds.includes(s.id)) await this.shipments.takeOffRoute(m, user, s, `Taken off ${route.number}`);
      const drops = plan.stops.filter((s) => s.kind === 'drop').map((s) => s.shipmentId);
      const chosen = await m.findBy(Shipment, dto.shipmentIds.map((x) => ({ id: x, tenantId })));
      for (const [n, sid] of drops.entries()) {
        const s = chosen.find((x) => x.id === sid)!;
        const same = s.routeId === route.id && s.driverId === dto.driverId && s.vehicleId === dto.vehicleId && was?.route.day === dto.day;
        Object.assign(s, { routeId: route.id, routeStop: n + 1, plannedDispatchAt: plan.leavesAt });
        if (same) await m.save(s);
        else await this.shipments.assignIn(m, user, s, { provision: Provision.INTERNAL, driverId: dto.driverId, vehicleId: dto.vehicleId }, dto.day);
      }
      return route.id;
    });
  }

  /** The route, held until this is over, with what is on it. Refused once something has left. */
  private async open(m: EntityManager, tenantId: string, id: string, scope: BranchScope) {
    const route = await m.findOne(Route, { where: { id, tenantId }, lock: { mode: 'pessimistic_write' } });
    if (!route || (scope !== 'all' && !scope.includes(route.branchId))) throw RouteErrors.notFound();
    const aboard = await m.find(Shipment, { where: { tenantId, routeId: id }, order: { routeStop: 'ASC' } });
    if (route.cancelledAt || !aboard.length || aboard.some((s) => !WAITING.includes(s.status))) throw RouteErrors.left(route.number);
    return { route, aboard };
  }

  /** Always in the same order, so two people planning at once wait for each other instead of blocking each other. */
  private lock(m: EntityManager, tenantId: string, ids: string[]) {
    return m.query('SELECT id FROM shipments WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE', [tenantId, [...new Set(ids)]]);
  }

  async cancel(user: AuthUser, id: string, scope: BranchScope) {
    await this.db.transaction(async (m) => {
      const { route, aboard } = await this.open(m, user.tenantId, id, scope);
      await this.lock(m, user.tenantId, aboard.map((s) => s.id));
      for (const s of await m.find(Shipment, { where: { tenantId: user.tenantId, routeId: id } })) {
        if (!WAITING.includes(s.status)) throw RouteErrors.left(route.number);
        await this.shipments.takeOffRoute(m, user, s, `${route.number} was cancelled`);
      }
      await m.update(Route, id, { cancelledAt: new Date() });
    });
    await this.record(user, 'route.cancelled', id);
    return { id };
  }

  /** The vehicle leaves with everything on it. */
  async dispatch(user: AuthUser, id: string, scope: BranchScope) {
    const { today } = await this.clock(user.tenantId);
    await this.settings.assertNoCheckRequired(user.tenantId, 'checkShipmentLoading');
    await this.db.transaction(async (m) => {
      const { route, aboard } = await this.open(m, user.tenantId, id, scope);
      if (route.day !== today) throw RouteErrors.notToday(route.number, route.day);
      if (aboard.some((s) => s.transferId)) await this.settings.assertNoCheckRequired(user.tenantId, 'checkTransferDispatch');
      await this.lock(m, user.tenantId, aboard.map((s) => s.id));
      for (const s of aboard) await this.shipments.dispatchIn(m, user, s.id, undefined, scope);
    });
    await this.record(user, 'route.sent', id);
    return { id };
  }

  private async record(user: AuthUser, action: string, id: string) {
    const [{ number }] = await this.db.query('SELECT number FROM routes WHERE id = $1 AND tenant_id = $2', [id, user.tenantId]);
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'route', entityId: id, details: { number } });
  }
}

/** Where a shipment has to be fetched (when that isn't where the route starts) and dropped. */
function placesOf(c: Cargo, start: Start): { shipmentId: string; kind: 'pickup' | 'drop'; lat: number | null; lng: number | null }[] {
  const at = (lat: unknown, lng: unknown) => (lat == null || lng == null ? { lat: null, lng: null } : { lat: Number(lat), lng: Number(lng) });
  const drop = { shipmentId: c.id, kind: 'drop' as const, ...at(c.lat, c.lng) };
  if (c.sourceType === 'direct') return c.pickup ? [{ shipmentId: c.id, kind: 'pickup', ...at(c.pickup.latitude, c.pickup.longitude) }, drop] : [drop];
  return c.originId && c.originId !== start.id ? [{ shipmentId: c.id, kind: 'pickup', ...at(c.originLat, c.originLng) }, drop] : [drop];
}

/** Names only for people who may see those records. */
const shown = (r: any, sees: Sees) => ({ ...r, ...(!sees.drivers && { driverId: null, driver: null }), ...(!sees.vehicles && { vehicleId: null, vehicle: null }) });

function words(s: { kind: string }, c: Cargo) {
  const place = s.kind === 'drop' ? c.address : c.sourceType === 'direct' ? [c.pickup?.line1, c.pickup?.city].filter(Boolean).join(', ') : c.origin;
  return { number: c.number, status: c.status, receiver: c.receiver, address: place || null, dueBy: c.dueBy, expectedAt: c.expectedAt, deliveredAt: c.deliveredAt, items: c.items ?? [], kg: c.kg };
}

/** The most that is on the vehicle at any moment, against what it may carry (when its capacity is a weight or a volume). */
export function loadOf(stops: { shipmentId: string; kind: string }[], cargo: Cargo[], vehicle: { capacity: number | null; unit: string | null } | null | undefined) {
  const unit = (vehicle?.unit ?? '').trim().toLowerCase();
  const by = /^(t|tons?|tonnes?)$/.test(unit) ? 1000 : /^(kgs?|kilos?|kilograms?)$/.test(unit) ? 1 : null;
  const volume = /^(m3|m³|cbm|cubic met(er|re)s?)$/.test(unit);
  const most = (of: (c: Cargo) => number) => {
    const later = new Set(stops.filter((s) => s.kind === 'pickup').map((s) => s.shipmentId));
    let on = cargo.filter((c) => !later.has(c.id)).reduce((t, c) => t + of(c), 0), top = on;
    for (const s of stops) {
      on += (s.kind === 'pickup' ? 1 : -1) * of(cargo.find((c) => c.id === s.shipmentId)!);
      top = Math.max(top, on);
    }
    return Math.round(top * 100) / 100;
  };
  const load = volume ? most((c) => c.m3) : most((c) => c.kg);
  const capacity = vehicle?.capacity && (volume || by) ? vehicle.capacity * (by ?? 1) : null;
  return { unit: volume ? 'm³' : 'kg', load, capacity, over: capacity !== null && load > capacity, unknown: cargo.reduce((t, c) => t + (volume ? c.unmeasured : c.unweighed), 0) };
}
