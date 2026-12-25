/**
 * HiresService: vehicles given out, and the money that comes back.
 *
 * Rules:
 *  - A vehicle is with one driver or one client at a time.
 *  - Money is owed from each payment day on. A payment covers the oldest first, and may pay ahead.
 *  - An end date stops the payment days; it never ends the arrangement. Somebody writes down that the vehicle came back.
 *  - A payment is never deleted, only taken back, and what is let off stays on the page. The owners hear of both.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { ownersOf } from '../access/holders';
import { BranchScope } from '../access/access.service';
import { addDays, addMonths, daysBetween, minus, plus, todayIn } from '../billing/days';
import { NoticesService } from '../notices/notices.service';
import { PartnersService } from '../partners/partners.service';
import { VehicleStatus } from '../vehicles/entities/vehicle.entity';
import { VehicleErrors } from '../vehicles/vehicles.errors';
import { VehiclesService } from '../vehicles/vehicles.service';
import { HireCharge, HireEvery, HirePayment, VehicleHire } from './hire.entity';
import { HireErrors } from './hires.errors';
import { ChangeHireDto, EndHireDto, GiveOutDto, HireSummaryQuery, HireTermsDto, ListHiresQuery, PayHireDto } from './hires.dto';

/** How many payment days somebody can pay before they come. */
const AHEAD = 24;
const CHARGES_SHOWN = 120;

/** The nth payment day. The 31st stays the last of a short month. */
export const dueDay = (first: string, every: HireEvery, n: number) => (every === 'day' ? addDays(first, n) : every === 'week' ? addDays(first, 7 * n) : addMonths(first, n));
const cash = (n: number, currency: string) => new Intl.NumberFormat('en-NG', { style: 'currency', currency }).format(n);

/** $2 is today. Late: owed from before today. */
const ROW = `h.id, h.number, h.branch_id AS "branchId", CASE WHEN h.customer_partner_id IS NULL THEN 'driver' ELSE 'client' END AS to,
  coalesce(h.customer_partner_id, h.driver_id) AS "whoId", coalesce(c.name, d.full_name) AS who, v.id AS "vehicleId", v.registration_number AS vehicle, v.type AS "vehicleType",
  h.every, h.amount::float8 AS amount, h.currency, h.starts_on::text AS "startsOn", h.first_due_on::text AS "firstDueOn", h.ends_on::text AS "endsOn", h.status, h.ended_on::text AS "endedOn",
  (h.status = 'running' AND h.ends_on < $2::date) AS "backLate", o.owed, o.late, o."lateSince", coalesce(o.coming, h.next_due_on::text) AS "nextDueOn"`;
const FROM = `vehicle_hires h JOIN vehicles v ON v.id = h.vehicle_id LEFT JOIN partners c ON c.id = h.customer_partner_id LEFT JOIN drivers d ON d.id = h.driver_id
  CROSS JOIN LATERAL (SELECT coalesce(sum(x.amount - x.paid) FILTER (WHERE x.due_on <= $2::date), 0)::float8 AS owed, coalesce(sum(x.amount - x.paid) FILTER (WHERE x.due_on < $2::date), 0)::float8 AS late,
    (min(x.due_on) FILTER (WHERE x.due_on < $2::date))::text AS "lateSince", (min(x.due_on) FILTER (WHERE x.due_on > $2::date))::text AS coming FROM hire_charges x WHERE x.tenant_id = h.tenant_id AND x.hire_id = h.id AND x.status = 'open') o`;

@Injectable()
export class HiresService {
  constructor(
    private readonly db: DataSource,
    private readonly vehicles: VehiclesService,
    private readonly partners: PartnersService,
    private readonly sequences: SequencesService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
  ) {}

  private async business(tenantId: string): Promise<{ today: string; currency: string }> {
    const [b] = await this.db.query('SELECT timezone, currency FROM organisation_settings WHERE tenant_id = $1', [tenantId]);
    return { today: todayIn(b.timezone), currency: b.currency };
  }

  // ================================================================== reads

  private where(params: unknown[], scope: BranchScope, q: HireSummaryQuery, t = 'h') {
    const add = (v: unknown) => `$${params.push(v)}`;
    return [
      ...(scope === 'all' ? [] : [`${t}.branch_id = ANY(${add(scope)}::uuid[])`]),
      ...(q.branchId ? [`${t}.branch_id = ${add(q.branchId)}`] : []),
      ...(q.vehicleId ? [`${t}.vehicle_id = ${add(q.vehicleId)}`] : []),
      ...(q.driverId ? [`${t}.driver_id = ${add(q.driverId)}`] : []),
      ...(q.customerPartnerId ? [`${t}.customer_partner_id = ${add(q.customerPartnerId)}`] : []),
    ].map((x) => ` AND ${x}`).join('');
  }

  async list(tenantId: string, q: ListHiresQuery, scope: BranchScope) {
    const params: unknown[] = [tenantId, (await this.business(tenantId)).today];
    const add = (v: unknown) => `$${params.push(v)}`;
    let where = this.where(params, scope, q);
    if (q.show === 'running' || q.show === 'ended') where += ` AND h.status = '${q.show}'`;
    if (q.show === 'late') where += ' AND o.late > 0';
    if (q.show === 'back') where += ` AND h.status = 'running' AND h.ends_on < $2::date`;
    if (q.search) { const s = add(`%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`); where += ` AND (h.number ILIKE ${s} OR v.registration_number ILIKE ${s} OR c.name ILIKE ${s} OR d.full_name ILIKE ${s})`; }
    const rows: any[] = await this.db.query(
      `SELECT ${ROW}, count(*) OVER ()::int AS total FROM ${FROM} WHERE h.tenant_id = $1 ${where}
        ORDER BY (h.status = 'running') DESC, o.late DESC, h.created_at DESC LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`, params);
    return { data: rows.map(({ total: _t, ...r }) => r), total: rows[0]?.total ?? 0, page: q.page, limit: q.limit };
  }

  /** What is out, what is owed and late (also from those that ended), and what came in this month. */
  async summary(tenantId: string, q: HireSummaryQuery, scope: BranchScope) {
    const { today, currency } = await this.business(tenantId);
    const p: unknown[] = [tenantId, today];
    const [a] = await this.db.query(
      `SELECT count(*) FILTER (WHERE h.status = 'running')::int AS running, count(*) FILTER (WHERE h.status = 'running' AND h.customer_partner_id IS NOT NULL)::int AS clients, count(*)::int AS total,
              count(*) FILTER (WHERE h.status = 'running' AND h.ends_on < $2::date)::int AS back, coalesce(sum(o.owed), 0)::float8 AS owed, coalesce(sum(o.late), 0)::float8 AS late, count(*) FILTER (WHERE o.late > 0)::int AS "lateCount"
         FROM ${FROM} WHERE h.tenant_id = $1 ${this.where(p, scope, q)}`, p);
    const p2: unknown[] = [tenantId, `${today.slice(0, 7)}-01`];
    const [b] = await this.db.query(`SELECT coalesce(sum(m.amount), 0)::float8 AS received FROM hire_payments m JOIN vehicle_hires h ON h.id = m.hire_id WHERE m.tenant_id = $1 AND m.reversed_at IS NULL AND m.paid_on >= $2::date ${this.where(p2, scope, q)}`, p2);
    return { ...a, ...b, currency };
  }

  async get(tenantId: string, id: string, scope: BranchScope) {
    const { today } = await this.business(tenantId);
    const p: unknown[] = [tenantId, today, id];
    const [h] = await this.db.query(
      `SELECT ${ROW}, h.note, h.end_note AS "endNote", h.created_at AS "createdAt", coalesce(u.full_name, a.full_name) AS by, coalesce(u2.full_name, a2.full_name) AS "endedBy",
              CASE WHEN h.customer_partner_id IS NOT NULL AND h.status = 'running' THEN (SELECT json_build_object('id', x.id, 'name', x.full_name) FROM drivers x WHERE x.id = v.assigned_driver_id) END AS "drivenBy"
         FROM ${FROM} LEFT JOIN users u ON u.id = h.created_by LEFT JOIN platform_admins a ON a.id = h.created_by LEFT JOIN users u2 ON u2.id = h.ended_by LEFT JOIN platform_admins a2 ON a2.id = h.ended_by
        WHERE h.tenant_id = $1 AND h.id = $3 ${this.where(p, scope, {})}`, p);
    if (!h) throw HireErrors.notFound();
    const [charges, payments, [sums]] = await Promise.all([
      this.db.query(
        `SELECT x.id, (x.n IS NULL) AS last, x.due_on::text AS "dueOn", x.amount::float8 AS amount, x.paid::float8 AS paid, x.status, (x.status = 'open' AND x.due_on < $2::date) AS late, (x.due_on > $2::date) AS coming, x.let_off_reason AS "letOffReason", coalesce(u.full_name, a.full_name) AS "letOffBy"
           FROM hire_charges x LEFT JOIN users u ON u.id = x.let_off_by LEFT JOIN platform_admins a ON a.id = x.let_off_by WHERE x.tenant_id = $1 AND x.hire_id = $3 ORDER BY x.due_on DESC, x.n DESC NULLS FIRST LIMIT ${CHARGES_SHOWN}`, [tenantId, today, id]),
      this.db.query(
        `SELECT m.id, m.number, m.amount::float8 AS amount, m.method, m.reference, m.paid_on::text AS "paidOn", m.note, m.reversed_at AS "reversedAt", m.reverse_reason AS "reverseReason", coalesce(u.full_name, a.full_name) AS "recordedBy"
           FROM hire_payments m LEFT JOIN users u ON u.id = m.recorded_by LEFT JOIN platform_admins a ON a.id = m.recorded_by WHERE m.tenant_id = $1 AND m.hire_id = $2 ORDER BY m.paid_on DESC, m.number DESC LIMIT ${CHARGES_SHOWN}`, [tenantId, id]),
      this.db.query(
        `SELECT coalesce(sum(paid), 0)::float8 AS paid, coalesce(sum(amount - paid) FILTER (WHERE status = 'let_off'), 0)::float8 AS "letOff", count(*)::int AS days,
                (max(due_on) FILTER (WHERE due_on <= $3::date))::text AS "lastDueOn" FROM hire_charges WHERE tenant_id = $1 AND hire_id = $2`, [tenantId, id, today]),
    ]);
    return { ...h, today, ...sums, charges, payments };
  }

  /** What the terms come to, before anything is saved. */
  async preview(tenantId: string, dto: HireTermsDto) {
    const { today, currency } = await this.business(tenantId);
    this.checkTerms(dto, today);
    const days: string[] = [];
    let total = 0, count = 0, owed = 0;
    for (let n = 0; ; n++) {
      const day = dueDay(dto.firstDueOn, dto.every, n);
      if (dto.endsOn ? day > dto.endsOn || n >= 2000 : day > today && n >= 3) break;
      count++;
      total = plus(total, dto.amount);
      if (day <= today) owed = plus(owed, dto.amount);
      if (days.length < 3) days.push(day);
    }
    return { currency, days, owed, ...(dto.endsOn ? { count, total } : { count: null, total: null }) };
  }

  // ================================================================= writes

  private checkTerms(dto: HireTermsDto, today: string) {
    if (dto.startsOn > today) throw HireErrors.startInFuture();
    if (dto.firstDueOn < dto.startsOn) throw HireErrors.firstBeforeStart();
    if (dto.firstDueOn < addMonths(today, -12)) throw HireErrors.tooLongAgo();
    if (dto.endsOn && dto.endsOn < dto.firstDueOn) throw HireErrors.endBeforeStart();
  }

  async giveOut(user: AuthUser, dto: GiveOutDto, scope: BranchScope) {
    const { tenantId } = user;
    const { today, currency } = await this.business(tenantId);
    if (!dto.customerPartnerId && !dto.driverId) throw HireErrors.whoRequired();
    this.checkTerms(dto, today);
    const vehicle = await this.vehicles.get(tenantId, dto.vehicleId, scope);
    if (vehicle.status === VehicleStatus.RETIRED) throw VehicleErrors.retired(vehicle.registrationNumber);
    if (dto.customerPartnerId) await this.partners.assertActiveCustomer(tenantId, dto.customerPartnerId);
    await this.assertFree(tenantId, vehicle.id, vehicle.registrationNumber);
    // Whoever drives it has it from now on; this also refuses a driver who isn't active or has another one.
    if (dto.driverId) await this.vehicles.assignDriver(user, vehicle.id, { driverId: dto.driverId, move: dto.move }, scope, scope);
    let hire: VehicleHire;
    try {
      hire = await this.db.transaction(async (m) => {
        const h = await m.save(m.create(VehicleHire, {
          tenantId, number: await this.sequences.next(tenantId, 'HIR', m), branchId: vehicle.branchId, vehicleId: vehicle.id, customerPartnerId: dto.customerPartnerId ?? null, driverId: dto.customerPartnerId ? null : dto.driverId!,
          every: dto.every, amount: dto.amount, currency, startsOn: dto.startsOn, firstDueOn: dto.firstDueOn, endsOn: dto.endsOn ?? null, nextDueOn: dto.firstDueOn, nextN: 0, note: dto.note || null, createdBy: user.userId,
        }));
        await this.write(m, h, today);
        return m.save(h);
      });
    } catch (e) {
      // Two people gave it out in the same moment.
      if (e instanceof QueryFailedError && (e as any).driverError?.constraint === 'one_running_hire') await this.assertFree(tenantId, vehicle.id, vehicle.registrationNumber);
      throw e;
    }
    await this.record(user, 'hire.given_out', hire.id, { name: `${vehicle.registrationNumber} (${hire.number})`, amount: hire.amount, every: hire.every });
    return this.get(tenantId, hire.id, scope);
  }

  private async assertFree(tenantId: string, vehicleId: string, reg: string) {
    const [out] = await this.db.query(
      `SELECT coalesce(c.name, d.full_name) AS who FROM vehicle_hires h LEFT JOIN partners c ON c.id = h.customer_partner_id LEFT JOIN drivers d ON d.id = h.driver_id WHERE h.tenant_id = $1 AND h.vehicle_id = $2 AND h.status = 'running'`, [tenantId, vehicleId]);
    if (out) throw HireErrors.alreadyOut(reg, out.who);
  }

  /** Writes the payment days that have come, up to and including `until`, or `atMost` of them. The caller saves the arrangement. */
  private async write(m: EntityManager, h: VehicleHire, until: string, atMost = Infinity): Promise<HireCharge[]> {
    const made: HireCharge[] = [];
    while (h.nextDueOn && h.nextDueOn <= until && made.length < atMost) {
      made.push(m.create(HireCharge, { tenantId: h.tenantId, hireId: h.id, n: h.nextN, dueOn: h.nextDueOn, amount: h.amount, paid: 0, status: 'open' }));
      h.nextN++;
      this.setNext(h);
    }
    return made.length ? m.save(made, { chunk: 200 }) : made;
  }

  private setNext(h: VehicleHire) {
    const next = dueDay(h.firstDueOn, h.every, h.nextN);
    h.nextDueOn = h.status === 'ended' || (h.endsOn && next > h.endsOn) ? null : next;
  }

  /** The arrangement, held for this change, with every payment day that has come written down. */
  private async held(m: EntityManager, tenantId: string, id: string, scope: BranchScope, today: string) {
    const h = await m.findOne(VehicleHire, { where: { id, tenantId }, lock: { mode: 'pessimistic_write' } });
    if (!h || (scope !== 'all' && !scope.includes(h.branchId))) throw HireErrors.notFound();
    await this.write(m, h, today);
    return h;
  }

  /** Every minute or so: payment days that came, in every business that has the feature, by its own date. */
  async tick() {
    const due: { id: string; tenantId: string; today: string }[] = await this.db.query(
      `SELECT h.id, h.tenant_id AS "tenantId", (now() AT TIME ZONE o.timezone)::date::text AS today FROM vehicle_hires h JOIN organisation_settings o ON o.tenant_id = h.tenant_id
         JOIN tenant_modules t ON t.tenant_id = h.tenant_id AND t.module_key = 'hires' AND t.enabled WHERE h.next_due_on <= (now() AT TIME ZONE o.timezone)::date`);
    for (const x of due) await this.db.transaction(async (m) => { await m.save(await this.held(m, x.tenantId, x.id, 'all', x.today)); });
  }

  async change(user: AuthUser, id: string, dto: ChangeHireDto, scope: BranchScope) {
    const { today } = await this.business(user.tenantId);
    const before = await this.db.transaction(async (m) => {
      const h = await this.held(m, user.tenantId, id, scope, today);
      if (h.status === 'ended') throw HireErrors.ended(h.number);
      const old = { name: h.number, amount: h.amount, endsOn: h.endsOn };
      if (dto.note !== undefined) h.note = dto.note || null;
      if (dto.amount !== undefined) h.amount = dto.amount;
      if (dto.endsOn !== undefined && dto.endsOn !== h.endsOn) {
        if (dto.endsOn && dto.endsOn < today) throw HireErrors.endInPast();
        if (dto.endsOn && dto.endsOn < h.firstDueOn) throw HireErrors.endBeforeStart();
        if (dto.endsOn) await this.dropAfter(m, h, dto.endsOn);
        h.endsOn = dto.endsOn;
        this.setNext(h);
      }
      await m.save(h);
      return old;
    });
    const changed = { ...(dto.amount !== undefined && dto.amount !== before.amount && { amountBefore: before.amount, amount: dto.amount }), ...(dto.endsOn !== undefined && dto.endsOn !== before.endsOn && { endsOnBefore: before.endsOn, endsOn: dto.endsOn }) };
    await this.record(user, 'hire.changed', id, { name: before.name, ...changed });
    return this.get(user.tenantId, id, scope);
  }

  /** Payment days after the vehicle came back never were. One that somebody paid for has to be settled first. */
  private async dropAfter(m: EntityManager, h: VehicleHire, day: string) {
    const [{ paid }] = await m.query('SELECT coalesce(sum(paid), 0)::float8 AS paid FROM hire_charges WHERE tenant_id = $1 AND hire_id = $2 AND due_on > $3', [h.tenantId, h.id, day]);
    if (paid > 0) throw HireErrors.paidAhead(cash(paid, h.currency));
    await m.query('DELETE FROM hire_charges WHERE tenant_id = $1 AND hire_id = $2 AND due_on > $3', [h.tenantId, h.id, day]);
    const [{ n }] = await m.query('SELECT coalesce(max(n) + 1, 0)::int AS n FROM hire_charges WHERE hire_id = $1', [h.id]);
    h.nextN = n;
  }

  /** The vehicle came back. What is owed stays owed. */
  async end(user: AuthUser, id: string, dto: EndHireDto, scope: BranchScope) {
    const { today } = await this.business(user.tenantId);
    if (dto.endedOn > today) throw HireErrors.backInFuture();
    const h = await this.db.transaction(async (m) => {
      const x = await this.held(m, user.tenantId, id, scope, today);
      if (x.status === 'ended') throw HireErrors.ended(x.number);
      if (dto.endedOn < x.startsOn) throw HireErrors.backBeforeStart();
      await this.dropAfter(m, x, dto.endedOn);
      if (dto.lastAmount) await m.save(m.create(HireCharge, { tenantId: x.tenantId, hireId: x.id, n: null, dueOn: dto.endedOn, amount: dto.lastAmount, paid: 0, status: 'open' }));
      return m.save(Object.assign(x, { status: 'ended', endedOn: dto.endedOn, endedBy: user.userId, endNote: dto.note || null, nextDueOn: null }));
    });
    // The driver who paid for it doesn't have it any more. One who drove it for a client stays with it.
    const v = await this.vehicles.get(user.tenantId, h.vehicleId);
    if (h.driverId && v.assignedDriverId === h.driverId) await this.vehicles.assignDriver(user, v.id, { driverId: null });
    await this.record(user, 'hire.ended', id, { name: `${v.registrationNumber} (${h.number})`, endedOn: dto.endedOn, days: daysBetween(h.startsOn, dto.endedOn), ...(dto.lastAmount && { lastAmount: dto.lastAmount }) });
    return this.get(user.tenantId, id, scope);
  }

  async pay(user: AuthUser, id: string, dto: PayHireDto, scope: BranchScope) {
    const { today } = await this.business(user.tenantId);
    if (dto.paidOn > today) throw HireErrors.backInFuture();
    const payment = await this.db.transaction(async (m) => {
      const h = await this.held(m, user.tenantId, id, scope, today);
      if (dto.reference && !dto.confirmDuplicate) {
        const [same] = await m.query('SELECT number FROM hire_payments WHERE tenant_id = $1 AND lower(reference) = lower($2) AND reversed_at IS NULL LIMIT 1', [user.tenantId, dto.reference]);
        if (same) throw HireErrors.sameReference(same.number);
      }
      const open = await m.find(HireCharge, { where: { tenantId: user.tenantId, hireId: id, status: 'open' }, order: { dueOn: 'ASC' } });
      const sum = (l: HireCharge[]) => l.reduce((s, c) => plus(s, minus(c.amount, c.paid)), 0);
      // More than is owed pays the next days ahead, as far as they come and not further than a while.
      let ahead = open.filter((c) => c.dueOn > today).length;
      while (sum(open) < dto.amount && ahead < AHEAD) {
        const [next] = await this.write(m, h, '9999-12-31', 1);
        if (!next) break;
        open.push(next);
        ahead++;
      }
      const most = sum(open);
      if (!most) throw HireErrors.nothingOwed();
      if (dto.amount > most) throw HireErrors.tooMuchMoney(cash(most, h.currency));
      let left = dto.amount;
      const parts: HirePayment['parts'] = [];
      for (const c of open) {
        if (left <= 0) break;
        const amount = Math.min(left, minus(c.amount, c.paid));
        parts.push({ chargeId: c.id, amount });
        left = minus(left, amount);
        c.paid = plus(c.paid, amount);
        if (c.paid >= c.amount) c.status = 'paid';
        await m.save(c);
      }
      await m.save(h);
      return m.save(m.create(HirePayment, {
        tenantId: user.tenantId, number: await this.sequences.next(user.tenantId, 'HPY', m), hireId: id, amount: dto.amount, method: dto.method, reference: dto.reference || null, paidOn: dto.paidOn, note: dto.note || null, parts, recordedBy: user.userId,
      }));
    });
    await this.record(user, 'hire.paid', id, { name: payment.number, amount: payment.amount, method: payment.method, reference: payment.reference });
    return { ...(await this.get(user.tenantId, id, scope)), paymentNumber: payment.number };
  }

  async reverse(user: AuthUser, id: string, paymentId: string, reason: string, scope: BranchScope) {
    const { today } = await this.business(user.tenantId);
    const { p, h } = await this.db.transaction(async (m) => {
      const h = await this.held(m, user.tenantId, id, scope, today);
      const p = await m.findOne(HirePayment, { where: { id: paymentId, hireId: id, tenantId: user.tenantId } });
      if (!p) throw HireErrors.paymentNotFound();
      if (p.reversedAt) throw HireErrors.alreadyReversed(p.number);
      for (const part of p.parts) {
        const c = await m.findOneByOrFail(HireCharge, { id: part.chargeId, tenantId: user.tenantId });
        c.paid = minus(c.paid, part.amount);
        if (c.status === 'paid') c.status = 'open';
        await m.save(c);
      }
      await m.save(h);
      return { h, p: await m.save(Object.assign(p, { reversedAt: new Date(), reversedBy: user.userId, reverseReason: reason })) };
    });
    await this.record(user, 'hire.payment_reversed', id, { name: p.number, amount: p.amount, reason });
    await this.tellOwners(user, `Payment ${p.number} of ${cash(p.amount, h.currency)} was taken back`, reason, id);
    return this.get(user.tenantId, id, scope);
  }

  /** The bike was in the workshop, somebody was ill: what is still open on one payment day isn't asked for. */
  async letOff(user: AuthUser, id: string, chargeId: string, reason: string, scope: BranchScope) {
    const { h, c } = await this.charge(user, id, chargeId, scope, (x) => {
      if (x.status !== 'open') throw HireErrors.notOpen();
      Object.assign(x, { status: 'let_off', letOffBy: user.userId, letOffReason: reason });
    });
    const left = cash(minus(c.amount, c.paid), h.currency);
    await this.record(user, 'hire.let_off', id, { name: h.number, dueOn: c.dueOn, amount: minus(c.amount, c.paid), reason });
    await this.tellOwners(user, `${left} on ${h.number} was let off`, reason, id);
    return this.get(user.tenantId, id, scope);
  }

  async askAgain(user: AuthUser, id: string, chargeId: string, scope: BranchScope) {
    const { h, c } = await this.charge(user, id, chargeId, scope, (x) => {
      if (x.status !== 'let_off') throw HireErrors.notLetOff();
      Object.assign(x, { status: 'open', letOffBy: null, letOffReason: null });
    });
    await this.record(user, 'hire.asked_again', id, { name: h.number, dueOn: c.dueOn, amount: minus(c.amount, c.paid) });
    return this.get(user.tenantId, id, scope);
  }

  private charge(user: AuthUser, id: string, chargeId: string, scope: BranchScope, change: (c: HireCharge) => void) {
    return this.db.transaction(async (m) => {
      const h = await this.held(m, user.tenantId, id, scope, (await this.business(user.tenantId)).today);
      const c = await m.findOne(HireCharge, { where: { id: chargeId, hireId: id, tenantId: user.tenantId } });
      if (!c) throw HireErrors.chargeNotFound();
      change(c);
      await m.save(h);
      return { h, c: await m.save(c) };
    });
  }

  private async tellOwners(user: AuthUser, title: string, detail: string, id: string) {
    await this.notices.tell(user.tenantId, (await ownersOf(this.db, user.tenantId)).filter((o) => o !== user.userId), { title, detail, href: `/vehicles/given-out/${id}` });
  }

  private record(user: AuthUser, action: string, entityId: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'vehicle_hire', entityId, details });
  }
}
