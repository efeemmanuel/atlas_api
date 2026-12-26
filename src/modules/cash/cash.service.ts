/**
 * CashService: money collected at the door, until it is in the office and with the client.
 *
 * Rules:
 *  - What a driver collected stays on their name until two people counted the same amount. The second one isn't told what the first counted.
 *  - What is missing stays on the hand-over until it is paid or let off. The client is still owed all of it: that is the business's loss, not theirs.
 *  - A client is paid only what is in the office: counted twice, or seen in the bank.
 *  - Nothing is deleted. A payment to a client is only taken back, and the owners hear of it.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { AccessService, BranchScope } from '../access/access.service';
import { approvalsOf, needsSecond } from '../access/approvals';
import { holdersOf, ownersOf } from '../access/holders';
import { minus, plus, todayIn } from '../billing/days';
import { NoticesService } from '../notices/notices.service';
import { CashCollection, CashHandover, CashPayout } from './cash.entity';
import { CashErrors } from './cash.errors';
import { CashSummaryQuery, CorrectDto, GiveInDto, ListCashHandoversQuery, ListCollectionsQuery, ListHoldersQuery, ListPayoutsQuery, PayoutDto, SettleShortDto } from './cash.dto';
import { cash, share } from './collect';

const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const named = (id: string, as: string) => `(SELECT full_name FROM users WHERE id = ${id} UNION ALL SELECT full_name FROM platform_admins WHERE id = ${id} LIMIT 1) AS "${as}"`;
const sum = (l: number[]) => l.reduce(plus, 0);
const covers = (scope: BranchScope, branchId: string) => scope === 'all' || scope.includes(branchId);
/** After so many other counts the owners hear of it. */
const DIFFERED = 3;
const UNSEEN = { expected: null, collected: null, feeKept: null, forClient: null, note: null };

@Injectable()
export class CashService {
  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly sequences: SequencesService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
  ) {}

  private async business(tenantId: string): Promise<{ today: string; currency: string; timezone: string }> {
    const [b] = await this.db.query('SELECT timezone, currency FROM organisation_settings WHERE tenant_id = $1', [tenantId]);
    return { today: todayIn(b.timezone), currency: b.currency, timezone: b.timezone };
  }

  // ================================================================== reads

  private where(params: unknown[], scope: BranchScope, branchId: string | undefined, t: string) {
    const add = (v: unknown) => `$${params.push(v)}`;
    return [...(scope === 'all' ? [] : [`${t}.branch_id = ANY(${add(scope)}::uuid[])`]), ...(branchId ? [`${t}.branch_id = ${add(branchId)}`] : [])].map((x) => ` AND ${x}`).join('');
  }
  private page<T>(rows: (T & { total: number })[], q: { page: number; limit: number }) {
    return { data: rows.map(({ total: _t, ...r }) => r), total: rows[0]?.total ?? 0, page: q.page, limit: q.limit };
  }

  async summary(tenantId: string, q: CashSummaryQuery, scope: BranchScope) {
    const { currency } = await this.business(tenantId);
    const p: unknown[] = [tenantId], h: unknown[] = [tenantId];
    const [[a], [b]] = await Promise.all([
      this.db.query(
        `SELECT coalesce(sum(c.collected) FILTER (WHERE c.status = 'driver' AND c.method = 'cash'), 0)::float8 AS held, count(DISTINCT coalesce(c.driver_id::text, c.carrier)) FILTER (WHERE c.status = 'driver' AND c.method = 'cash')::int AS holders,
                coalesce(sum(c.collected) FILTER (WHERE c.status = 'driver' AND c.method = 'transfer'), 0)::float8 AS transfers, count(*) FILTER (WHERE c.status = 'driver' AND c.method = 'transfer')::int AS "transferCount",
                coalesce(sum(c.for_client) FILTER (WHERE c.status = 'office' AND c.payout_id IS NULL), 0)::float8 AS clients, count(DISTINCT c.customer_partner_id) FILTER (WHERE c.status = 'office' AND c.payout_id IS NULL AND c.for_client > 0)::int AS "clientCount"
           FROM cash_collections c WHERE c.tenant_id = $1 ${this.where(p, scope, q.branchId, 'c')}`, p),
      this.db.query(`SELECT count(*) FILTER (WHERE h.status = 'waiting')::int AS waiting, coalesce(sum(h.short), 0)::float8 AS short, count(*) FILTER (WHERE h.short > 0)::int AS "shortCount" FROM cash_handovers h WHERE h.tenant_id = $1 ${this.where(h, scope, q.branchId, 'h')}`, h),
    ]);
    return { currency, ...a, ...b };
  }

  /** Everybody who holds cash, has a transfer to be checked, or still owes something that was missing. */
  async holders(tenantId: string, q: ListHoldersQuery, scope: BranchScope) {
    const p: unknown[] = [tenantId];
    const add = (v: unknown) => `$${p.push(v)}`;
    const own = this.where(p, scope, q.branchId, 'c'), over = own.replaceAll('c.branch_id', 'h.branch_id');
    const rows = await this.db.query(
      `WITH held AS (
         SELECT c.driver_id, c.carrier, c.currency, coalesce(sum(c.collected) FILTER (WHERE c.method = 'cash'), 0)::float8 AS cash, count(*) FILTER (WHERE c.method = 'cash')::int AS deliveries,
                coalesce(sum(c.collected) FILTER (WHERE c.method = 'transfer'), 0)::float8 AS transfers, count(*) FILTER (WHERE c.method = 'transfer')::int AS tc, min(c.created_at) FILTER (WHERE c.method = 'cash') AS since, 0::float8 AS short
           FROM cash_collections c WHERE c.tenant_id = $1 AND c.status = 'driver' ${own} GROUP BY 1, 2, 3
         UNION ALL SELECT h.driver_id, h.carrier, h.currency, 0, 0, 0, 0, NULL, sum(h.short)::float8 FROM cash_handovers h WHERE h.tenant_id = $1 AND h.short > 0 ${over} GROUP BY 1, 2, 3)
       SELECT x.driver_id AS "driverId", x.carrier, coalesce(d.full_name, x.carrier) AS who, x.currency, sum(x.cash)::float8 AS cash, sum(x.deliveries)::int AS deliveries, sum(x.transfers)::float8 AS transfers, sum(x.tc)::int AS "transferCount",
              min(x.since) AS since, sum(x.short)::float8 AS short, count(*) OVER ()::int AS total
         FROM held x LEFT JOIN drivers d ON d.id = x.driver_id AND d.tenant_id = $1 ${q.search ? `WHERE coalesce(d.full_name, x.carrier) ILIKE ${add(like(q.search))}` : ''}
        GROUP BY x.driver_id, x.carrier, d.full_name, x.currency ORDER BY min(x.since) NULLS LAST, who LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`, p);
    return this.page(rows, q);
  }

  async collections(tenantId: string, q: ListCollectionsQuery, scope: BranchScope) {
    const p: unknown[] = [tenantId];
    const add = (v: unknown) => `$${p.push(v)}`;
    let where = this.where(p, scope, q.branchId, 'c');
    if (q.show === 'driver') where += ` AND c.status = 'driver' AND c.method = 'cash'`;
    if (q.show === 'transfer') where += ` AND c.status = 'driver' AND c.method = 'transfer'`;
    if (q.show === 'client') where += ` AND c.status = 'office' AND c.payout_id IS NULL AND c.for_client > 0`;
    if (q.driverId) where += ` AND c.driver_id = ${add(q.driverId)}`;
    if (q.carrier) where += ` AND c.driver_id IS NULL AND c.carrier = ${add(q.carrier)}`;
    if (q.customerPartnerId) where += ` AND c.customer_partner_id = ${add(q.customerPartnerId)}`;
    if (q.shipmentId) where += ` AND c.shipment_id = ${add(q.shipmentId)}`;
    if (q.search) { const s = add(like(q.search)); where += ` AND (s.number ILIKE ${s} OR s.receiver_name ILIKE ${s} OR d.full_name ILIKE ${s} OR c.carrier ILIKE ${s} OR k.name ILIKE ${s})`; }
    const { data, ...rest } = this.page<any>(await this.db.query(`${this.COLLECTIONS} WHERE c.tenant_id = $1 ${where} ORDER BY c.created_at DESC, c.id LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`, p), q);
    // Between the two counts nobody finds the amounts here: the second person counts without knowing them.
    return { ...rest, data: data.map((c) => (c.status === 'handing' ? { ...c, ...UNSEEN } : c)) };
  }
  private readonly COLLECTIONS = `SELECT c.id, c.shipment_id AS "shipmentId", s.number AS shipment, s.receiver_name AS receiver, c.branch_id AS "branchId", c.driver_id AS "driverId", coalesce(d.full_name, c.carrier) AS who, c.customer_partner_id AS "customerPartnerId", k.name AS client, c.currency,
      c.expected::float8 AS expected, c.collected::float8 AS collected, c.method, c.note, c.fee_from AS "feeFrom", c.fee_kept::float8 AS "feeKept", c.for_client::float8 AS "forClient", c.status, c.created_at AS at,
      c.handover_id AS "handoverId", h.number AS handover, c.payout_id AS "payoutId", o.number AS payout, count(*) OVER ()::int AS total
    FROM cash_collections c JOIN shipments s ON s.id = c.shipment_id LEFT JOIN drivers d ON d.id = c.driver_id LEFT JOIN partners k ON k.id = c.customer_partner_id LEFT JOIN cash_handovers h ON h.id = c.handover_id LEFT JOIN cash_payouts o ON o.id = c.payout_id`;

  /** What each client is owed: `ready` is in the office, `coming` is still with drivers or being checked. */
  async clients(tenantId: string, q: ListPayoutsQuery, scope: BranchScope) {
    const p: unknown[] = [tenantId];
    const add = (v: unknown) => `$${p.push(v)}`;
    let where = this.where(p, scope, q.branchId, 'c');
    if (q.customerPartnerId) where += ` AND c.customer_partner_id = ${add(q.customerPartnerId)}`;
    if (q.search) where += ` AND k.name ILIKE ${add(like(q.search))}`;
    return this.page(await this.db.query(
      `SELECT k.id, k.name AS client, c.currency, coalesce(sum(c.for_client) FILTER (WHERE c.status = 'office'), 0)::float8 AS ready, coalesce(sum(c.for_client) FILTER (WHERE c.status <> 'office'), 0)::float8 AS coming,
              count(*) FILTER (WHERE c.status = 'office')::int AS deliveries, min(c.created_at) FILTER (WHERE c.status = 'office') AS since, count(*) OVER ()::int AS total
         FROM cash_collections c JOIN partners k ON k.id = c.customer_partner_id WHERE c.tenant_id = $1 AND c.payout_id IS NULL AND c.for_client > 0 ${where}
        GROUP BY k.id, k.name, c.currency ORDER BY ready DESC, coming DESC, k.name LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`, p), q);
  }

  async handovers(user: AuthUser, q: ListCashHandoversQuery, scope: BranchScope) {
    const p: unknown[] = [user.tenantId];
    const add = (v: unknown) => `$${p.push(v)}`;
    let where = this.where(p, scope, q.branchId, 'h');
    if (q.show === 'waiting') where += ` AND h.status = 'waiting'`;
    if (q.show === 'short') where += ' AND h.short > 0';
    if (q.driverId) where += ` AND h.driver_id = ${add(q.driverId)}`;
    if (q.search) { const s = add(like(q.search)); where += ` AND (h.number ILIKE ${s} OR d.full_name ILIKE ${s} OR h.carrier ILIKE ${s})`; }
    const rows = await this.db.query(`${this.HANDOVERS} WHERE h.tenant_id = $1 ${where} ORDER BY (h.status = 'waiting') DESC, h.created_at DESC LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`, p);
    const { data, ...rest } = this.page<any>(rows, q);
    return { ...rest, data: data.map((h) => this.blind(user, h)) };
  }
  private readonly HANDOVERS = `SELECT h.id, h.number, h.branch_id AS "branchId", h.driver_id AS "driverId", coalesce(d.full_name, h.carrier) AS who, h.currency, h.status, h.expected::float8 AS expected, h.counted::float8 AS counted, h.short::float8 AS short, h.settled, h.note, h.differed,
      h.counted_by AS "countedById", ${named('h.counted_by', 'countedBy')}, h.created_at AS at, ${named('h.confirmed_by', 'confirmedBy')}, coalesce(h.confirmed_by = h.counted_by, false) AS "samePerson", h.confirmed_at AS "confirmedAt", (SELECT count(*)::int FROM cash_collections c WHERE c.handover_id = h.id) AS deliveries, count(*) OVER ()::int AS total
    FROM cash_handovers h LEFT JOIN drivers d ON d.id = h.driver_id`;
  /** Until it was counted twice, only the first person sees amounts: the second would otherwise just say yes. */
  private blind(user: AuthUser, h: any) {
    const hide = h.status === 'waiting' && h.countedById !== user.userId;
    return hide ? { ...h, expected: null, counted: null, note: null } : h;
  }

  async handover(user: AuthUser, id: string, scope: BranchScope) {
    const [h] = await this.db.query(`${this.HANDOVERS} WHERE h.tenant_id = $1 AND h.id = $2`, [user.tenantId, id]);
    if (!h || !covers(scope, h.branchId)) throw CashErrors.handoverNotFound();
    const { total: _t, ...seen } = this.blind(user, h);
    const [held, list, names, alone] = await Promise.all([
      this.access.getAccess(user.tenantId, user.userId),
      this.db.query(`${this.COLLECTIONS} WHERE c.tenant_id = $1 AND c.handover_id = $2 ORDER BY c.created_at`, [user.tenantId, id]),
      this.db.query('SELECT id, full_name AS name FROM users WHERE id = ANY($1::uuid[]) UNION ALL SELECT id, full_name FROM platform_admins WHERE id = ANY($1::uuid[])', [h.settled.map((x: any) => x.by)]),
      this.alone(user.tenantId, h.branchId, h.countedById),
    ]);
    const may = (perm: string) => { const at = held.get(perm); return !!at && covers(at, h.branchId); };
    const hidden = seen.expected === null, waiting = h.status === 'waiting', first = h.countedById === user.userId;
    return {
      ...seen, settled: h.settled.map((x: any) => ({ ...x, by: names.find((n: any) => n.id === x.by)?.name ?? null })),
      collections: list.map(({ total: _n, ...c }: any) => (hidden ? { ...c, ...UNSEEN } : c)),
      you: {
        first, confirm: waiting && may('cash.confirm') && (!first || alone), cancel: waiting && ((first && may('cash.receive')) || may('money.correct')),
        paid: h.short > 0 && may('cash.receive'), letOff: h.short > 0 && may('money.correct'),
      },
    };
  }

  /** Nobody else has to, or could, count it a second time. */
  private async alone(tenantId: string, branchId: string, first: string) {
    return !(await needsSecond(this.db, tenantId, first, 'important')) || !(await holdersOf(this.db, tenantId, 'cash.confirm', branchId)).some((u) => u.id !== first);
  }

  async payouts(tenantId: string, q: ListPayoutsQuery, scope: BranchScope) {
    const p: unknown[] = [tenantId];
    const add = (v: unknown) => `$${p.push(v)}`;
    const inside = this.where(p, scope, q.branchId, 'c');
    let where = inside ? ` AND EXISTS (SELECT 1 FROM cash_collections c WHERE o.collections ? c.id::text AND c.tenant_id = $1 ${inside})` : '';
    if (q.customerPartnerId) where += ` AND o.customer_partner_id = ${add(q.customerPartnerId)}`;
    if (q.search) { const s = add(like(q.search)); where += ` AND (o.number ILIKE ${s} OR k.name ILIKE ${s} OR o.reference ILIKE ${s})`; }
    return this.page(await this.db.query(`${this.PAYOUTS} WHERE o.tenant_id = $1 ${where} ORDER BY o.paid_on DESC, o.number DESC LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`, p), q);
  }
  private readonly PAYOUTS = `SELECT o.id, o.number, o.customer_partner_id AS "customerPartnerId", k.name AS client, o.currency, o.amount::float8 AS amount, o.method, o.reference, o.paid_on::text AS "paidOn", o.note, jsonb_array_length(o.collections) AS deliveries, ${named('o.paid_by', 'paidBy')},
      o.reversed_at AS "reversedAt", ${named('o.reversed_by', 'reversedBy')}, o.reverse_reason AS "reverseReason", count(*) OVER ()::int AS total FROM cash_payouts o JOIN partners k ON k.id = o.customer_partner_id`;

  async payout(tenantId: string, id: string, scope: BranchScope) {
    const [o] = await this.db.query(`${this.PAYOUTS} WHERE o.tenant_id = $1 AND o.id = $2`, [tenantId, id]);
    if (!o) throw CashErrors.payoutNotFound();
    const list = await this.db.query(`${this.COLLECTIONS} WHERE c.tenant_id = $1 AND (SELECT x.collections FROM cash_payouts x WHERE x.id = $2) ? c.id::text ORDER BY c.created_at`, [tenantId, id]);
    if (scope !== 'all' && !list.some((c: any) => covers(scope, c.branchId))) throw CashErrors.payoutNotFound();
    const { total: _t, ...rest } = o;
    return { ...rest, collections: list.map(({ total: _n, ...c }: any) => c) };
  }

  // ================================================================= writes

  /** One count is enough: nobody else is needed, or in a small team it is all there and below the amount the business chose. */
  private async once(user: AuthUser, expected: number, counted: number) {
    const a = await approvalsOf(this.db, user.tenantId, user.userId);
    return a.level === 'none' || (a.level === 'important' && (a.owner || (counted === expected && expected < a.cashFrom)));
  }
  private async toOffice(m: EntityManager, h: CashHandover, by: string | null) {
    Object.assign(h, { status: 'confirmed', confirmedBy: by, confirmedAt: new Date(), short: Math.max(0, minus(h.expected, h.counted)) });
    await m.update(CashCollection, { tenantId: h.tenantId, handoverId: h.id }, { status: 'office' });
    return m.save(h);
  }

  /** The first count. The driver stands beside it; from now on it waits for somebody else, where a second count is needed. */
  async giveIn(user: AuthUser, dto: GiveInDto, scope: BranchScope) {
    const { tenantId } = user;
    if (!dto.driverId && !dto.carrier) throw CashErrors.whoRequired();
    const { currency } = await this.business(tenantId);
    const ids = [...new Set(dto.collections)];
    const h = await this.db.transaction(async (m) => {
      const list = await m.find(CashCollection, { where: { tenantId, id: In(ids) }, lock: { mode: 'pessimistic_write' }, order: { id: 'ASC' } });
      const ok = (c: CashCollection) => c.status === 'driver' && c.method === 'cash' && covers(scope, c.branchId) && (dto.driverId ? c.driverId === dto.driverId : !c.driverId && c.carrier === dto.carrier);
      if (list.length !== ids.length || !list.every(ok)) throw CashErrors.nothingHeld();
      if (list.some((c) => c.branchId !== list[0].branchId)) throw CashErrors.oneBranch();
      const x = await m.save(m.create(CashHandover, {
        tenantId, number: await this.sequences.next(tenantId, 'CSH', m), branchId: list[0].branchId, driverId: dto.driverId ?? null, carrier: dto.driverId ? null : dto.carrier!, currency,
        expected: sum(list.map((c) => c.collected)), counted: dto.counted, countedBy: user.userId, note: dto.note || null,
      }));
      await m.update(CashCollection, { id: In(ids) }, { status: 'handing', handoverId: x.id });
      return (await this.once(user, x.expected, x.counted)) ? this.toOffice(m, x, null) : x;
    });
    await this.record(user, 'cash.counted', h.id, { name: h.number });
    if (h.status === 'confirmed') {
      await this.closed(user, h, 'One person counted');
      return this.handover(user, h.id, scope);
    }
    const others = (await holdersOf(this.db, tenantId, 'cash.confirm', h.branchId)).map((u) => u.id).filter((u) => u !== user.userId);
    await this.notices.tell(tenantId, others, { title: `Cash waits for a second count: ${h.number}`, detail: 'Count it without asking what the first count was.', href: `/today/cash/${h.id}` });
    return this.handover(user, h.id, scope);
  }

  private async held(m: EntityManager, tenantId: string, id: string, scope: BranchScope) {
    const h = await m.findOne(CashHandover, { where: { id, tenantId }, lock: { mode: 'pessimistic_write' } });
    if (!h || !covers(scope, h.branchId)) throw CashErrors.handoverNotFound();
    return h;
  }

  private async closed(user: AuthUser, h: CashHandover, how: string) {
    await this.record(user, 'cash.confirmed', h.id, { name: h.number, amount: h.counted, ...(h.short > 0 && { short: h.short }) });
    if (h.short > 0) await this.tellOwners(user, `${cash(h.short, h.currency)} is missing from ${h.number}`, `${how} ${cash(h.counted, h.currency)}; ${cash(h.expected, h.currency)} was collected.`, `/today/cash/${h.id}`);
  }

  /** The second count. Another amount closes nothing: they count again. */
  async confirm(user: AuthUser, id: string, counted: number, scope: BranchScope) {
    const { h, same } = await this.db.transaction(async (m) => {
      const h = await this.held(m, user.tenantId, id, scope);
      if (h.status !== 'waiting') throw CashErrors.notWaiting(h.number);
      if (h.countedBy === user.userId && !(await this.alone(user.tenantId, h.branchId, user.userId))) throw CashErrors.secondPerson();
      if (counted !== h.counted) return { h: await m.save(Object.assign(h, { differed: h.differed + 1 })), same: false };
      return { h: await this.toOffice(m, h, user.userId), same: true };
    });
    if (!same) {
      const [first] = await this.db.query(`SELECT ${named('$1::uuid', 'name')}`, [h.countedBy]);
      await this.record(user, 'cash.count_differed', id, { name: h.number, times: h.differed });
      if (h.differed === DIFFERED) await this.tellOwners(user, `The counts keep coming out differently: ${h.number}`, `${first.name} counted first. The second count was another one ${DIFFERED} times.`, `/today/cash/${id}`);
      throw CashErrors.countsDiffer(first.name ?? 'the first person');
    }
    await this.closed(user, h, h.countedBy === user.userId ? 'One person counted twice' : 'Two people counted');
    return this.handover(user, id, scope);
  }

  /** The first count was wrong, or the driver took the money along again: it is with the driver as before. */
  async cancel(user: AuthUser, id: string, scope: BranchScope) {
    const held = await this.access.getAccess(user.tenantId, user.userId);
    const h = await this.db.transaction(async (m) => {
      const x = await this.held(m, user.tenantId, id, scope);
      const above = held.get('money.correct');
      if (x.countedBy !== user.userId && !(above && covers(above, x.branchId))) throw CashErrors.handoverNotFound();
      if (x.status !== 'waiting') throw CashErrors.notWaiting(x.number);
      await m.update(CashCollection, { tenantId: user.tenantId, handoverId: id }, { status: 'driver', handoverId: null });
      return m.save(Object.assign(x, { status: 'cancelled' }));
    });
    await this.record(user, 'cash.count_cancelled', id, { name: h.number, counted: h.counted, expected: h.expected });
    return this.handover(user, id, scope);
  }

  /** The driver brought what was missing, or isn't asked for it any more. */
  async settle(user: AuthUser, id: string, dto: SettleShortDto & { kind: 'paid' | 'let_off' }, scope: BranchScope) {
    const h = await this.db.transaction(async (m) => {
      const x = await this.held(m, user.tenantId, id, scope);
      if (!x.short) throw CashErrors.notShort(x.number);
      if (dto.amount > x.short) throw CashErrors.shortTooMuch(cash(x.short, x.currency));
      return m.save(Object.assign(x, { short: minus(x.short, dto.amount), settled: [...x.settled, { kind: dto.kind, amount: dto.amount, note: dto.note || null, by: user.userId, at: new Date().toISOString() }] }));
    });
    await this.record(user, dto.kind === 'paid' ? 'cash.short_paid' : 'cash.short_let_off', id, { name: h.number, amount: dto.amount, reason: dto.note });
    await this.tellOwners(user, `${cash(dto.amount, h.currency)} that was missing from ${h.number} was ${dto.kind === 'paid' ? 'brought' : 'let off'}`, dto.note || 'Nothing was written beside it.', `/today/cash/${id}`);
    return this.handover(user, id, scope);
  }

  /** Somebody looked in the bank. What never came is asked from the driver, like cash. */
  async arrived(user: AuthUser, id: string, arrived: boolean, scope: BranchScope) {
    const c = await this.change(user, id, scope, (x) => {
      if (x.method !== 'transfer') throw CashErrors.notTransfer();
      Object.assign(x, arrived ? { status: 'office' } : { method: 'cash' });
    });
    await this.record(user, arrived ? 'cash.transfer_seen' : 'cash.transfer_missing', id, { name: await this.numberOf(c), amount: c.collected });
    return this.one(user.tenantId, id);
  }

  /** The amount was typed wrong at the door. Only while nobody counted it. */
  async correct(user: AuthUser, id: string, dto: CorrectDto, scope: BranchScope) {
    let before = 0;
    const c = await this.change(user, id, scope, (x) => {
      if (dto.amount > x.expected) throw CashErrors.tooMuch(cash(x.expected, x.currency));
      before = x.collected;
      // The price can't change once money was collected, so what the delivery takes of it is worked out from the same terms.
      return this.db.query('SELECT charge::float8 AS charge FROM shipments WHERE id = $1', [x.shipmentId]).then(([s]) => {
        Object.assign(x, { collected: dto.amount, note: dto.reason, ...share(x.feeFrom, s.charge, dto.amount), status: dto.amount ? 'driver' : 'office' });
      });
    });
    const number = await this.numberOf(c);
    await this.record(user, 'cash.corrected', id, { name: number, before, amount: dto.amount, reason: dto.reason });
    await this.tellOwners(user, `What was collected for ${number} was changed`, `From ${cash(before, c.currency)} to ${cash(dto.amount, c.currency)}: ${dto.reason}`, `/shipments/${c.shipmentId}`);
    return this.one(user.tenantId, id);
  }

  private change(user: AuthUser, id: string, scope: BranchScope, how: (c: CashCollection) => void | Promise<void>) {
    return this.db.transaction(async (m) => {
      const c = await m.findOne(CashCollection, { where: { id, tenantId: user.tenantId }, lock: { mode: 'pessimistic_write' } });
      if (!c || !covers(scope, c.branchId)) throw CashErrors.collectionNotFound();
      if (c.status !== 'driver') throw CashErrors.settled();
      await how(c);
      return m.save(c);
    });
  }
  private async numberOf(c: CashCollection): Promise<string> {
    return (await this.db.query('SELECT number FROM shipments WHERE id = $1', [c.shipmentId]))[0].number;
  }
  private async one(tenantId: string, id: string) {
    const [{ total: _t, ...c }] = await this.db.query(`${this.COLLECTIONS} WHERE c.tenant_id = $1 AND c.id = $2`, [tenantId, id]);
    return c;
  }

  /** Everything in the office for one client goes to them at once. */
  async pay(user: AuthUser, dto: PayoutDto, scope: BranchScope) {
    const { tenantId } = user;
    const { today, currency } = await this.business(tenantId);
    if (dto.paidOn > today) throw CashErrors.future();
    const o = await this.db.transaction(async (m) => {
      // One payment at a time for a client: the second one finds nothing left.
      const list = (await m.find(CashCollection, { where: { tenantId, customerPartnerId: dto.customerPartnerId, status: 'office' }, lock: { mode: 'pessimistic_write' }, order: { id: 'ASC' } })).filter((c) => !c.payoutId && c.forClient > 0 && covers(scope, c.branchId));
      const amount = sum(list.map((c) => c.forClient));
      if (!amount) throw CashErrors.nothingForClient();
      if (amount !== dto.amount) throw CashErrors.payoutChanged(cash(amount, currency));
      if (dto.reference && !dto.confirmDuplicate) {
        const [same] = await m.query('SELECT number FROM cash_payouts WHERE tenant_id = $1 AND lower(reference) = lower($2) AND reversed_at IS NULL LIMIT 1', [tenantId, dto.reference]);
        if (same) throw CashErrors.sameReference(same.number);
      }
      const x = await m.save(m.create(CashPayout, {
        tenantId, number: await this.sequences.next(tenantId, 'CPO', m), customerPartnerId: dto.customerPartnerId, currency, amount, method: dto.method, reference: dto.reference || null, paidOn: dto.paidOn, note: dto.note || null,
        collections: list.map((c) => c.id), paidBy: user.userId,
      }));
      await m.update(CashCollection, { id: In(x.collections) }, { payoutId: x.id });
      return x;
    });
    await this.record(user, 'cash.client_paid', o.id, { name: o.number, amount: o.amount, method: o.method, reference: o.reference });
    return this.payout(tenantId, o.id, scope);
  }

  async reverse(user: AuthUser, id: string, reason: string, scope: BranchScope) {
    await this.payout(user.tenantId, id, scope);
    const o = await this.db.transaction(async (m) => {
      const x = await m.findOneOrFail(CashPayout, { where: { id, tenantId: user.tenantId }, lock: { mode: 'pessimistic_write' } });
      if (x.reversedAt) throw CashErrors.alreadyReversed(x.number);
      await m.update(CashCollection, { tenantId: user.tenantId, payoutId: id }, { payoutId: null });
      return m.save(Object.assign(x, { reversedAt: new Date(), reversedBy: user.userId, reverseReason: reason }));
    });
    await this.record(user, 'cash.payout_reversed', id, { name: o.number, amount: o.amount, reason });
    await this.tellOwners(user, `Payment ${o.number} of ${cash(o.amount, o.currency)} to a client was taken back`, reason, `/today/cash/payments/${id}`);
    return this.payout(user.tenantId, id, scope);
  }

  private async tellOwners(user: AuthUser, title: string, detail: string, href: string) {
    await this.notices.tell(user.tenantId, (await ownersOf(this.db, user.tenantId)).filter((o) => o !== user.userId), { title, detail, href });
  }
  private record(user: AuthUser, action: string, entityId: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'cash', entityId, details });
  }
}
