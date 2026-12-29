/**
 * RoutesService: one vehicle, one day, many deliveries in the order that takes the least time.
 *
 *  - The order and every number come from sums (planner.ts), roads and traffic from TomTom when there is a key,
 *    otherwise from the distance. `source` always says which.
 *  - Planning gives all the shipments to the driver and vehicle at once. Nothing leaves until somebody sends it out; then all of it does, or nothing.
 *  - How far along a route is comes from its shipments. Once one has left, the route can't be changed.
 *  - Too late or a crew with another route that day is said, not refused: the person planning knows more than Atlas.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { todayIn } from '../billing/days';
import { Provision, Shipment } from '../shipments/shipment.entity';
import { pastDrops, timesNear } from '../shipments/riders.service';
import { ShipmentsService } from '../shipments/shipments.service';
import { Point, TrafficService } from '../tracking/traffic.service';
import { VehiclesService } from '../vehicles/vehicles.service';
import { bestOrder, leg, Place } from './planner';
import { Route, RouteStop } from './route.entity';
import { ListRoutesQuery, PlanRouteDto, PreviewRouteDto, SaveRouteDto, SuggestRoutesDto, WaitingQuery } from './routes.dto';
import { RouteErrors } from './routes.errors';
import { groupLoads, Load } from './suggest';

const WAITING = ['draft', 'assigned', 'ready'];
/** Stops closer together than this are one stop. */
const SAME_KM = 0.05;
const MOST_WAITING = 200;
const MOST_CREWS = 60;
const MOST_STOPS = 25;
const DRIVER_AND_VEHICLE = `LEFT JOIN drivers d ON d.id = r.driver_id AND d.tenant_id = r.tenant_id LEFT JOIN vehicles v ON v.id = r.vehicle_id AND v.tenant_id = r.tenant_id`;
const PROGRESS = `LEFT JOIN LATERAL (SELECT count(*)::int AS shipments, count(*) FILTER (WHERE s.status = 'delivered')::int AS delivered, count(*) FILTER (WHERE s.status = 'delivery_failed')::int AS failed,
    count(*) FILTER (WHERE s.status IN ('delivered','returned'))::int AS finished, min(s.dispatched_at) AS left_at, max(s.delivered_at) AS last_at FROM shipments s WHERE s.route_id = r.id AND s.tenant_id = r.tenant_id) p ON true`;
const STATUS = `CASE WHEN r.cancelled_at IS NOT NULL OR p.shipments = 0 THEN 'cancelled' WHEN p.finished = p.shipments THEN 'done' WHEN p.left_at IS NOT NULL THEN 'on_road' ELSE 'planned' END`;
const ROW = `r.id, r.number, r.day::text AS day, r.leaves_at AS "leavesAt", r.back_at AS "backAt", r.branch_id AS "branchId", r.km::float8 AS km, r.minutes, r.traffic_minutes AS "trafficMinutes", r.source,
  r.suggested, r.driver_id AS "driverId", d.full_name AS driver, r.vehicle_id AS "vehicleId", v.registration_number AS vehicle, v.type AS "vehicleType", b.name AS "start", p.shipments, p.delivered, p.failed, p.finished, p.left_at AS "leftAt", ${STATUS} AS status`;
/** What a stop shows, for the form and the page. */
const CARGO = `s.id, s.number, s.status::text AS status, s.provision::text AS provision, s.branch_id AS "branchId", s.route_id AS "routeId", s.expected_delivery_to::text AS "dueBy", s.driver_id AS "driverId",
  s.dispatched_at AS "dispatchedAt", (SELECT a.arrives_at FROM shipment_arrivals a WHERE a.shipment_id = s.id AND a.checked_at > now() - interval '20 minutes' AND s.status IN ('dispatched','in_transit')) AS "expectedAt", s.delivered_at AS "deliveredAt", s.pickup_address AS pickup,
  coalesce(s.receiver_name, s.number) AS receiver, (s.destination_address->>'latitude')::float8 AS lat, (s.destination_address->>'longitude')::float8 AS lng,
  nullif(concat_ws(', ', s.destination_address->>'line1', s.destination_address->>'city'), '') AS address, g.items`;
const CARGO_FROM = `FROM shipments s LEFT JOIN LATERAL (SELECT json_agg(json_build_object('name', x.description, 'quantity', coalesce(x.quantity_loaded, x.quantity_planned)::float8) ORDER BY x.line_number) AS items FROM shipment_lines x WHERE x.shipment_id = s.id) g ON true`;

export interface Cargo {
  id: string; number: string; status: string; provision: string | null; branchId: string; routeId: string | null; dueBy: string | null; driverId: string | null;
  dispatchedAt: Date | null; expectedAt: Date | null; deliveredAt: Date | null; pickup: { line1?: string; city?: string; latitude?: number; longitude?: number } | null;
  receiver: string; lat: number | null; lng: number | null; address: string | null; items: { name: string; quantity: number }[] | null;
}
/** What the person asking may see besides shipments. */
export interface Sees { drivers: boolean; vehicles: boolean }
export interface Start { id: string; name: string; lat: number; lng: number }

@Injectable()
export class RoutesService {
  constructor(
    private readonly db: DataSource,
    private readonly shipments: ShipmentsService,
    private readonly vehicles: VehiclesService,
    private readonly traffic: TrafficService,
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
    const from = `FROM routes r ${DRIVER_AND_VEHICLE} JOIN branches b ON b.id = r.branch_id AND b.tenant_id = r.tenant_id ${PROGRESS} WHERE ${where.join(' AND ')}`;
    const counted: { status: string; n: number }[] = await this.db.query(`SELECT ${STATUS} AS status, count(*)::int AS n ${from} GROUP BY 1`, params);
    const counts = Object.fromEntries(['planned', 'on_road', 'done', 'cancelled'].map((s) => [s, counted.find((c) => c.status === s)?.n ?? 0]));
    const total = q.status ? counts[q.status] : counted.reduce((t, c) => t + c.n, 0);
    const only = q.status ? `AND ${STATUS} = ${add(q.status)}` : '';
    const data: any[] = await this.db.query(`SELECT ${ROW} ${from} ${only} ORDER BY r.day DESC, r.leaves_at DESC, r.number DESC LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`, params);
    return { data: data.map((r) => shown(r, sees)), counts, total, page: q.page, limit: q.limit };
  }

  /** Shipments that haven't left and could go on a route, what is due first on top; and the offices it can start at. */
  async waiting(tenantId: string, q: WaitingQuery, scope: BranchScope) {
    const data: Cargo[] = await this.db.query(
      `SELECT ${CARGO} ${CARGO_FROM}
        WHERE s.tenant_id = $1 AND s.status::text = ANY($2) AND coalesce(s.provision::text, '') <> 'external' AND (s.route_id IS NULL OR s.route_id = $3)
          AND ($4::uuid[] IS NULL OR s.branch_id = ANY($4)) AND ($5::uuid IS NULL OR s.branch_id = $5 OR s.route_id = $3)
        ORDER BY s.route_id NULLS LAST, s.expected_delivery_to NULLS LAST, s.number LIMIT ${MOST_WAITING}`,
      [tenantId, WAITING, q.routeId ?? null, scope === 'all' ? null : scope, q.branchId ?? null],
    );
    // Whoever plans routes chooses where they start, also without the right to see the branches themselves.
    const starts: { id: string; name: string; onMap: boolean }[] = await this.db.query(
      `SELECT id, name, address->>'latitude' IS NOT NULL AND address->>'longitude' IS NOT NULL AS "onMap" FROM branches WHERE tenant_id = $1 AND status = 'active' AND ($2::uuid[] IS NULL OR id = ANY($2)) AND ($3::uuid IS NULL OR id = $3) ORDER BY name`,
      [tenantId, scope === 'all' ? null : scope, q.branchId ?? null]);
    return { data, most: MOST_WAITING, starts };
  }

  async get(tenantId: string, id: string, scope: BranchScope, sees: Sees) {
    const [r] = await this.db.query(
      `SELECT ${ROW}, (b.address->>'latitude')::float8 AS "startLat", (b.address->>'longitude')::float8 AS "startLng", r.comes_back AS "comesBack", r.stop_minutes AS "stopMinutes", r.own_order AS "ownOrder", r.stops, r.path, r.note, r.created_at AS "createdAt", p.last_at AS "lastAt",
              coalesce((SELECT full_name FROM users WHERE id = r.created_by AND tenant_id = $1), (SELECT full_name FROM platform_admins WHERE id = r.created_by)) AS "plannedBy"
         FROM routes r ${DRIVER_AND_VEHICLE} JOIN branches b ON b.id = r.branch_id AND b.tenant_id = r.tenant_id ${PROGRESS} WHERE r.tenant_id = $1 AND r.id = $2 AND ($3::uuid[] IS NULL OR r.branch_id = ANY($3))`,
      [tenantId, id, scope === 'all' ? null : scope],
    );
    if (!r) throw RouteErrors.notFound();
    const cargo: Cargo[] = await this.db.query(`SELECT ${CARGO} ${CARGO_FROM} WHERE s.tenant_id = $1 AND s.route_id = $2`, [tenantId, id]);
    const [seen] = r.status === 'on_road' ? await this.db.query(
        `SELECT latitude::float8 AS lat, longitude::float8 AS lng, heading, seen_at AS "seenAt" FROM vehicle_positions WHERE tenant_id = $1 AND (vehicle_id = $2 OR shipment_id = ANY($3::uuid[])) AND seen_at >= $4 ORDER BY seen_at DESC LIMIT 1`,
        [tenantId, r.vehicleId, cargo.map((c) => c.id), r.leftAt]) : [];
    const stops = (r.stops as RouteStop[]).filter((s) => cargo.some((c) => c.id === s.shipmentId)).map((s) => ({ ...s, ...words(s, cargo.find((c) => c.id === s.shipmentId)!) }));
    return { ...shown(r, sees), position: seen ?? null, stops, actual: { minutes: r.leftAt && r.status === 'done' && r.lastAt ? Math.round((+r.lastAt - +r.leftAt) / 60_000) : null } };
  }

  // ================================================================ planning

  /** The order, the times and what to look out for. Saves nothing. */
  async preview(tenantId: string, dto: PreviewRouteDto, scope: BranchScope) {
    const { today } = await this.clock(tenantId);
    if (dto.day < today) throw RouteErrors.inPast();
    // First, so that the same mistake always gets the same answer.
    const cargo = await this.cargo(this.db.manager, tenantId, dto.shipmentIds, scope, dto.routeId);
    const [start, vehicle] = await Promise.all([
      this.start(tenantId, dto.branchId, scope),
      dto.vehicleId ? this.vehicles.get(tenantId, dto.vehicleId) : null,
    ]);
    const plan = await this.plan(tenantId, dto, cargo, start, vehicle?.type ?? null);
    const others: { number: string }[] = dto.vehicleId ? await this.db.query(
      `SELECT r.number FROM routes r ${PROGRESS} WHERE r.tenant_id = $1 AND r.day = $2 AND r.vehicle_id = $3 AND r.id IS DISTINCT FROM $4 AND ${STATUS} IN ('planned','on_road')`, [tenantId, dto.day, dto.vehicleId, dto.routeId ?? null]) : [];
    const stops = plan.stops.map((s) => ({ ...s, ...words(s, cargo.find((c) => c.id === s.shipmentId)!) }));
    return {
      ...plan, stops, start, otherRoutes: others.map((o) => o.number),
      late: cargo.filter((c) => c.dueBy && c.dueBy < dto.day).map((c) => ({ number: c.number, dueBy: c.dueBy })),
    };
  }

  /**
   * Which waiting deliveries to put together for a day, and which rider takes them. Every suggestion says why, and what isn't in one says why not.
   * Saves nothing: each becomes a route only when a person accepts it, and then all the usual checks count. TomTom is asked then too, not for every suggestion.
   */
  async suggest(tenantId: string, dto: SuggestRoutesDto, scope: BranchScope, sees: Sees) {
    const { today } = await this.clock(tenantId);
    if (dto.day < today) throw RouteErrors.inPast();
    const start = await this.start(tenantId, dto.branchId, scope), stopMinutes = dto.stopMinutes ?? 15, hours = dto.hours ?? 8;
    const [{ data: waiting }, crews] = await Promise.all([this.waiting(tenantId, { branchId: start.id }, scope), this.freeCrews(tenantId, start.id, dto.day, dto.day > today)]);

    const left: { id: string; number: string; receiver: string; dueBy: string | null; why: string }[] = [];
    const leave = (c: Cargo, why: string) => { left.push({ id: c.id, number: c.number, receiver: c.receiver, dueBy: c.dueBy, why }); return false; };
    const cargo = waiting.filter((c) => {
      if (c.routeId) return false;
      if (c.driverId) return leave(c, 'Already given to a rider.');
      if (c.dueBy && c.dueBy > dto.day) return leave(c, 'Due on a later day.');
      if (placesOf(c).some((p) => p.lat === null)) return leave(c, 'Its address is not on the map yet.');
      return true;
    });
    const loads = cargo.map((c): Load => {
      const places = placesOf(c), at = (p: (typeof places)[0]): Point => [p.lat!, p.lng!];
      return { id: c.id, from: at(places[0]), to: at(places[places.length - 1]), stops: places.length, dueBy: c.dueBy };
    });
    const home: Point = [start.lat, start.lng];
    const trips = groupLoads(home, loads, crews.list.length, { minutes: hours * 60, stopMinutes, mostStops: MOST_STOPS });

    const num = (n: number) => new Intl.NumberFormat('en-NG', { maximumFractionDigits: 1 }).format(n);
    const taken = trips.filter((t) => t.taken), chosen = this.whoTakes(taken.map((t) => loads.filter((l) => t.loads.includes(l.id)).map((l) => l.to)), crews.list, await pastDrops(this.db, tenantId, crews.list.map((c) => c.driver.id)));
    const routes = await Promise.all(taken.map(async (t, n) => {
      const { driver, vehicle, own, knows } = chosen[n], on = cargo.filter((c) => t.loads.includes(c.id));
      const plan = await this.plan(tenantId, { day: dto.day, time: dto.time, branchId: start.id, stopMinutes, shipmentIds: t.loads }, on, start, vehicle.type, false);
      // Each one taken there and back by itself.
      const alone = loads.filter((l) => t.loads.includes(l.id)).flatMap((l) => [leg(home, l.from), leg(l.from, l.to), leg(l.to, home)]);
      const apart = { km: alone.reduce((s, l) => s + l.km, 0), minutes: alone.reduce((s, l) => s + l.minutes, 0) };
      const overdue = on.filter((c) => c.dueBy && c.dueBy < dto.day).length;
      return {
        shipmentIds: t.loads, ...shown({ driverId: driver.id, driver: driver.name, vehicleId: vehicle.id, vehicle: vehicle.name }, sees), vehicleType: sees.vehicles ? vehicle.type : null,
        stops: plan.stops.map((s) => ({ ...s, ...words(s, on.find((c) => c.id === s.shipmentId)!) })), leavesAt: plan.leavesAt, backAt: plan.backAt, km: plan.km, minutes: plan.minutes, source: plan.source,
        why: [
          t.loads.length > 1 ? `${t.loads.length} deliveries in one trip of ${num(plan.km)} km. One by one they would take ${num(apart.km)} km.` : 'No other delivery is close enough to it to save driving.',
          ...(sees.drivers ? [own ? `${driver.name} is free that day and has this vehicle.` : `${driver.name} is free that day.`, ...(knows >= 3 ? [`${driver.name} delivered near these places ${knows} times in the last three months.`] : [])] : []),
          ...(overdue ? [`${overdue} of them should have been there already.`] : []),
        ],
        saves: { km: Math.max(0, Math.round(apart.km - plan.km)), minutes: Math.max(0, Math.round(apart.minutes - plan.minutes)) },
      };
    }));
    routes.sort((a, b) => b.shipmentIds.length - a.shipmentIds.length || b.saves.km - a.saves.km);
    for (const t of trips.filter((x) => !x.taken)) for (const id of t.loads) {
      leave(cargo.find((x) => x.id === id)!, !crews.vehicles ? 'No vehicle is free that day.' : !crews.drivers ? 'No rider is free that day.' : t.minutes > hours * 60 ? `Takes longer than ${hours} hours there and back.` : 'No rider and vehicle left for it.');
    }
    return { start, routes, left, free: { vehicles: crews.vehicles, drivers: crews.drivers }, saves: { km: routes.reduce((t, r) => t + r.saves.km, 0), minutes: routes.reduce((t, r) => t + r.saves.minutes, 0) } };
  }

  /** Who knows an area takes the trip there; their own vehicle counts too. The longest trip chooses first. */
  private whoTakes<C extends { driver: { id: string }; own: boolean }>(trips: Point[][], crews: C[], past: Map<string, Point[]>): (C & { knows: number })[] {
    const free = [...crews], chosen: (C & { knows: number })[] = [];
    for (const n of trips.map((_, i) => i).sort((a, b) => trips[b].length - trips[a].length || a - b)) {
      const best = free.map((c) => ({ ...c, knows: timesNear(past.get(c.driver.id), trips[n]) })).reduce((a, b) => (Math.min(b.knows, 10) + (b.own ? 3 : 0) > Math.min(a.knows, 10) + (a.own ? 3 : 0) ? b : a));
      chosen[n] = best;
      free.splice(free.findIndex((c) => c.driver.id === best.driver.id), 1);
    }
    return chosen;
  }

  /** Drivers of the branch who could take a route that day, each with a vehicle: their own first, else one nobody else has. The same rules as when somebody gives them a delivery. */
  private async freeCrews(tenantId: string, branchId: string, day: string, later: boolean) {
    const NOT_BUSY = (who: string) => `NOT EXISTS (SELECT 1 FROM shipments s LEFT JOIN routes r ON r.id = s.route_id WHERE s.tenant_id = $1 AND s.${who} = x.id AND s.status::text IN ('assigned','ready','dispatched','in_transit','delivery_failed') AND (s.route_id IS NULL OR r.day = $3::date))`;
    const [all, drivers]: [{ id: string; name: string; type: string; driverId: string | null }[], { id: string; name: string }[]] = await Promise.all([
      this.db.query(`SELECT x.id, x.registration_number AS name, x.type::text AS type, x.assigned_driver_id AS "driverId" FROM vehicles x WHERE x.tenant_id = $1 AND x.branch_id = $2 AND x.status = 'active' AND ${NOT_BUSY('vehicle_id')} ORDER BY x.registration_number LIMIT ${MOST_CREWS}`, [tenantId, branchId, day]),
      this.db.query(`SELECT x.id, x.full_name AS name FROM drivers x WHERE x.tenant_id = $1 AND x.branch_id = $2 AND x.status = 'active' AND (x.licence_expires_at IS NULL OR x.licence_expires_at >= $3::date) AND x.availability::text <> 'off_duty' AND ($4 OR x.availability::text <> 'on_trip') AND ${NOT_BUSY('driver_id')} ORDER BY x.full_name LIMIT ${MOST_CREWS}`, [tenantId, branchId, day, later]),
    ]);
    const ok = await Promise.all(all.map((v) => this.vehicles.assertAssignable(tenantId, v.id, day, later).then(() => true, () => false)));
    const vehicles = all.filter((_, i) => ok[i]);
    const own = drivers.flatMap((driver) => { const vehicle = vehicles.find((v) => v.driverId === driver.id); return vehicle ? [{ driver, vehicle, own: true }] : []; });
    const spare = vehicles.filter((v) => !v.driverId), without = drivers.filter((d) => !own.some((c) => c.driver.id === d.id));
    return { list: [...own, ...without.slice(0, spare.length).map((driver, i) => ({ driver, vehicle: spare[i], own: false }))], vehicles: vehicles.length, drivers: drivers.length };
  }

  private async plan(tenantId: string, dto: PlanRouteDto, cargo: Cargo[], start: Start, vehicleType: string | null, askTraffic = true) {
    const [{ at }]: { at: Date }[] = await this.db.query(`SELECT ($1::date + $2::time) AT TIME ZONE timezone AS at FROM organisation_settings WHERE tenant_id = $3`, [dto.day, dto.time, tenantId]);
    const all = cargo.flatMap((c) => placesOf(c));
    const known = all.filter((p): p is Place => p.lat !== null && p.lng !== null);
    const from: Point = [start.lat, start.lng], end = dto.comesBack === false ? null : from;

    const best = bestOrder(from, known, end).map((i) => known[i]);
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
      return way.slice(1).map((p, n) => leg(way[n], p));
    };
    const total = (legs: { km: number; minutes: number }[]) => ({ km: legs.reduce((t, l) => t + l.km, 0), minutes: legs.reduce((t, l) => t + l.minutes, 0) });

    const mapped = order.filter((p): p is Place => p.lat !== null && p.lng !== null);
    const sums = sum(mapped);
    // What the order is worth: against going in the order the shipments were made, or what an own order takes longer than the best.
    const mine = total(sums), other = total(sum(dto.order ? best : known));
    const difference = { km: Math.round(Math.abs(mine.km - other.km) * 10) / 10, minutes: Math.round(Math.abs(mine.minutes - other.minutes)) };

    const way = mapped.length && askTraffic ? await this.traffic.along([from, ...mapped.map((p): Point => [p.lat, p.lng]), ...(end ? [end] : [])], vehicleType, at) : null;
    const legs = way?.legs ?? sums.map((l) => ({ ...l, trafficMinutes: 0 }));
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
      source: way ? 'traffic' as const : 'guess' as const, path: way?.path ?? null, difference,
    };
  }

  /** A branch that works, with its place on the map. */
  private async start(tenantId: string, id: string, scope: BranchScope): Promise<Start> {
    const [b] = await this.db.query(`SELECT id, name, (address->>'latitude')::float8 AS lat, (address->>'longitude')::float8 AS lng FROM branches WHERE tenant_id = $1 AND id = $2 AND status = 'active' AND ($3::uuid[] IS NULL OR id = ANY($3))`, [tenantId, id, scope === 'all' ? null : scope]);
    if (!b) throw RouteErrors.branchNotFound();
    if (b.lat === null || b.lng === null) throw RouteErrors.startNotOnMap(b.name);
    return b;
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
    const start = await this.start(tenantId, dto.branchId, scope);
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
        ...planned, branchId: start.id, day: dto.day, comesBack: dto.comesBack !== false, stopMinutes: dto.stopMinutes ?? 15, driverId: dto.driverId, vehicleId: dto.vehicleId, note: dto.note || null, suggested: !id && !!dto.suggested,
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
    await this.db.transaction(async (m) => {
      const { route, aboard } = await this.open(m, user.tenantId, id, scope);
      if (route.day !== today) throw RouteErrors.notToday(route.number, route.day);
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

/** Where a delivery has to be fetched (when it isn't at the office yet) and dropped. */
function placesOf(c: Cargo): { shipmentId: string; kind: 'pickup' | 'drop'; lat: number | null; lng: number | null }[] {
  const at = (lat: unknown, lng: unknown) => (lat == null || lng == null ? { lat: null, lng: null } : { lat: Number(lat), lng: Number(lng) });
  const drop = { shipmentId: c.id, kind: 'drop' as const, ...at(c.lat, c.lng) };
  return c.pickup ? [{ shipmentId: c.id, kind: 'pickup', ...at(c.pickup.latitude, c.pickup.longitude) }, drop] : [drop];
}

/** Names only for people who may see those records. */
const shown = (r: any, sees: Sees) => ({ ...r, ...(!sees.drivers && { driverId: null, driver: null }), ...(!sees.vehicles && { vehicleId: null, vehicle: null }) });

function words(s: { kind: string }, c: Cargo) {
  const place = s.kind === 'drop' ? c.address : [c.pickup?.line1, c.pickup?.city].filter(Boolean).join(', ');
  return { number: c.number, status: c.status, receiver: c.receiver, address: place || null, dueBy: c.dueBy, expectedAt: c.expectedAt, deliveredAt: c.deliveredAt, items: c.items ?? [] };
}
