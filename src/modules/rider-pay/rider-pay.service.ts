/**
 * RiderPayService: what riders are owed for their deliveries, and paying them.
 *
 * Rules:
 *  - The cash a rider holds is never set off against their pay: both are shown, and the money goes its own way over two counts.
 *  - A payment is for everything that has an amount at that moment. A percentage of a delivery without a price waits for the price.
 *  - Nothing is deleted. A payment is only taken back, and the owners hear of it.
 */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { ownersOf } from '../access/holders';
import { plus, todayIn } from '../billing/days';
import { cash } from '../cash/collect';
import { NoticesService } from '../notices/notices.service';
import { EARNED, rateOf } from './earn';
import { ListRiderPayQuery, PayRiderDto, RateDto } from './rider-pay.dto';
import { RiderPayment, RiderRate } from './rider-pay.entity';
import { checkRate, RiderPayErrors } from './rider-pay.errors';

const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const named = (id: string, as: string) => `(SELECT full_name FROM users WHERE id = ${id} UNION ALL SELECT full_name FROM platform_admins WHERE id = ${id} LIMIT 1) AS "${as}"`;

@Injectable()
export class RiderPayService {
  constructor(private readonly db: DataSource, private readonly sequences: SequencesService, private readonly notices: NoticesService, private readonly audit: AuditService) {}

  private within(p: unknown[], scope: BranchScope, branchId: string | undefined, t: string) {
    return `${scope === 'all' ? '' : ` AND ${t}.branch_id = ANY($${p.push(scope)}::uuid[])`}${branchId ? ` AND ${t}.branch_id = $${p.push(branchId)}` : ''}`;
  }
  private page<T>(rows: (T & { total: number })[], q: { page: number; limit: number }) {
    return { data: rows.map(({ total: _t, ...r }) => r), total: rows[0]?.total ?? 0, page: q.page, limit: q.limit };
  }

  /** Everybody who is owed something, or has a delivery that waits for its price. */
  async owed(tenantId: string, q: ListRiderPayQuery, scope: BranchScope) {
    const p: unknown[] = [tenantId];
    let where = this.within(p, scope, q.branchId, 'e');
    if (q.search) where += ` AND d.full_name ILIKE $${p.push(like(q.search))}`;
    return this.page(await this.db.query(
      `SELECT d.id, d.full_name AS who, e.currency, coalesce(sum(${EARNED}), 0)::float8 AS owed, count(${EARNED})::int AS deliveries, count(*) FILTER (WHERE ${EARNED} IS NULL)::int AS unpriced, min(s.delivered_at) AS since,
              (SELECT coalesce(sum(c.collected), 0)::float8 FROM cash_collections c WHERE c.tenant_id = $1 AND c.driver_id = d.id AND c.status = 'driver' AND c.method = 'cash') AS holds,
              (SELECT coalesce(sum(h.short), 0)::float8 FROM cash_handovers h WHERE h.tenant_id = $1 AND h.driver_id = d.id) AS short, count(*) OVER ()::int AS total
         FROM rider_earnings e JOIN shipments s ON s.id = e.shipment_id JOIN drivers d ON d.id = e.driver_id WHERE e.tenant_id = $1 AND e.payment_id IS NULL ${where}
        GROUP BY d.id, d.full_name, e.currency ORDER BY owed DESC, d.full_name LIMIT $${p.push(q.limit)} OFFSET $${p.push((q.page - 1) * q.limit)}`, p), q);
  }

  private async rider(tenantId: string, id: string, scope: BranchScope) {
    const [d] = await this.db.query('SELECT id, full_name AS who, branch_id AS "branchId" FROM drivers WHERE tenant_id = $1 AND id = $2', [tenantId, id]);
    if (!d || (scope !== 'all' && !scope.includes(d.branchId))) throw RiderPayErrors.riderNotFound();
    return d as { id: string; who: string; branchId: string };
  }

  /** One rider: how they are paid, what is owed for what, and what they hold themselves. */
  async one(tenantId: string, id: string, scope: BranchScope) {
    const { who } = await this.rider(tenantId, id, scope);
    const p: unknown[] = [tenantId, id], own = this.within(p, scope, undefined, 'e');
    const [rate, list, [x], payments] = await Promise.all([
      rateOf(this.db, tenantId, id),
      this.db.query(
        `SELECT s.id, s.number, s.receiver_name AS receiver, s.delivered_at AS at, e.how, e.value::float8 AS value, (${EARNED})::float8 AS amount FROM rider_earnings e JOIN shipments s ON s.id = e.shipment_id
          WHERE e.tenant_id = $1 AND e.driver_id = $2 AND e.payment_id IS NULL ${own} ORDER BY s.delivered_at DESC`, p),
      this.db.query(
        `SELECT (SELECT coalesce(sum(collected), 0)::float8 FROM cash_collections WHERE tenant_id = $1 AND driver_id = $2 AND status = 'driver' AND method = 'cash') AS holds, (SELECT coalesce(sum(short), 0)::float8 FROM cash_handovers WHERE tenant_id = $1 AND driver_id = $2) AS short`, [tenantId, id]),
      this.payments(tenantId, { driverId: id, page: 1, limit: 5 }, scope),
    ]);
    const { currency, ...how } = rate;
    const priced = list.filter((l: any) => l.amount !== null);
    return { id, who, currency, rate: how, owed: priced.reduce((n: number, l: any) => plus(n, l.amount), 0), unpriced: list.length - priced.length, deliveries: list, ...x, payments };
  }

  async setRate(user: AuthUser, id: string, dto: RateDto, scope: BranchScope) {
    const { who } = await this.rider(user.tenantId, id, scope);
    const before = await rateOf(this.db, user.tenantId, id), repo = this.db.getRepository(RiderRate), value = dto.how === 'none' ? 0 : (dto.value ?? 0);
    if (dto.how === 'usual') await repo.delete({ tenantId: user.tenantId, driverId: id });
    else {
      checkRate(dto.how, value);
      await repo.upsert({ tenantId: user.tenantId, driverId: id, how: dto.how, value }, ['driverId']);
    }
    await this.record(user, 'rider_pay.rate_changed', id, { name: who, from: before.own ? { how: before.how, value: before.value } : 'usual', to: dto.how === 'usual' ? 'usual' : { how: dto.how, value } });
    return this.one(user.tenantId, id, scope);
  }

  // =============================================================== payments

  private readonly PAYMENTS = `SELECT o.id, o.number, o.driver_id AS "driverId", d.full_name AS who, o.currency, o.amount::float8 AS amount, o.method, o.reference, o.paid_on::text AS "paidOn", o.note, jsonb_array_length(o.deliveries) AS "deliveryCount", ${named('o.paid_by', 'paidBy')},
      o.reversed_at AS "reversedAt", ${named('o.reversed_by', 'reversedBy')}, o.reverse_reason AS "reverseReason", count(*) OVER ()::int AS total FROM rider_payments o JOIN drivers d ON d.id = o.driver_id`;

  async payments(tenantId: string, q: ListRiderPayQuery, scope: BranchScope) {
    const p: unknown[] = [tenantId];
    let where = this.within(p, scope, q.branchId, 'd');
    if (q.driverId) where += ` AND o.driver_id = $${p.push(q.driverId)}`;
    if (q.search) { const s = `$${p.push(like(q.search))}`; where += ` AND (o.number ILIKE ${s} OR d.full_name ILIKE ${s} OR o.reference ILIKE ${s})`; }
    return this.page<any>(await this.db.query(`${this.PAYMENTS} WHERE o.tenant_id = $1 ${where} ORDER BY o.paid_on DESC, o.number DESC LIMIT $${p.push(q.limit)} OFFSET $${p.push((q.page - 1) * q.limit)}`, p), q);
  }

  async payment(tenantId: string, id: string, scope: BranchScope) {
    const p: unknown[] = [tenantId, id];
    const [o] = await this.db.query(`${this.PAYMENTS} WHERE o.tenant_id = $1 AND o.id = $2 ${this.within(p, scope, undefined, 'd')}`, p);
    if (!o) throw RiderPayErrors.paymentNotFound();
    const deliveries = await this.db.query(
      `SELECT s.id, s.number, s.receiver_name AS receiver, s.delivered_at AS at, (x->>'amount')::float8 AS amount FROM rider_payments o CROSS JOIN jsonb_array_elements(o.deliveries) x JOIN shipments s ON s.id = (x->>'shipmentId')::uuid AND s.tenant_id = o.tenant_id
        WHERE o.tenant_id = $1 AND o.id = $2 ORDER BY s.delivered_at`, [tenantId, id]);
    const { total: _t, ...rest } = o;
    return { ...rest, deliveries };
  }

  async pay(user: AuthUser, dto: PayRiderDto, scope: BranchScope) {
    const { tenantId } = user;
    await this.rider(tenantId, dto.driverId, scope);
    const [b] = await this.db.query('SELECT timezone, currency FROM organisation_settings WHERE tenant_id = $1', [tenantId]);
    if (dto.paidOn > todayIn(b.timezone)) throw RiderPayErrors.future();
    const o = await this.db.transaction(async (m) => {
      const p: unknown[] = [tenantId, dto.driverId], own = this.within(p, scope, dto.branchId, 'e');
      // One payment at a time for a rider: the second one finds nothing left.
      const list: { id: string; shipmentId: string; amount: number }[] = (await m.query(
        `SELECT e.id, e.shipment_id AS "shipmentId", (${EARNED})::float8 AS amount FROM rider_earnings e JOIN shipments s ON s.id = e.shipment_id WHERE e.tenant_id = $1 AND e.driver_id = $2 AND e.payment_id IS NULL ${own} ORDER BY e.id FOR UPDATE OF e`, p)).filter((e: any) => e.amount !== null);
      const amount = list.reduce((n, e) => plus(n, e.amount), 0);
      if (!amount) throw RiderPayErrors.nothing();
      if (amount !== dto.amount) throw RiderPayErrors.changed(cash(amount, b.currency));
      if (dto.reference && !dto.confirmDuplicate) {
        const [same] = await m.query('SELECT number FROM rider_payments WHERE tenant_id = $1 AND lower(reference) = lower($2) AND reversed_at IS NULL LIMIT 1', [tenantId, dto.reference]);
        if (same) throw RiderPayErrors.sameReference(same.number);
      }
      const x = await m.save(m.create(RiderPayment, {
        tenantId, number: await this.sequences.next(tenantId, 'RPY', m), driverId: dto.driverId, currency: b.currency, amount, method: dto.method, reference: dto.reference || null, paidOn: dto.paidOn, note: dto.note || null,
        deliveries: list.map((e) => ({ shipmentId: e.shipmentId, amount: e.amount })), paidBy: user.userId,
      }));
      await m.query(`UPDATE rider_earnings e SET payment_id = $1, amount = x.amount FROM (SELECT unnest($2::uuid[]) AS id, unnest($3::numeric[]) AS amount) x WHERE e.id = x.id`, [x.id, list.map((e) => e.id), list.map((e) => e.amount)]);
      return x;
    });
    await this.record(user, 'rider_pay.paid', o.id, { name: o.number, amount: o.amount, method: o.method, reference: o.reference });
    return this.payment(tenantId, o.id, scope);
  }

  /** What it paid for is owed again, worked out afresh. */
  async takeBack(user: AuthUser, id: string, reason: string, scope: BranchScope) {
    await this.payment(user.tenantId, id, scope);
    const o = await this.db.transaction(async (m) => {
      const x = await m.findOneOrFail(RiderPayment, { where: { id, tenantId: user.tenantId }, lock: { mode: 'pessimistic_write' } });
      if (x.reversedAt) throw RiderPayErrors.alreadyReversed(x.number);
      await m.query('UPDATE rider_earnings SET payment_id = NULL, amount = NULL WHERE tenant_id = $1 AND payment_id = $2', [user.tenantId, id]);
      return m.save(Object.assign(x, { reversedAt: new Date(), reversedBy: user.userId, reverseReason: reason }));
    });
    await this.record(user, 'rider_pay.reversed', id, { name: o.number, amount: o.amount, reason });
    await this.notices.tell(user.tenantId, (await ownersOf(this.db, user.tenantId)).filter((x) => x !== user.userId), { title: `Payment ${o.number} of ${cash(o.amount, o.currency)} to a rider was taken back`, detail: reason, href: `/today/pay/${id}` });
    return this.payment(user.tenantId, id, scope);
  }

  private record(user: AuthUser, action: string, entityId: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'rider_pay', entityId, details });
  }
}
