/**
 * PassengersService: buses that carry people. Plan a trip, sell its seats, board, leave, arrive.
 *
 * The driver's own page is driver-link.service.ts: it uses the same boarding, leaving and arriving as the office.
 *
 * Rules:
 *  - One person per seat; the database holds this, so two counters can sell at the same moment.
 *  - Nobody boards without having paid. Whoever has a seat and isn't on the bus when it leaves, missed it.
 *  - A bus or driver is on one trip at a time, and one that is out with a delivery can't leave with passengers.
 *  - A paid ticket is only cancelled by somebody who may give money back, and the owners are told.
 *  - Both ends of a trip see it: the branch it leaves from and the one it goes to.
 */
import { Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { DataSource, EntityManager, In, QueryFailedError, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { AccessService, BranchScope } from '../access/access.service';
import { ownersOf } from '../access/holders';
import { DriversService } from '../drivers/drivers.service';
import { NoticesService } from '../notices/notices.service';
import { RoadService } from '../road/road.service';
import { SettingsService } from '../settings/settings.service';
import { VehiclesService } from '../vehicles/vehicles.service';
import { BusLine, BusTicket, BusTrip, BusTripStatus, Terminal } from './bus.entity';
import { BusErrors } from './passengers.errors';
import { ChangeTicketDto, ChangeTripDto, LineDto, ListTripsQuery, NewTripDto, PassengerDto, SellDto, TerminalDto, TicketMoneyQuery } from './passengers.dto';

/** Who does it: somebody who signs in, or the driver from their link (no user). */
export type By = { tenantId: string; userId: string | null };

const PG_UNIQUE_VIOLATION = '23505';
const DAY = 24 * 3_600_000;
const OPEN: BusTripStatus[] = ['scheduled', 'boarding'];
const ENDED: Record<string, string> = { departed: 'has left already', arrived: 'has arrived already', cancelled: 'was cancelled' };
const covers = (scope: BranchScope, ...branches: string[]) => scope === 'all' || branches.some((b) => scope.includes(b));
/** Branches allowed by both; null is every branch. */
const both = (a: string[] | null, b: BranchScope) => (b === 'all' ? a : a === null ? b : a.filter((x) => b.includes(x)));
const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const unique = (e: unknown) => e instanceof QueryFailedError && (e.driverError as { code?: string })?.code === PG_UNIQUE_VIOLATION;

const TRIP = `t.id, t.number, t.status, t.line_id AS "lineId", t.branch_id AS "branchId", t.to_branch_id AS "toBranchId", t.departs_at AS "departsAt", t.minutes, t.departs_at + t.minutes * interval '1 minute' AS "arrivesAt",
  t.departed_at AS "departedAt", t.arrived_at AS "arrivedAt", t.fare::float8 AS fare, t.seats, t.note, t.cancel_reason AS "cancelReason",
  json_build_object('id', a.id, 'name', a.name, 'city', a.city) AS "from", json_build_object('id', b.id, 'name', b.name, 'city', b.city) AS "to",
  CASE WHEN v.id IS NULL THEN NULL ELSE json_build_object('id', v.id, 'registration', v.registration_number, 'type', v.type) END AS vehicle,
  CASE WHEN d.id IS NULL THEN NULL ELSE json_build_object('id', d.id, 'name', d.full_name) END AS driver,
  (t.status IN ('scheduled', 'boarding') AND t.departs_at < now()) AS late,
  (SELECT count(*)::int FROM bus_tickets k WHERE k.trip_id = t.id AND k.status <> 'cancelled') AS sold,
  (SELECT count(*)::int FROM bus_tickets k WHERE k.trip_id = t.id AND k.status = 'boarded') AS boarded,
  (SELECT count(*)::int FROM bus_tickets k WHERE k.trip_id = t.id AND k.status <> 'cancelled' AND k.paid_at IS NULL) AS unpaid`;
const FROM = `FROM bus_trips t JOIN bus_lines l ON l.id = t.line_id JOIN terminals a ON a.id = l.from_id JOIN terminals b ON b.id = l.to_id
  LEFT JOIN vehicles v ON v.id = t.vehicle_id AND v.tenant_id = t.tenant_id LEFT JOIN drivers d ON d.id = t.driver_id AND d.tenant_id = t.tenant_id`;

@Injectable()
export class PassengersService {
  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly vehicles: VehiclesService,
    private readonly drivers: DriversService,
    private readonly settings: SettingsService,
    private readonly sequences: SequencesService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
    private readonly road: RoadService,
  ) {}

  // ================================================== terminals and bus routes

  async terminals(tenantId: string) {
    return { data: await this.db.getRepository(Terminal).find({ where: { tenantId }, order: { active: 'DESC', city: 'ASC', name: 'ASC' } }) };
  }

  async saveTerminal(user: AuthUser, id: string | null, dto: TerminalDto, scope: BranchScope) {
    const { tenantId } = user, repo = this.db.getRepository(Terminal);
    const old = id ? await repo.findOneBy({ id, tenantId }) : null;
    if (id && !old) throw BusErrors.terminalNotFound();
    if (!covers(scope, dto.branchId) || (old && !covers(scope, old.branchId))) throw BusErrors.otherBranch();
    if (!(await this.db.query('SELECT 1 FROM branches WHERE tenant_id = $1 AND id = $2', [tenantId, dto.branchId])).length) throw BusErrors.branchNotFound();
    const saved = await repo.save(repo.create({ ...old, tenantId, ...dto, address: dto.address || null, latitude: dto.latitude ?? null, longitude: dto.longitude ?? null })).catch((e) => {
      throw unique(e) ? BusErrors.terminalTaken(dto.name) : e;
    });
    await this.record(user, id ? 'terminal.changed' : 'terminal.added', saved.id, { name: saved.name });
    return saved;
  }

  async lines(tenantId: string) {
    return { data: await this.db.query(
      `SELECT l.id, l.fare::float8 AS fare, l.minutes, l.active, json_build_object('id', a.id, 'name', a.name, 'city', a.city, 'active', a.active) AS "from", json_build_object('id', b.id, 'name', b.name, 'city', b.city, 'active', b.active) AS "to",
              (SELECT count(*)::int FROM bus_trips t WHERE t.line_id = l.id AND t.status IN ('scheduled', 'boarding')) AS upcoming,
              (SELECT t.seats FROM bus_trips t WHERE t.line_id = l.id ORDER BY t.created_at DESC LIMIT 1) AS "lastSeats"
         FROM bus_lines l JOIN terminals a ON a.id = l.from_id JOIN terminals b ON b.id = l.to_id WHERE l.tenant_id = $1 ORDER BY l.active DESC, a.city, a.name, b.city, b.name`, [tenantId]) };
  }

  async saveLine(user: AuthUser, id: string | null, dto: LineDto, scope: BranchScope) {
    const { tenantId } = user, repo: Repository<BusLine> = this.db.getRepository(BusLine);
    if (dto.fromId === dto.toId) throw BusErrors.sameTerminal();
    const old = id ? await repo.findOneBy({ id, tenantId }) : null;
    if (id && !old) throw BusErrors.lineNotFound();
    const ends = await this.ends(tenantId, dto.fromId, dto.toId);
    if (!covers(scope, ends.from.branchId)) throw BusErrors.otherBranch();
    // Trips were sold between these two places, so the line can't become another one.
    if (old && (old.fromId !== dto.fromId || old.toId !== dto.toId) && (await this.db.getRepository(BusTrip).existsBy({ tenantId, lineId: old.id }))) throw BusErrors.tripClosed('This bus route', 'has trips, so its terminals stay. Add a new one instead');
    const saved = await repo.save(repo.create({ ...old, tenantId, ...dto })).catch((e) => {
      throw unique(e) ? BusErrors.lineTaken() : e;
    });
    await this.record(user, id ? 'bus_route.changed' : 'bus_route.added', saved.id, { name: `${ends.from.name} to ${ends.to.name}`, fare: saved.fare });
    return saved;
  }

  // ===================================================================== trips

  async list(user: Pick<AuthUser, 'tenantId' | 'hidden'>, q: ListTripsQuery, scope: BranchScope) {
    const { timezone } = await this.settings.getOrganisation(user.tenantId);
    const params: unknown[] = [user.tenantId], where = ['t.tenant_id = $1'];
    const add = (sql: string, v: unknown) => where.push(sql.replaceAll('?', `$${params.push(v)}`));
    if (scope !== 'all') add('(t.branch_id = ANY(?) OR t.to_branch_id = ANY(?))', scope);
    if (q.branchId) add('(t.branch_id = ? OR t.to_branch_id = ?)', q.branchId);
    if (q.status) add('t.status = ?', q.status);
    if (q.lineId) add('t.line_id = ?', q.lineId);
    const zone = `$${params.push(timezone)}`;
    where.push(`${zone}::text IS NOT NULL`);
    if (q.from) add(`(t.departs_at AT TIME ZONE ${zone})::date >= ?::date`, q.from);
    if (q.to) add(`(t.departs_at AT TIME ZONE ${zone})::date <= ?::date`, q.to);
    if (q.q) add('(t.number ILIKE ? OR a.name ILIKE ? OR b.name ILIKE ? OR a.city ILIKE ? OR b.city ILIKE ? OR EXISTS (SELECT 1 FROM bus_tickets k WHERE k.trip_id = t.id AND (k.number ILIKE ? OR k.name ILIKE ?)))', like(q.q));
    const w = where.join(' AND ');
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${FROM} WHERE ${w}`, params);
    const data = await this.db.query(`SELECT ${TRIP} ${FROM} WHERE ${w} ORDER BY t.departs_at ${q.from || OPEN.includes(q.status!) ? 'ASC' : 'DESC'}, t.number LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, params);
    return { data, total, page: q.page, limit: q.limit };
  }

  /** Today at a glance: the trips, how full they are, and what still has to be done. */
  async summary(tenantId: string, branchId: string | undefined, scope: BranchScope) {
    const { timezone, currency } = await this.settings.getOrganisation(tenantId);
    const [r] = await this.db.query(
      `WITH mine AS (SELECT t.*, (t.departs_at AT TIME ZONE $2)::date = (now() AT TIME ZONE $2)::date AS today, (SELECT count(*)::int FROM bus_tickets k WHERE k.trip_id = t.id AND k.status <> 'cancelled') AS sold
                       FROM bus_trips t WHERE t.tenant_id = $1 AND ($3::uuid[] IS NULL OR t.branch_id = ANY($3) OR t.to_branch_id = ANY($3)))
       SELECT count(*) FILTER (WHERE today AND status <> 'cancelled')::int AS trips, coalesce(sum(sold) FILTER (WHERE today AND status <> 'cancelled'), 0)::int AS sold, coalesce(sum(seats) FILTER (WHERE today AND status <> 'cancelled'), 0)::int AS seats,
              count(*) FILTER (WHERE status = 'departed')::int AS "onTheWay", count(*) FILTER (WHERE status IN ('scheduled', 'boarding') AND departs_at < now())::int AS late,
              (SELECT count(*)::int FROM bus_tickets k JOIN mine m ON m.id = k.trip_id WHERE m.status = 'cancelled' AND k.status <> 'cancelled' AND k.paid_at IS NOT NULL) AS "toRefund" FROM mine`,
      [tenantId, timezone, this.within(scope, branchId)]);
    return { ...r, currency };
  }

  /**
   * Ticket money per person: what each took in and gave back. Who can't pay money back sees only their own line.
   * Somebody who gave cash back holds that much less, also when a colleague had sold the ticket.
   */
  async money(user: Pick<AuthUser, 'tenantId' | 'userId'>, q: TicketMoneyQuery, scope: BranchScope) {
    const { timezone, currency } = await this.settings.getOrganisation(user.tenantId);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: timezone }), from = q.from ?? today, to = q.to ?? today;
    const all = (await this.access.getAccess(user.tenantId, user.userId)).get('passengers.refund');
    const within = this.within(scope, q.branchId);
    const rows: { id: string | null; name: string; tickets: number; cash: number; transfer: number; card: number; back: number; cashLeft: number }[] = await this.db.query(
      `SELECT x.who AS id, coalesce((SELECT u.full_name FROM users u WHERE u.id = x.who), 'Atlas team') AS name, count(*) FILTER (WHERE x.fare > 0)::int AS tickets,
              ${['cash', 'transfer', 'card'].map((w) => `coalesce(sum(x.fare) FILTER (WHERE x.way = '${w}' AND x.fare > 0), 0)::float8 AS ${w}`).join(', ')},
              coalesce(-sum(x.fare) FILTER (WHERE x.fare < 0), 0)::float8 AS back, coalesce(sum(x.fare) FILTER (WHERE x.way = 'cash'), 0)::float8 AS "cashLeft"
         FROM (SELECT k.paid_to AS who, k.paid_by AS way, k.fare, k.paid_at AS at, k.trip_id FROM bus_tickets k WHERE k.tenant_id = $1 AND k.paid_at IS NOT NULL
               UNION ALL SELECT k.refunded_by, k.paid_by, -k.fare, k.refunded_at, k.trip_id FROM bus_tickets k WHERE k.tenant_id = $1 AND k.refunded_at IS NOT NULL) x
         JOIN bus_trips t ON t.id = x.trip_id
        WHERE (x.at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date AND ($5::uuid[] IS NULL OR t.branch_id = ANY($5)) AND ($6::uuid IS NULL OR x.who = $6) GROUP BY x.who ORDER BY 2`,
      [user.tenantId, timezone, from, to, all ? both(within, all) : within, all ? null : user.userId]);
    const sum = (k: 'cash' | 'transfer' | 'card' | 'back' | 'cashLeft') => rows.reduce((n, r) => n + Math.round(r[k] * 100), 0) / 100;
    return { from, to, currency, everybody: !!all, people: rows, tickets: rows.reduce((n, r) => n + r.tickets, 0), cash: sum('cash'), transfer: sum('transfer'), card: sum('card'), back: sum('back'), cashLeft: sum('cashLeft') };
  }

  /** One trip with its passengers and what this person may do with it. */
  async get(user: AuthUser, id: string, scope: BranchScope) {
    const [t] = await this.db.query(`SELECT ${TRIP} ${FROM} WHERE t.tenant_id = $1 AND t.id = $2`, [user.tenantId, id]);
    if (!t || !covers(scope, t.branchId, t.toBranchId)) throw BusErrors.tripNotFound();
    const passengers: { status: string; paidAt: Date | null; refunded: boolean; fare: number }[] = await this.db.query(
      `SELECT k.id, k.number, k.seat, k.name, k.phone, k.kin_name AS "kinName", k.kin_phone AS "kinPhone", k.fare::float8 AS fare, k.paid_by AS "paidBy", k.paid_at AS "paidAt", k.status, k.cancel_reason AS "cancelReason", k.refunded, k.token,
              (SELECT u.full_name FROM users u WHERE u.id = k.sold_by) AS "soldBy", k.created_at AS "soldAt"
         FROM bus_tickets k WHERE k.tenant_id = $1 AND k.trip_id = $2 ORDER BY (k.status = 'cancelled'), k.seat, k.created_at`, [user.tenantId, id]);
    const held = await this.access.getAccess(user.tenantId, user.userId);
    const may = (key: string, ...branches: string[]) => { const s = held.get(key); return !!s && covers(s, ...branches); };
    const open = OPEN.includes(t.status), run = may('passengers.run', t.branchId);
    return {
      ...t,
      /** What came in for it and wasn't given back. */
      takings: passengers.filter((p) => p.paidAt && !p.refunded).reduce((n, p) => n + Math.round(p.fare * 100), 0) / 100,
      /** Paid for a trip that doesn't go, or missed: money that may have to go back. */
      toRefund: t.status === 'cancelled' ? passengers.filter((p) => p.paidAt && p.status !== 'cancelled').length : 0,
      where: await this.where(user.tenantId, id),
      /** What the driver reported and nobody handled yet. */
      problems: await this.road.openOnBus(user.tenantId, id),
      passengers: passengers.map((p) => ({ ...p, token: may('passengers.sell', t.branchId) ? (p as { token?: string }).token : null })),
      you: {
        change: open && may('passengers.plan', t.branchId), sell: open && may('passengers.sell', t.branchId), refund: may('passengers.refund', t.branchId),
        board: t.status === 'boarding' && run, startBoarding: t.status === 'scheduled' && run, depart: t.status === 'boarding' && run, arrive: t.status === 'departed' && may('passengers.run', t.branchId, t.toBranchId),
        link: (open || t.status === 'departed') && !!t.driver && run, handle: may('passengers.run', t.branchId, t.toBranchId),
      },
    };
  }

  /**
   * Where the bus is and when it should be there, while it is on the way. `by`: with the traffic right now, going by the part of the way that is left,
   * or only by how long it usually takes. Nothing about who is on it.
   */
  async where(tenantId: string, id: string) {
    const [r] = await this.db.query(
      `SELECT t.departed_at + t.minutes * interval '1 minute' AS usual, b.latitude::float AS "toLat", b.longitude::float AS "toLng", p.latitude::float AS latitude, p.longitude::float AS longitude, p.heading, p.seen_at AS "seenAt",
              a.arrives_at AS "arrivesAt", a.km_left AS "kmLeft", a.source, a.route, a.traffic_minutes AS "trafficMinutes"
         FROM bus_trips t JOIN bus_lines l ON l.id = t.line_id JOIN terminals b ON b.id = l.to_id LEFT JOIN vehicle_positions p ON p.shipment_id = t.id AND p.seen_at >= t.departed_at
         LEFT JOIN shipment_arrivals a ON a.shipment_id = t.id AND a.checked_at > now() - interval '20 minutes' WHERE t.tenant_id = $1 AND t.id = $2 AND t.status = 'departed'`, [tenantId, id]);
    if (!r) return null;
    return {
      position: r.seenAt ? { latitude: r.latitude, longitude: r.longitude, heading: r.heading, seenAt: r.seenAt } : null,
      destination: r.toLat != null && r.toLng != null ? { latitude: r.toLat, longitude: r.toLng } : null,
      route: r.route as [number, number][] | null, arrivesAt: (r.arrivesAt ?? r.usual) as Date, by: r.source === 'traffic' ? 'traffic' : r.arrivesAt ? 'distance' : 'usual',
      kmLeft: r.kmLeft == null ? null : Math.round(r.kmLeft), trafficMinutes: r.source === 'traffic' ? (r.trafficMinutes as number) : null,
    };
  }

  /** The road it takes and the road behind it, for the map of the command center. */
  async way(user: AuthUser, id: string, scope: BranchScope) {
    const t = await this.db.getRepository(BusTrip).findOneBy({ id, tenantId: user.tenantId });
    if (!t || !covers(scope, t.branchId, t.toBranchId)) throw BusErrors.tripNotFound();
    const [{ driven }] = await this.db.query(`SELECT json_agg(json_build_array(latitude::float, longitude::float) ORDER BY seen_at) AS driven FROM vehicle_trail WHERE tenant_id = $1 AND shipment_id = $2`, [user.tenantId, id]);
    const w = await this.where(user.tenantId, id);
    return { goods: [], route: w?.route ?? null, trafficMinutes: w?.trafficMinutes ?? null, driven };
  }

  async handleProblem(user: AuthUser, id: string, event: string, note: string, scope: BranchScope) {
    const t = await this.db.getRepository(BusTrip).findOneBy({ id, tenantId: user.tenantId });
    if (!t || !covers(scope, t.branchId, t.toBranchId)) throw BusErrors.tripNotFound();
    return this.road.handleBus(user, id, event, note);
  }

  async plan(user: AuthUser, dto: NewTripDto, scope: BranchScope) {
    const { tenantId } = user, at = new Date(dto.departsAt);
    if (at.getTime() < Date.now() - 5 * 60_000) throw BusErrors.past();
    const line = await this.db.getRepository(BusLine).findOneBy({ id: dto.lineId, tenantId });
    if (!line) throw BusErrors.lineNotFound();
    const { from, to } = await this.ends(tenantId, line.fromId, line.toId);
    if (!line.active) throw BusErrors.closed('This bus route');
    for (const t of [from, to]) if (!t.active) throw BusErrors.closed(t.name);
    if (!covers(scope, from.branchId)) throw BusErrors.otherBranch();
    const ids = await this.db.transaction(async (m) => {
      const made: string[] = [];
      for (let day = 0; day <= (dto.repeatDays ?? 0); day++) {
        const t = m.create(BusTrip, {
          tenantId, number: await this.sequences.next(tenantId, 'TRP', m), lineId: line.id, branchId: from.branchId, toBranchId: to.branchId, departsAt: new Date(at.getTime() + day * DAY), minutes: line.minutes,
          fare: dto.fare ?? line.fare, seats: dto.seats, note: dto.note || null, createdBy: user.userId,
        });
        if (!day) await this.setCrew(m, t, dto.vehicleId ?? null, dto.driverId ?? null);
        made.push((await m.save(t)).id);
        await this.audit.record({ tenantId, actorUserId: user.userId, action: 'bus_trip.planned', entityType: 'bus_trip', entityId: t.id, details: { name: t.number } }, m);
      }
      return made;
    });
    return { id: ids[0], made: ids.length };
  }

  async change(user: AuthUser, id: string, dto: ChangeTripDto, scope: BranchScope) {
    await this.db.transaction(async (m) => {
      const t = await this.lock(m, user.tenantId, id, scope);
      this.assertOpen(t);
      if (dto.departsAt) {
        const at = new Date(dto.departsAt);
        if (at.getTime() !== t.departsAt.getTime() && at.getTime() < Date.now() - 5 * 60_000) throw BusErrors.past();
        t.departsAt = at;
      }
      if (dto.seats && dto.seats < t.seats) {
        const [{ top }] = await m.query(`SELECT max(seat)::int AS top FROM bus_tickets WHERE trip_id = $1 AND status <> 'cancelled'`, [id]);
        if (top > dto.seats) throw BusErrors.seatsInUse(top);
      }
      Object.assign(t, { seats: dto.seats ?? t.seats, fare: dto.fare ?? t.fare, ...(dto.note !== undefined && { note: dto.note || null }) });
      if (dto.vehicleId !== undefined || dto.driverId !== undefined || dto.departsAt) await this.setCrew(m, t, dto.vehicleId === undefined ? t.vehicleId : dto.vehicleId, dto.driverId === undefined ? t.driverId : dto.driverId);
      await m.save(t);
      await this.recordTrip(m, user, 'bus_trip.changed', t);
    });
  }

  async startBoarding(user: By, id: string, scope: BranchScope) {
    await this.db.transaction(async (m) => {
      const t = await this.lock(m, user.tenantId, id, scope);
      this.assertOpen(t);
      if (!t.vehicleId || !t.driverId) throw BusErrors.noCrew();
      if (t.status === 'boarding') return;
      t.status = 'boarding';
      await m.save(t);
      await this.recordTrip(m, user, 'bus_trip.boarding', t);
    });
  }

  async depart(user: By, id: string, scope: BranchScope) {
    await this.db.transaction(async (m) => {
      const t = await this.lock(m, user.tenantId, id, scope);
      this.assertOpen(t);
      if (!t.vehicleId || !t.driverId) throw BusErrors.noCrew();
      if (t.status !== 'boarding') throw BusErrors.notBoarding();
      if (!(await m.existsBy(BusTicket, { tripId: id, status: 'boarded' }))) throw BusErrors.nobody();
      // Two trips with one bus must not leave at the same moment.
      await m.query('SELECT pg_advisory_xact_lock(hashtext(x)) FROM unnest($1::text[]) x', [[t.vehicleId, t.driverId].sort()]);
      const [vehicle, driver] = [await this.vehicles.assertAssignable(t.tenantId, t.vehicleId), await this.drivers.assertAssignable(t.tenantId, t.driverId)];
      const [out] = await m.query(`SELECT vehicle_id AS v FROM bus_trips WHERE tenant_id = $1 AND status = 'departed' AND (vehicle_id = $2 OR driver_id = $3) LIMIT 1`, [t.tenantId, t.vehicleId, t.driverId]);
      if (out) throw BusErrors.crewOut(out.v === t.vehicleId ? vehicle.registrationNumber : driver.fullName);
      await this.vehicles.markOnTrip(m, t.tenantId, t.vehicleId);
      await this.drivers.markOnTrip(m, t.tenantId, t.driverId);
      await m.update(BusTicket, { tenantId: t.tenantId, tripId: id, status: 'booked' }, { status: 'missed' });
      Object.assign(t, { status: 'departed', departedAt: new Date() });
      await m.save(t);
      await this.recordTrip(m, user, 'bus_trip.departed', t);
    });
  }

  async arrive(user: By, id: string, scope: BranchScope) {
    await this.db.transaction(async (m) => {
      const t = await this.lock(m, user.tenantId, id, scope, true);
      if (t.status !== 'departed') throw BusErrors.tripClosed(t.number, ENDED[t.status] ?? "hasn't left yet");
      await this.vehicles.markAvailable(m, t.tenantId, t.vehicleId!);
      await this.drivers.markAvailable(m, t.tenantId, t.driverId!);
      Object.assign(t, { status: 'arrived', arrivedAt: new Date() });
      await m.save(t);
      await this.recordTrip(m, user, 'bus_trip.arrived', t);
    });
  }

  /** Before it left only. Who paid is still on it, so their money can go back one by one. */
  async cancel(user: AuthUser, id: string, reason: string, scope: BranchScope) {
    const { t, paid } = await this.db.transaction(async (m) => {
      const t = await this.lock(m, user.tenantId, id, scope);
      this.assertOpen(t);
      Object.assign(t, { status: 'cancelled', cancelReason: reason });
      await m.save(t);
      await this.recordTrip(m, user, 'bus_trip.cancelled', t, { reason });
      const [{ paid }] = await m.query(`SELECT count(*)::int AS paid FROM bus_tickets WHERE trip_id = $1 AND status <> 'cancelled' AND paid_at IS NOT NULL`, [id]);
      return { t, paid };
    });
    if (paid) await this.tellOwners(user, `${t.number} was cancelled with ${paid} paid ${paid === 1 ? 'ticket' : 'tickets'}`, reason, id);
  }

  // =================================================================== tickets

  async sell(user: AuthUser, id: string, { passengers, paidBy }: SellDto, scope: BranchScope) {
    return this.db.transaction(async (m) => {
      const t = await this.lock(m, user.tenantId, id, scope);
      this.assertOpen(t);
      const taken = new Set((await m.find(BusTicket, { where: { tripId: id, status: In(['booked', 'boarded', 'missed']) }, select: { id: true, seat: true } })).map((k) => k.seat));
      if (taken.size + passengers.length > t.seats) throw BusErrors.full(t.seats - taken.size);
      for (const p of passengers) {
        if (!p.seat) continue;
        this.assertSeat(t, p.seat);
        if (taken.has(p.seat)) throw BusErrors.seatTaken(p.seat);
        taken.add(p.seat);
      }
      const free = () => { let n = 1; while (taken.has(n)) n++; taken.add(n); return n; };
      const made: BusTicket[] = [];
      for (const p of passengers) {
        made.push(await m.save(m.create(BusTicket, {
          tenantId: t.tenantId, number: await this.sequences.next(t.tenantId, 'TKT', m), tripId: id, ...person(p), name: p.name, seat: p.seat ?? free(), fare: t.fare,
          paidBy: paidBy ?? null, paidAt: paidBy ? new Date() : null, paidTo: paidBy ? user.userId : null, token: randomBytes(24).toString('base64url'), soldBy: user.userId,
        })));
      }
      await this.recordTrip(m, user, 'bus_ticket.sold', t, { tickets: made.map((k) => k.number).join(', ') });
      return { tickets: made.map(({ id, number, seat, name, token }) => ({ id, number, seat, name, token })) };
    });
  }

  async changeTicket(user: AuthUser, id: string, ticketId: string, dto: ChangeTicketDto, scope: BranchScope) {
    await this.onTicket(user, id, ticketId, scope, async (m, t, k) => {
      this.assertOpen(t);
      if (k.status === 'cancelled') throw BusErrors.ticketClosed();
      if (dto.seat && dto.seat !== k.seat) {
        this.assertSeat(t, dto.seat);
        if (await m.query(`SELECT 1 FROM bus_tickets WHERE trip_id = $1 AND seat = $2 AND status <> 'cancelled'`, [id, dto.seat]).then((r) => r.length)) throw BusErrors.seatTaken(dto.seat);
        k.seat = dto.seat;
      }
      if (dto.name) k.name = dto.name;
      Object.assign(k, person(dto));
      await m.save(k);
      await this.recordTrip(m, user, 'bus_ticket.changed', t, { tickets: k.number });
    });
  }

  async pay(user: AuthUser, id: string, ticketId: string, paidBy: BusTicket['paidBy'], scope: BranchScope) {
    await this.onTicket(user, id, ticketId, scope, async (m, t, k) => {
      this.assertOpen(t);
      if (k.status === 'cancelled') throw BusErrors.ticketClosed();
      if (k.paidAt) throw BusErrors.paidAlready();
      await m.save(Object.assign(k, { paidBy, paidAt: new Date(), paidTo: user.userId }));
      await this.recordTrip(m, user, 'bus_ticket.paid', t, { tickets: k.number });
    });
  }

  async board(user: By, id: string, ticketId: string, boarded: boolean, scope: BranchScope) {
    await this.onTicket(user, id, ticketId, scope, async (m, t, k) => {
      this.assertOpen(t);
      if (t.status !== 'boarding') throw BusErrors.notBoarding();
      if (k.status === 'cancelled') throw BusErrors.ticketClosed();
      if (boarded && !k.paidAt) throw BusErrors.notPaid(k.name);
      await m.save(Object.assign(k, { status: boarded ? 'boarded' : 'booked' }));
    });
  }

  /** Free the seat. A paid one means the money went back. Also after the trip was cancelled, or for who missed the bus. */
  async cancelTicket(user: AuthUser, id: string, ticketId: string, reason: string, scope: BranchScope) {
    const paid = await this.onTicket(user, id, ticketId, scope, async (m, t, k) => {
      if (k.status === 'cancelled' || (['departed', 'arrived'].includes(t.status) && k.status !== 'missed')) throw BusErrors.ticketClosed();
      if (k.paidAt) {
        const s = (await this.access.getAccess(user.tenantId, user.userId)).get('passengers.refund');
        if (!s || !covers(s, t.branchId)) throw BusErrors.mayNotRefund();
      }
      await m.save(Object.assign(k, { status: 'cancelled', cancelReason: reason, ...(k.paidAt && { refunded: true, refundedAt: new Date(), refundedBy: user.userId }) }));
      await this.recordTrip(m, user, k.paidAt ? 'bus_ticket.refunded' : 'bus_ticket.cancelled', t, { tickets: k.number, reason });
      return k.paidAt ? `${k.number} of ${t.number} was cancelled and paid back` : null;
    });
    if (paid) await this.tellOwners(user, paid, reason, id);
  }

  /** What the driver sees: who sits where and may get on. No phone numbers, no amounts, and no names once it has arrived. */
  async forDriver(tenantId: string, id: string) {
    const [t] = await this.db.query(`SELECT ${TRIP}, a.address AS "fromAddress", b.address AS "toAddress", b.latitude::float AS "toLat", b.longitude::float AS "toLng" ${FROM} WHERE t.tenant_id = $1 AND t.id = $2`, [tenantId, id]);
    const over = ['arrived', 'cancelled'].includes(t.status);
    const passengers: { id: string; seat: number; name: string; paid: boolean; boarded: boolean }[] = over ? [] : await this.db.query(
      `SELECT id, seat, name, paid_at IS NOT NULL AS paid, status = 'boarded' AS boarded FROM bus_tickets WHERE tenant_id = $1 AND trip_id = $2 AND status IN ('booked', 'boarded') ORDER BY seat`, [tenantId, id]);
    const where = await this.where(tenantId, id);
    return {
      number: t.number, status: t.status as BusTripStatus, late: t.late, departsAt: t.departsAt, departedAt: t.departedAt, arrivedAt: t.arrivedAt, arrivesAt: where?.arrivesAt ?? t.arrivesAt, seats: t.seats, sold: t.sold, boarded: t.boarded, note: t.note, cancelReason: t.cancelReason,
      from: { name: t.from.name, city: t.from.city, address: t.fromAddress }, to: { name: t.to.name, city: t.to.city, address: t.toAddress, latitude: t.toLat, longitude: t.toLng },
      vehicle: t.vehicle && { registration: t.vehicle.registration as string, type: t.vehicle.type as string }, driver: (t.driver?.name ?? null) as string | null, passengers,
    };
  }

  /** What a passenger sees of their own ticket. No other passenger, no phone numbers; of the driver only the first name. */
  async page(token: string) {
    const k = await this.db.getRepository(BusTicket).findOneBy({ token });
    if (!k || !(await this.settings.isModuleEnabled(k.tenantId, 'passengers'))) throw BusErrors.ticketNotFound();
    const [t] = await this.db.query(
      `SELECT ${TRIP}, a.address AS "fromAddress", b.address AS "toAddress", split_part(d.full_name, ' ', 1) AS "driverName" ${FROM} WHERE t.id = $1 AND t.tenant_id = $2`, [k.tripId, k.tenantId]);
    // Two days after the day it arrived there is nothing left to show.
    if (new Date(t.arrivedAt ?? t.arrivesAt).getTime() < Date.now() - 2 * DAY) throw BusErrors.ticketNotFound();
    const org = await this.settings.getOrganisation(k.tenantId);
    // Only for who is on the bus.
    const where = k.status === 'boarded' ? await this.where(k.tenantId, k.tripId) : null;
    return {
      business: { name: org.tradingName, logoUrl: org.logoUrl ?? null, brandColor: org.brandColor ?? null, phone: org.contactPhone ?? null, currency: org.currency, timezone: org.timezone, country: org.country },
      ticket: { number: k.number, seat: k.seat, name: k.name, fare: k.fare, paid: !!k.paidAt, status: k.status, refunded: k.refunded },
      trip: {
        number: t.number, status: t.status, late: t.late, departsAt: t.departsAt, departedAt: t.departedAt, arrivedAt: t.arrivedAt,
        where: where && { position: where.position, destination: where.destination, route: where.route, by: where.by },
        /** From where it is now; else from when it really left and how long the way usually takes. */
        arrivesAt: where ? where.arrivesAt : t.departedAt ? new Date(new Date(t.departedAt).getTime() + t.minutes * 60_000) : t.arrivesAt,
        from: { name: t.from.name, city: t.from.city, address: t.fromAddress }, to: { name: t.to.name, city: t.to.city, address: t.toAddress },
        vehicle: t.vehicle && { registration: t.vehicle.registration, type: t.vehicle.type }, driver: t.driverName || null, cancelReason: t.cancelReason,
      },
    };
  }

  // =================================================================== helpers

  private within = (scope: BranchScope, branchId?: string) => (branchId ? (covers(scope, branchId) ? [branchId] : []) : scope === 'all' ? null : scope);

  private async ends(tenantId: string, fromId: string, toId: string) {
    const found = await this.db.getRepository(Terminal).findBy({ tenantId, id: In([fromId, toId]) });
    const [from, to] = [fromId, toId].map((id) => found.find((t) => t.id === id));
    if (!from || !to) throw BusErrors.terminalNotFound();
    return { from, to };
  }

  private assertOpen(t: BusTrip) {
    if (!OPEN.includes(t.status)) throw BusErrors.tripClosed(t.number, ENDED[t.status]);
  }

  private assertSeat(t: BusTrip, seat: number) {
    if (seat > t.seats) throw BusErrors.noSuchSeat(t.seats);
  }

  /** One at a time per trip: who sells, boards or lets it leave waits for the other. */
  private async lock(m: EntityManager, tenantId: string, id: string, scope: BranchScope, bothEnds = false) {
    const t = await m.findOne(BusTrip, { where: { id, tenantId }, lock: { mode: 'pessimistic_write' } });
    if (!t || !covers(scope, t.branchId, t.toBranchId)) throw BusErrors.tripNotFound();
    if (!bothEnds && !covers(scope, t.branchId)) throw BusErrors.otherBranch();
    return t;
  }

  private onTicket<R>(user: By, id: string, ticketId: string, scope: BranchScope, fn: (m: EntityManager, t: BusTrip, k: BusTicket) => Promise<R>): Promise<R> {
    return this.db.transaction(async (m) => {
      const t = await this.lock(m, user.tenantId, id, scope);
      const k = await m.findOneBy(BusTicket, { id: ticketId, tripId: id, tenantId: user.tenantId });
      if (!k) throw BusErrors.ticketNotFound();
      return fn(m, t, k);
    });
  }

  /** A bus and a driver that are free then. Whether they are back from something else is asked when it leaves. */
  private async setCrew(m: EntityManager, t: BusTrip, vehicleId: string | null, driverId: string | null) {
    const day = t.departsAt.toISOString().slice(0, 10);
    const vehicle = vehicleId ? await this.vehicles.assertAssignable(t.tenantId, vehicleId, day, true) : null;
    const driver = driverId ? await this.drivers.assertAssignable(t.tenantId, driverId, day, true) : null;
    if (vehicle || driver) {
      await m.query('SELECT pg_advisory_xact_lock(hashtext(x)) FROM unnest($1::text[]) x', [[vehicleId, driverId].filter(Boolean).sort()]);
      const [busy] = await m.query(
        `SELECT number, vehicle_id AS v FROM bus_trips WHERE tenant_id = $1 AND id IS DISTINCT FROM $2::uuid AND status IN ('scheduled', 'boarding', 'departed') AND (vehicle_id = $3 OR driver_id = $4)
            AND departs_at < $5::timestamptz + $6 * interval '1 minute' AND departs_at + minutes * interval '1 minute' > $5::timestamptz LIMIT 1`, [t.tenantId, t.id ?? null, vehicleId, driverId, t.departsAt, t.minutes]);
      if (busy) throw BusErrors.crewBusy(busy.v === vehicleId ? vehicle!.registrationNumber : driver!.fullName, busy.number);
    }
    // The link was for the one who drove before.
    if (t.driverId !== driverId) Object.assign(t, { driverLink: null, driverLinkId: null });
    Object.assign(t, { vehicleId, driverId });
  }

  private async tellOwners(user: AuthUser, title: string, detail: string, tripId: string) {
    await this.notices.tell(user.tenantId, (await ownersOf(this.db, user.tenantId)).filter((x) => x !== user.userId), { title, detail, href: `/trips/${tripId}` });
  }

  private recordTrip(m: EntityManager, user: By, action: string, t: BusTrip, more: object = {}) {
    return this.audit.record({ tenantId: t.tenantId, actorUserId: user.userId, action, entityType: 'bus_trip', entityId: t.id, details: { name: t.number, ...(!user.userId && { by: 'driver' }), ...more } }, m);
  }

  private record(user: AuthUser, action: string, entityId: string, details: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: action.split('.')[0], entityId, details });
  }
}

/** Only what was sent; empty means taken away. */
const person = (p: Partial<PassengerDto>) => Object.fromEntries((['phone', 'kinName', 'kinPhone'] as const).filter((k) => p[k] !== undefined).map((k) => [k, p[k] || null]));
