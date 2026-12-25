/**
 * TripsService: one trip as one flow, for the office and for the driver on their link.
 *   before    safety check, seal, money for the road
 *   road      receipts as they are paid (what happens on the road itself is modules/road)
 *   back      what came back, fuel against distance, waiting time, and what the trip earned
 * Whoever wrote a receipt down never checks it, unless nobody else could. A checked receipt becomes a delivery cost, so reports, analytics and forecasts
 * read it like any other; for a route it is shared evenly between its shipments. Nothing is deleted: entries are refused or undone.
 */
import { assertInvoiceFits } from '../invoices/deliveries';
import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { imageType, MAX_PHOTO_BYTES } from '../../common/image-type';
import { AccessService, BranchScope } from '../access/access.service';
import { needsSecond } from '../access/approvals';
import { holdersOf, ownersOf } from '../access/holders';
import { DeliveryCost } from '../costs/cost.entity';
import { CostsService } from '../costs/costs.service';
import { today } from '../inventory/stock.service';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import { Shipment, ShipmentSource, ShipmentStatus as S } from '../shipments/shipment.entity';
import { ShipmentErrors } from '../shipments/shipments.errors';
import { failedOn, isTruck, lastCheck, ON_TRIP, openSeal, roadNews, tripOf } from './leave';
import { judgeFuel, LEARNED } from './fuel';
import { CheckItem, TripCheck, TripMoney, TripPhoto, TripReading, TripSeal } from './trip.entity';
import { CheckDto, DecideDto, MoneyDto, PriceDto, ReadingDto, SealDto, SpentDto } from './trips.dto';
import { CashErrors } from '../cash/cash.errors';
import { checkTerms } from '../cash/collect';
import { TripErrors } from './trips.errors';

const BEFORE = [S.DRAFT, S.ASSIGNED, S.READY];
const MOST_PHOTOS = 60;
const FUEL = /fuel|diesel|petrol|gas/i;
const isFuel = (name: string) => FUEL.test(name);
const k2 = (n: number) => Math.round(n * 100) / 100;
export const covers = (s: BranchScope | undefined, branchId: string) => s === 'all' || !!s?.includes(branchId);
const cash = (n: number, currency: string) => new Intl.NumberFormat('en-NG', { style: 'currency', currency, maximumFractionDigits: 2, minimumFractionDigits: 0 }).format(n);
/** Null: the driver, on their link. */
type By = string | null;

@Injectable()
export class TripsService {
  constructor(
    private readonly db: DataSource, private readonly access: AccessService, private readonly settings: SettingsService, private readonly costs: CostsService,
    private readonly notices: NoticesService, private readonly audit: AuditService,
  ) {}

  // ==================================================================== who

  async find(tenantId: string, id: string, scope: BranchScope = 'all', m: EntityManager = this.db.manager, lock = false): Promise<Shipment> {
    const s = await m.findOne(Shipment, { where: { id, tenantId }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!s || !covers(scope, s.branchId)) throw ShipmentErrors.notFound();
    return s;
  }

  /**
   * The driver's link. It closes with the delivery, but the driver still has receipts to hand in on the way back: for these it goes on for three days.
   */
  async ofLink(token: string, m: EntityManager = this.db.manager): Promise<Shipment> {
    const [l] = await m.query(
      `SELECT s.id, s.tenant_id AS "tenantId" FROM delivery_links l JOIN shipments s ON s.id = l.shipment_id AND s.tenant_id = l.tenant_id
        WHERE l.token_hash = $1 AND l.role = 'driver' AND ((l.used_at IS NULL AND l.expires_at > now()) OR (s.delivered_at > now() - interval '3 days' AND l.used_at >= s.delivered_at - interval '1 minute'))`,
      [createHash('sha256').update(token ?? '').digest('hex')]);
    if (!l) throw TripErrors.linkInvalid();
    return this.find(l.tenantId, l.id, 'all', m);
  }

  private has(tenantId: string, module: string) {
    return this.settings.isModuleEnabled(tenantId, module);
  }

  // =================================================================== reads

  private money(m: Pick<EntityManager, 'query'>, s: Shipment): Promise<any[]> {
    return m.query(
      `SELECT x.id, x.kind, x.status, x.amount::float8 AS amount, x.currency, x.spent_on::text AS "spentOn", x.cost_type_id AS "costTypeId", t.name AS type, x.litres::float8 AS litres, x.photo_id AS "photoId", x.note, x.by_user AS "byUser", u.full_name AS "byName",
              d.full_name AS "decidedName", x.decided_at AS "decidedAt", x.decided_note AS "decidedNote", x.created_at AS at
         FROM trip_money x LEFT JOIN cost_types t ON t.id = x.cost_type_id LEFT JOIN users u ON u.id = x.by_user LEFT JOIN users d ON d.id = x.decided_by WHERE ${ON_TRIP} ORDER BY x.created_at`, tripOf(s));
  }

  private sums(rows: { kind: string; status: string; amount: number }[]) {
    const sum = (kind: string, ...status: string[]) => k2(rows.filter((r) => r.kind === kind && status.includes(r.status)).reduce((t, r) => t + r.amount, 0));
    const given = sum('given', 'waiting', 'counted'), spent = sum('spent', 'counted'), back = sum('back', 'counted'), waiting = sum('spent', 'waiting');
    // Below zero the driver paid out of their own pocket.
    return { given, spent, back, waiting, left: k2(given - spent - back - waiting) };
  }

  private async readings(m: Pick<EntityManager, 'query'>, s: Shipment): Promise<{ start: number | null; end: number | null }> {
    const [r] = await m.query(`SELECT max(x.km) FILTER (WHERE x.kind = 'start') AS start, max(x.km) FILTER (WHERE x.kind = 'end') AS end FROM trip_readings x WHERE ${ON_TRIP}`, tripOf(s));
    return { start: r.start, end: r.end };
  }

  private async fuel(s: Shipment, rows: any[], extraPercent: number) {
    const litres = k2(rows.filter((r) => r.kind === 'spent' && r.status === 'counted').reduce((t, r) => t + (r.litres ?? 0), 0)) || null;
    const read = await this.readings(this.db, s);
    const [[route], [fact], [vehicle], [learned]] = await Promise.all([
      this.db.query(`SELECT km::float8 AS km FROM routes WHERE id = $1 AND tenant_id = $2`, [s.routeId, s.tenantId]),
      this.db.query(`SELECT km::float8 AS km FROM trip_facts WHERE shipment_id = $1 AND tenant_id = $2`, [s.id, s.tenantId]),
      this.db.query(`SELECT km_per_litre::float8 AS typed FROM vehicles WHERE id = $1 AND tenant_id = $2`, [s.vehicleId, s.tenantId]),
      this.db.query(LEARNED, [s.tenantId, s.vehicleId, s.routeId ?? s.id]),
    ]);
    const byRoad = read.start !== null && read.end !== null ? read.end - read.start : null;
    const km = byRoad || (s.routeId ? route?.km : fact?.km && Math.round(fact.km)) || null;
    return { ...judgeFuel({ litres, km, kmFrom: byRoad ? 'odometer' : s.routeId ? 'route' : 'positions', typed: vehicle?.typed ?? null, learned: learned?.perLitre ?? null, extraPercent }), start: read.start, end: read.end };
  }

  /** How long it stood at customers, and what that would cost them. */
  private async waiting(s: Shipment, free: number, price: number) {
    const rows: { place: string; shipmentId: string; from: Date; until: Date | null; minutes: number }[] = await this.db.query(
      `SELECT e.place, e.shipment_id AS "shipmentId", e.started_at AS from, e.ended_at AS until, round(extract(epoch FROM coalesce(e.ended_at, now()) - e.started_at) / 60)::int AS minutes FROM road_events e
        WHERE e.tenant_id = $1 AND e.shipment_id = $2 AND e.kind = 'visit' AND e.place_kind = 'customer' ORDER BY e.started_at`, [s.tenantId, s.id]);
    const minutes = rows.reduce((t, r) => t + r.minutes, 0), over = Math.max(0, minutes - free);
    return { stops: rows, minutes, free, over, price, suggested: price > 0 && over > 0 ? k2((over / 60) * price) : null };
  }

  /** Everything about one trip that this person may see, and what they may do. */
  async view(user: AuthUser, id: string, scope: BranchScope) {
    const s = await this.find(user.tenantId, id, scope);
    const [held, ops, costsOn, org] = await Promise.all([this.access.getAccess(user.tenantId, user.userId), this.settings.getOperational(user.tenantId), this.has(user.tenantId, 'costs'), this.settings.getOrganisation(user.tenantId)]);
    const may = (p: string) => covers(held.get(p), s.branchId);
    const seesMoney = costsOn && may('costs.view'), seesPrices = may('private.prices'), before = BEFORE.includes(s.status), cancelled = s.status === S.CANCELLED;
    const [check, seals, rows, wait, together, [crew]] = await Promise.all([
      ops.safetyCheck || !before ? lastCheck(this.db, s) : null,
      this.db.query(`SELECT x.id, x.number, x.photo_id AS "photoId", x.created_at AS at, u.full_name AS "byName", x.opened_at AS "openedAt", x.found_number AS "foundNumber", x.whole FROM trip_seals x LEFT JOIN users u ON u.id = x.by_user WHERE ${ON_TRIP} ORDER BY x.created_at`, tripOf(s)),
      this.money(this.db, s),
      s.sourceType === ShipmentSource.TRANSFER ? null : this.waiting(s, ops.freeWaitMinutes, ops.waitPrice),
      this.together(this.db.manager, s),
      this.db.query(`SELECT coalesce(d.full_name, s.truck_driver) AS name FROM shipments s LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = s.tenant_id WHERE s.id = $1`, [s.id]),
    ]);
    const fuel = seesMoney && !before && s.vehicleId ? await this.fuel(s, rows, ops.fuelExtraPercent) : null;
    return {
      currency: org.currency, driver: crew?.name ?? null, truck: isTruck(s), before, left: !before && !cancelled, ended: [S.DELIVERED, S.RETURNED].includes(s.status), shipments: together.length, onRoute: !!s.routeId,
      check: ops.safetyCheck || check ? { on: ops.safetyCheck, items: ops.safetyItems, last: check } : null,
      seals: ops.sealTrucks || seals.length ? { on: ops.sealTrucks, list: seals } : null,
      money: seesMoney ? { ...this.sums(rows), entries: rows.map((r) => ({ ...r, mine: r.byUser === user.userId })) } : null,
      fuel, waiting: wait && { ...wait, price: seesPrices ? wait.price : null, suggested: seesPrices ? wait.suggested : null, charged: seesPrices ? s.waitingCharge : null },
      result: seesMoney && seesPrices ? await this.result(s.tenantId, together) : null,
      charge: seesPrices ? s.charge : null,
      you: {
        check: ops.safetyCheck && before && isTruck(s) && may('shipments.dispatch'), release: !!check && before && !check.passed && !check.releasedAt && may('trips.release'), seal: ops.sealTrucks && !cancelled && isTruck(s) && ![S.DELIVERED, S.RETURNED].includes(s.status) && may('shipments.dispatch') && !seals.some((x: any) => !x.openedAt),
        /** Their own receipts too: nobody else could check them. */
        own: rows.some((r) => r.byUser === user.userId && r.status === 'waiting') && !(await this.needsOther(this.db.manager, s, user.userId)),
        money: costsOn && !cancelled && s.status !== S.DRAFT && may('trips.money'), read: !!s.vehicleId && !before && !cancelled && may('shipments.dispatch'), price: !cancelled && s.sourceType !== ShipmentSource.TRANSFER && seesPrices && may('shipments.manage'),
      },
    };
  }

  /** The shipments of this trip that count: on its route, or itself alone. */
  private async together(m: Pick<EntityManager, 'query'>, s: Shipment): Promise<string[]> {
    if (!s.routeId) return [s.id];
    const rows = await m.query(`SELECT id FROM shipments WHERE tenant_id = $1 AND route_id = $2 AND status <> 'cancelled' ORDER BY route_stop, number`, [s.tenantId, s.routeId]);
    return rows.length ? rows.map((r: { id: string }) => r.id) : [s.id];
  }

  /** What the customers pay less what the trip cost. Null while no price is written down: then there is nothing to say. */
  private async result(tenantId: string, ids: string[]) {
    const [r] = await this.db.query(
      `SELECT sum(s.charge)::float8 AS charged, sum(s.waiting_charge)::float8 AS waiting, count(*) FILTER (WHERE s.charge IS NULL)::int AS unpriced, (SELECT coalesce(sum(c.amount), 0)::float8 FROM delivery_costs c WHERE c.tenant_id = $1 AND c.shipment_id = ANY($2::uuid[])) AS cost
         FROM shipments s WHERE s.tenant_id = $1 AND s.id = ANY($2::uuid[])`, [tenantId, ids]);
    const earned = r.charged === null && r.waiting === null ? null : k2((r.charged ?? 0) + (r.waiting ?? 0));
    return { earned, waiting: r.waiting, cost: k2(r.cost), profit: earned === null || r.unpriced ? null : k2(earned - r.cost), unpriced: r.unpriced };
  }

  /** What the driver sees on their link: their part of it, without prices or what the trip earns. */
  async forDriver(token: string) {
    const s = await this.ofLink(token);
    const [ops, costsOn, org] = await Promise.all([this.settings.getOperational(s.tenantId), this.has(s.tenantId, 'costs'), this.settings.getOrganisation(s.tenantId)]);
    const before = BEFORE.includes(s.status), truck = isTruck(s);
    const [check, seal, rows, read, types] = await Promise.all([
      ops.safetyCheck && before && truck ? lastCheck(this.db, s) : null, ops.sealTrucks && truck ? openSeal(this.db, s) : null, costsOn ? this.money(this.db, s) : [], this.readings(this.db, s), costsOn ? this.costs.listTypes(s.tenantId) : [],
    ]);
    const money = rows.filter((r) => r.status !== 'undone').map(({ id, kind, status, amount, type, litres, note, decidedNote, at }) => ({ id, kind, status, amount, type, litres, note, decidedNote: status === 'refused' ? decidedNote : null, at }));
    return {
      number: s.number, status: s.status, currency: org.currency, business: org.tradingName, before, ended: [S.DELIVERED, S.RETURNED].includes(s.status),
      check: ops.safetyCheck && before && truck ? { items: ops.safetyItems, done: !!check && (check.passed || !!check.releasedAt), failed: check && !check.passed && !check.releasedAt ? failedOn(check.items) : null } : null,
      seal: ops.sealTrucks && truck && ![S.DELIVERED, S.RETURNED, S.CANCELLED].includes(s.status) && (before || seal || s.routeId) ? { number: seal?.number ?? null } : null,
      odometer: s.vehicleId ? read : null,
      money: costsOn && (money.length || s.vehicleId) ? { ...this.sums(rows), entries: money, types: types.filter((t) => t.isActive).map((t) => ({ id: t.id, name: t.name, fuel: isFuel(t.name) })) } : null,
    };
  }

  // =========================================================== before leaving

  async check(s: Shipment, dto: CheckDto, by: By) {
    const ops = await this.settings.getOperational(s.tenantId);
    if (!ops.safetyCheck) throw TripErrors.checkOff();
    if (!BEFORE.includes(s.status)) throw TripErrors.leftAlready();
    if (!isTruck(s)) throw TripErrors.notAssigned();
    const given = new Map(dto.items.map((i) => [i.name, i.ok]));
    const missing = ops.safetyItems.filter((i) => !given.has(i.name));
    if (missing.length) throw TripErrors.answerAll(missing.map((i) => i.name).join(', '));
    const items: CheckItem[] = ops.safetyItems.map((i) => ({ ...i, ok: given.get(i.name)! }));
    const failed = failedOn(items);
    await this.db.transaction(async (m) => {
      await m.save(TripCheck, { ...this.row(s, by), vehicleId: s.vehicleId, items, passed: !failed, note: dto.note || null });
      if (dto.km !== undefined && s.vehicleId) await this.read(m, s, { kind: 'start', km: dto.km }, by);
      if (failed) await roadNews(m, s, 'check_failed', `Not right: ${failed}.${dto.note ? ` ${dto.note}` : ''}`);
      else await this.settled(m, s);
    });
    await this.record(s, by, failed ? 'trip.check_failed' : 'trip.check_passed', failed ? { failed } : undefined);
    return { passed: !failed, failed: failed || null };
  }

  /** Put right, or let go: it leaves the list of what needs attention. */
  private settled(m: EntityManager, s: Shipment) {
    return m.query(`UPDATE road_events SET ended_at = now(), updated_at = now() WHERE tenant_id = $1 AND kind = 'check_failed' AND ended_at IS NULL AND (shipment_id = $2 OR vehicle_id = $3)`, [s.tenantId, s.id, s.vehicleId]);
  }

  async release(user: AuthUser, s: Shipment, note: string) {
    if (!BEFORE.includes(s.status)) throw TripErrors.leftAlready();
    const c = await lastCheck(this.db, s);
    if (!c || c.passed || c.releasedAt) throw TripErrors.nothingFailed();
    await this.db.transaction(async (m) => {
      await m.update(TripCheck, { id: c.id, tenantId: s.tenantId }, { releasedBy: user.userId, releasedAt: new Date(), releasedNote: note });
      await this.settled(m, s);
    });
    const [who] = await this.db.query(`SELECT full_name AS name FROM users WHERE id = $1`, [user.userId]);
    await this.notices.tell(s.tenantId, (await ownersOf(this.db, s.tenantId)).filter((x) => x !== user.userId), { title: `${s.number} may leave although the safety check failed`, detail: `Not right: ${failedOn(c.items)}. ${who?.name ?? 'Somebody from Atlas'} let it go: ${note}`, href: `/shipments/${s.id}`, email: true });
    await this.record(s, user.userId, 'trip.released', { failed: failedOn(c.items), note });
  }

  async seal(s: Shipment, dto: SealDto, by: By) {
    if (!(await this.settings.getOperational(s.tenantId)).sealTrucks) throw TripErrors.sealOff();
    if ([S.DELIVERED, S.RETURNED, S.CANCELLED].includes(s.status)) throw TripErrors.cancelled();
    if (!isTruck(s)) throw TripErrors.notAssigned();
    await this.db.transaction(async (m) => {
      await this.find(s.tenantId, s.id, 'all', m, true);
      if (await openSeal(m, s)) throw TripErrors.sealOnAlready();
      await this.usePhoto(m, s, dto.photoId, by);
      await m.save(TripSeal, { ...this.row(s, by), number: dto.number, photoId: dto.photoId });
    });
    await this.record(s, by, 'trip.sealed', { number: dto.number });
  }

  async reading(s: Shipment, dto: ReadingDto, by: By) {
    if (!s.vehicleId || s.status === S.CANCELLED) throw TripErrors.notAssigned();
    if (dto.kind === 'end' && BEFORE.includes(s.status)) throw TripErrors.notLeft();
    await this.db.transaction((m) => this.read(m, s, dto, by));
    await this.record(s, by, 'trip.odometer', { kind: dto.kind, km: dto.km });
  }

  /** The newest one counts. What the vehicle's own page says only ever goes up. */
  private async read(m: EntityManager, s: Shipment, dto: ReadingDto, by: By) {
    const now = await this.readings(m, s);
    if (dto.kind === 'end' && now.start !== null) {
      if (dto.km < now.start) throw TripErrors.readingLess(now.start);
      if (dto.km - now.start > 5000) throw TripErrors.readingFar();
    }
    if (dto.kind === 'start' && now.end !== null && dto.km > now.end) throw TripErrors.readingFar();
    await m.query(`DELETE FROM trip_readings x WHERE ${ON_TRIP} AND x.kind = $4`, [...tripOf(s), dto.kind]);
    await m.save(TripReading, { ...this.row(s, by), vehicleId: s.vehicleId, kind: dto.kind, km: dto.km });
    await m.query(`UPDATE vehicles SET odometer_km = $3, updated_at = now() WHERE id = $1 AND tenant_id = $2 AND odometer_km < $3 AND ($3 - odometer_km <= 20000 OR odometer_km = 0)`, [s.vehicleId, s.tenantId, dto.km]);
  }

  // =================================================================== money

  async give(user: AuthUser, s: Shipment, dto: MoneyDto) {
    if (s.status === S.CANCELLED && dto.kind === 'given') throw TripErrors.cancelled();
    if (s.status === S.DRAFT) throw TripErrors.notAssigned();
    const { currency } = await this.settings.getOrganisation(s.tenantId);
    await this.db.transaction(async (m) => {
      await this.find(s.tenantId, s.id, 'all', m, true);
      const { given, spent, back } = this.sums(await this.money(m, s)), left = k2(given - spent - back);
      if (dto.kind === 'back' && dto.amount > left) throw TripErrors.moreThanLeft(cash(Math.max(0, left), currency));
      await m.save(TripMoney, { ...this.row(s, user.userId), kind: dto.kind, status: dto.kind === 'given' ? 'waiting' : 'counted', amount: k2(dto.amount), currency, spentOn: today(), note: dto.note || null });
    });
    await this.record(s, user.userId, dto.kind === 'given' ? 'trip.money_given' : 'trip.money_back', { amount: dto.amount });
  }

  /** The driver says the money given is in their hands. */
  async received(s: Shipment, id: string) {
    const [, n] = await this.db.query(`UPDATE trip_money x SET status = 'counted', decided_at = now(), updated_at = now() WHERE ${ON_TRIP} AND x.id = $4 AND x.kind = 'given' AND x.status = 'waiting'`, [...tripOf(s), id]);
    if (!n) throw TripErrors.moneyNotFound();
    await this.record(s, null, 'trip.money_received');
  }

  async spent(s: Shipment, dto: SpentDto, by: By) {
    if (s.status === S.CANCELLED) throw TripErrors.cancelled();
    if (by === null && !(await this.has(s.tenantId, 'costs'))) throw TripErrors.linkInvalid();
    if (by === null && !dto.photoId) throw TripErrors.photoNeeded();
    const type = (await this.costs.listTypes(s.tenantId)).find((t) => t.id === dto.costTypeId && t.isActive);
    if (!type) throw TripErrors.typeNotFound();
    if (isFuel(type.name) && !dto.litres) throw TripErrors.litresNeeded();
    const { currency } = await this.settings.getOrganisation(s.tenantId);
    // What the office writes down counts at once, unless everything needs a second person. What a driver sends is always looked at.
    const counts = by !== null && !(await needsSecond(this.db, s.tenantId, by, 'routine'));
    await this.db.transaction(async (m) => {
      if (dto.photoId) await this.usePhoto(m, s, dto.photoId, by);
      const x = await m.save(TripMoney, { ...this.row(s, by), kind: 'spent', status: counts ? 'counted' : 'waiting', ...(counts && { decidedBy: by, decidedAt: new Date() }), amount: k2(dto.amount), currency, spentOn: dto.spentOn ?? today(), costTypeId: type.id, litres: isFuel(type.name) ? dto.litres : null, photoId: dto.photoId ?? null, note: dto.note || null });
      if (counts) await this.toCosts(m, s, await m.findOneByOrFail(TripMoney, { id: x.id }), by!);
    });
    await this.record(s, by, 'trip.receipt_sent', { amount: dto.amount, type: type.name });
    if (counts) return;
    // Whoever gave the money waits for it; without them, whoever checks receipts.
    const [giver] = await this.db.query(`SELECT x.by_user AS id FROM trip_money x WHERE ${ON_TRIP} AND x.kind = 'given' ORDER BY x.created_at DESC LIMIT 1`, tripOf(s));
    const holders = (await holdersOf(this.db, s.tenantId, 'trips.money', s.branchId)).map((h) => h.id);
    const to = (giver && holders.includes(giver.id) && giver.id !== by ? [giver.id] : holders).filter((x) => x !== by);
    await this.notices.tell(s.tenantId, to, { title: `A receipt to check: ${cash(dto.amount, currency)} for ${type.name.toLowerCase()}`, detail: `${s.number}. ${by ? 'Written down in the office.' : 'Sent by the driver.'}`, href: `/shipments/${s.id}` });
  }

  /** Nobody checks what they wrote down themselves, unless they are the only one who could. */
  private async assertMayDecide(m: EntityManager, user: AuthUser, s: Shipment, byUser: By) {
    if (byUser === user.userId && (await this.needsOther(m, s, user.userId))) throw TripErrors.notYourOwn();
  }
  private async needsOther(m: EntityManager, s: Shipment, userId: string) {
    return (await needsSecond(m, s.tenantId, userId, 'routine')) && (await holdersOf(m, s.tenantId, 'trips.money', s.branchId)).some((h) => h.id !== userId);
  }

  /** What was spent becomes a cost of the trip, shared between its deliveries. */
  private async toCosts(m: EntityManager, s: Shipment, x: TripMoney, by: string) {
    const ids = await this.together(m, s), each = Math.floor((x.amount * 100) / ids.length);
    await m.save(ids.map((shipmentId, i) => m.create(DeliveryCost, { tenantId: s.tenantId, shipmentId, costTypeId: x.costTypeId!, amount: (i ? each : Math.round(x.amount * 100) - each * (ids.length - 1)) / 100, currency: x.currency, costDate: x.spentOn, note: ids.length > 1 ? `Receipt from the road, shared between ${ids.length} deliveries` : 'Receipt from the road', recordedBy: by, tripMoneyId: x.id })).filter((c) => c.amount > 0));
  }

  private async entry(m: EntityManager, s: Shipment, id: string) {
    const [r] = await m.query(`SELECT x.id FROM trip_money x WHERE ${ON_TRIP} AND x.id = $4 FOR UPDATE`, [...tripOf(s), id]);
    if (!r) throw TripErrors.moneyNotFound();
    return m.findOneByOrFail(TripMoney, { id });
  }

  async decide(user: AuthUser, s: Shipment, id: string, dto: DecideDto) {
    if (!dto.ok && !dto.note) throw TripErrors.noteNeeded();
    const x = await this.db.transaction(async (m) => {
      const x = await this.entry(m, s, id);
      if (x.kind !== 'spent' || x.status !== 'waiting') throw TripErrors.decided();
      await this.assertMayDecide(m, user, s, x.byUser);
      Object.assign(x, { status: dto.ok ? 'counted' : 'refused', decidedBy: user.userId, decidedAt: new Date(), decidedNote: dto.note || null });
      await m.save(x);
      if (dto.ok) await this.toCosts(m, s, x, user.userId);
      return x;
    });
    await this.record(s, user.userId, dto.ok ? 'trip.receipt_counted' : 'trip.receipt_refused', { amount: x.amount, note: dto.note });
  }

  /** A mistake: it stops counting, with a reason, and its costs are taken back. */
  async undo(user: AuthUser, s: Shipment, id: string, note: string) {
    const x = await this.db.transaction(async (m) => {
      const x = await this.entry(m, s, id);
      if (['undone', 'refused'].includes(x.status)) throw TripErrors.decided();
      const costs = await m.findBy(DeliveryCost, { tenantId: s.tenantId, tripMoneyId: x.id });
      await m.save(costs.map((c) => m.create(DeliveryCost, { tenantId: c.tenantId, shipmentId: c.shipmentId, costTypeId: c.costTypeId, amount: -c.amount, currency: c.currency, costDate: today(), note, reversesId: c.id, recordedBy: user.userId, tripMoneyId: x.id })));
      return m.save(Object.assign(x, { status: 'undone', decidedBy: user.userId, decidedAt: new Date(), decidedNote: note }));
    });
    await this.record(s, user.userId, 'trip.money_undone', { kind: x.kind, amount: x.amount, note });
    if (x.kind !== 'spent') {
      await this.notices.tell(s.tenantId, (await ownersOf(this.db, s.tenantId)).filter((o) => o !== user.userId), { title: `Trip money was taken back out of the books: ${cash(x.amount, x.currency)}`, detail: `${s.number}, ${x.kind === 'given' ? 'given to the driver' : 'brought back'}. The reason: ${note}`, href: `/shipments/${s.id}` });
    }
  }

  async price(user: AuthUser, s: Shipment, dto: PriceDto) {
    if (s.sourceType === ShipmentSource.TRANSFER) throw TripErrors.customerOnly();
    if (s.status === S.CANCELLED) throw TripErrors.cancelled();
    const change = { ...(dto.charge !== undefined && { charge: dto.charge }), ...(dto.waitingCharge !== undefined && { waitingCharge: dto.waitingCharge }) };
    if (dto.charge !== undefined && dto.charge !== s.charge && (s.collectGoods || s.feeFrom)) {
      if ((await this.db.query('SELECT 1 FROM cash_collections WHERE tenant_id = $1 AND shipment_id = $2', [s.tenantId, s.id])).length) throw CashErrors.alreadyCollected();
      checkTerms({ ...s, charge: dto.charge ?? null });
    }
    if (Object.keys(change).length) await assertInvoiceFits(this.db, s.tenantId, s, { ...s, ...change });
    if (Object.keys(change).length) await this.db.getRepository(Shipment).update({ id: s.id, tenantId: s.tenantId }, change);
    await this.record(s, user.userId, 'trip.priced', { ...change, before: { charge: s.charge, waitingCharge: s.waitingCharge } });
  }

  // ================================================================== photos

  async addPhoto(s: Shipment, file: { buffer: Buffer; size: number } | undefined, by: By) {
    const mimeType = file && file.size <= MAX_PHOTO_BYTES ? imageType(file.buffer) : null;
    if (!mimeType) throw TripErrors.photoInvalid();
    const fingerprint = createHash('sha256').update(file!.buffer).digest('hex');
    await this.assertNew(this.db.manager, s.tenantId, fingerprint);
    const [{ n }] = await this.db.query(`SELECT count(*)::int AS n FROM trip_photos x WHERE ${ON_TRIP}`, tripOf(s));
    if (n >= MOST_PHOTOS) throw TripErrors.tooManyPhotos();
    const saved = await this.db.getRepository(TripPhoto).save({ ...this.row(s, by), mimeType, fingerprint, data: file!.buffer });
    return { id: saved.id };
  }

  /** One receipt can't pay twice, on this trip or another. A refused one may be sent again. */
  private async assertNew(m: Pick<EntityManager, 'query'>, tenantId: string, fingerprint: string) {
    const [used] = await m.query(
      `SELECT 1 FROM trip_photos p WHERE p.tenant_id = $1 AND p.fingerprint = $2 AND (EXISTS (SELECT 1 FROM trip_money x WHERE x.photo_id = p.id AND x.status IN ('waiting','counted')) OR EXISTS (SELECT 1 FROM trip_seals x WHERE x.photo_id = p.id)) LIMIT 1`, [tenantId, fingerprint]);
    if (used) throw TripErrors.photoUsed();
  }

  private async usePhoto(m: EntityManager, s: Shipment, id: string, by: By) {
    const p = await m.findOne(TripPhoto, { where: { id, tenantId: s.tenantId, shipmentId: s.id }, lock: { mode: 'pessimistic_write' } });
    if (!p || p.byUser !== by) throw TripErrors.photoNotFound();
    // Two phones sending the same picture at the same moment wait for each other.
    await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${s.tenantId}:${p.fingerprint}`]);
    await this.assertNew(m, s.tenantId, p.fingerprint);
  }

  async photo(s: Shipment, id: string): Promise<TripPhoto> {
    const [on] = await this.db.query(`SELECT x.id FROM trip_photos x WHERE ${ON_TRIP} AND x.id = $4`, [...tripOf(s), id]);
    const p = on && (await this.db.getRepository(TripPhoto).createQueryBuilder('p').addSelect('p.data').where('p.id = :id', { id }).getOne());
    if (!p) throw TripErrors.photoNotFound();
    return p;
  }

  /** Photos of forms that were never sent. */
  clearUnused() {
    return this.db.query(`DELETE FROM trip_photos p WHERE p.created_at < now() - interval '1 day' AND NOT EXISTS (SELECT 1 FROM trip_money x WHERE x.photo_id = p.id) AND NOT EXISTS (SELECT 1 FROM trip_seals x WHERE x.photo_id = p.id)`);
  }

  // ================================================================= helpers

  private row(s: Shipment, by: By) {
    return { tenantId: s.tenantId, shipmentId: s.id, routeId: s.routeId, byUser: by };
  }

  private record(s: Shipment, by: By, action: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: s.tenantId, actorUserId: by, action, entityType: 'shipment', entityId: s.id, details });
  }
}
