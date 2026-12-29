/**
 * ClientLinksService: a client's own page. Who may open it: client-access.ts.
 *   page                   today in numbers, their deliveries on a map and in a list; after signing in also what they owe and what was collected
 *   days / day / file      the days before, and an Excel file
 *   follow                 one of their deliveries: where it is, what happened, its code; ready, came, regular: what they answer about it
 *   share                  a page of one delivery for their own customer
 *   ask / withdraw         they send deliveries, and take back what nobody answered yet
 *   waiting                what clients sent, for the office
 *   accept / refuse        accepting makes the deliveries, all of them or none
 */
import { openLink } from '../../common/link-key';
import { NEXT, UNSURE } from '../tracking/crew';
import type { Step } from '../tracking/recent';
import { HttpException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { holdersOf } from '../access/holders';
import { writeXlsx } from '../../common/bulk/spreadsheet';
import { addDays, plus } from '../billing/days';
import { CashErrors } from '../cash/cash.errors';
import { DeliveryUpdatesService } from '../delivery-updates/delivery-updates.service';
import { DELIVERIES } from '../invoices/deliveries';
import { NoticesService } from '../notices/notices.service';
import { Partner } from '../partners/entities/partner.entity';
import { SettingsService } from '../settings/settings.service';
import { ShipmentsService } from '../shipments/shipments.service';
import { ReadyDto } from '../delivery-updates/ready.dto';
import { toldTo } from '../delivery-updates/told-to';
import { asksCode, proofOf } from '../pod/code';
import { DEFAULT_OPERATIONAL_SETTINGS } from '../settings/entities/organisation-settings.entity';
import { text } from '../templates/mail';
import { SILENT_MINUTES } from '../tracking/tracking.service';
import { ClientAccessService, Owner } from './client-access';
import { PROOF, stepsOf } from './client-steps';
import { DeliveryRequest } from './client-link.entity';
import { AcceptRequestsDto, RequestDto } from './client-links.dto';
import { ClientLinkErrors } from './client-links.errors';

/** How far back the days go, and the most of each. */
const HISTORY_DAYS = 90, MOST = 300, MOST_WAITING = 100;
const ENDED = ['delivered', 'returned', 'cancelled'];
const SAYS: Record<string, string> = { draft: 'Accepted', assigned: 'Accepted', ready: 'Accepted', dispatched: 'On the way', in_transit: 'On the way', delivered: 'Delivered', delivery_failed: "Couldn't deliver", returned: 'Brought back' };

interface Mine { id: string; number: string; status: string; receiver: string | null; place: string; dueBy: string | null; sentAt: Date | null; deliveredAt: Date | null; createdAt: Date; endedAt: Date | null; charge: number | null; collectGoods: number | null; forClient: number | null; rider: string; vehicleType: string | null; day: string; proof: string | null }
interface Live { id: string; next: boolean; arrivesAt: Date | null; lat: number | null; lng: number | null; heading: number | null; recent: Step[] | null; seenAt: Date | null; toLat: number | null; toLng: number | null }
/** A price only for whoever signed in. */
const plain = ({ charge, collectGoods, forClient, ...r }: Mine, money: boolean) => ({ ...r, how: PROOF[r.proof ?? ''] ?? null, ...(money && { charge, collectGoods, forClient }) });

@Injectable()
export class ClientLinksService {
  constructor(
    private readonly db: DataSource,
    private readonly access: ClientAccessService,
    private readonly shipments: ShipmentsService,
    private readonly updates: DeliveryUpdatesService,
    private readonly settings: SettingsService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
  ) {}

  // ============================================================= the client's page

  /** Every delivery of a client with the day it belongs to: when it ended, today while it is out or waits, or the later day it is planned for. */
  private mine(o: Owner, more: string, params: unknown[] = [], what = 'x.*') {
    return this.db.query(
      `SELECT ${what} FROM (
        SELECT s.id, s.number, s.status::text AS status, s.receiver_name AS receiver, concat_ws(', ', s.destination_address->>'line1', s.destination_address->>'city') AS place, s.expected_delivery_to::text AS "dueBy",
               s.dispatched_at AS "sentAt", s.delivered_at AS "deliveredAt", s.created_at AS "createdAt", e.at AS "endedAt", s.charge::float8 AS charge, s.collect_goods::float8 AS "collectGoods", k.for_client::float8 AS "forClient",
               split_part(coalesce(d.full_name, s.truck_driver, ''), ' ', 1) AS rider, coalesce(v.type::text, s.truck_type) AS "vehicleType",
               (CASE WHEN s.status = 'delivered' THEN (coalesce(s.delivered_at, e.at) AT TIME ZONE $3)::date WHEN s.status IN ('returned','delivery_failed') THEN (coalesce(e.at, s.updated_at) AT TIME ZONE $3)::date
                     WHEN s.status IN ('dispatched','in_transit') THEN $4::date ELSE greatest($4::date, s.expected_delivery_to) END)::text AS day,
               (SELECT r.proof_method FROM custody_records r WHERE r.tenant_id = s.tenant_id AND r.shipment_id = s.id AND r.kind = 'delivered' ORDER BY r.recorded_at DESC LIMIT 1) AS proof
          FROM shipments s LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = s.tenant_id LEFT JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = s.tenant_id
          LEFT JOIN cash_collections k ON k.shipment_id = s.id AND k.tenant_id = s.tenant_id
          LEFT JOIN LATERAL (SELECT max(z.occurred_at) AS at FROM shipment_events z WHERE z.tenant_id = s.tenant_id AND z.shipment_id = s.id AND z.to_status = s.status::text) e ON true
         WHERE s.tenant_id = $1 AND s.customer_partner_id = $2 AND s.status <> 'cancelled') x WHERE ${more}`, [o.tenantId, o.partnerId, o.timezone, o.today, ...params]);
  }

  /** The dashboard: today first. Money and the days before only for somebody who signed in. */
  async page(token: string, sessions?: string) {
    const o = await this.access.owner(token, sessions);
    const business = { name: o.business, logoUrl: o.logoUrl, brandColor: o.brandColor, phone: o.phone, email: o.email, timezone: o.timezone, country: o.country, currency: o.currency };
    if (!o.signed && !o.open) return { signIn: true as const, business };
    const ours = [o.tenantId, o.partnerId];
    const [rows, live, requests, [{ collectedToday }], usual, money]: [Mine[], Live[], object[], { collectedToday: number }[], Awaited<ReturnType<ShipmentsService['usual']>>, object | null] = await Promise.all([
      // What couldn't be delivered stays here until it is settled.
      this.mine(o, `x.day >= $4::text OR x.status = 'delivery_failed' ORDER BY x.day, CASE x.status WHEN 'delivery_failed' THEN 0 WHEN 'dispatched' THEN 1 WHEN 'in_transit' THEN 1 WHEN 'delivered' THEN 3 WHEN 'returned' THEN 3 ELSE 2 END, coalesce(x."deliveredAt", x."createdAt") DESC LIMIT ${MOST}`),
      this.db.query(
        `SELECT s.id, ${NEXT} AS next, CASE WHEN ${UNSURE} = 0 THEN a.arrives_at END AS "arrivesAt", p.latitude::float8 AS lat, p.longitude::float8 AS lng, p.heading, p.recent, p.seen_at AS "seenAt", (s.destination_address->>'latitude')::float8 AS "toLat", (s.destination_address->>'longitude')::float8 AS "toLng"
           FROM shipments s LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.checked_at > now() - interval '20 minutes'
           LEFT JOIN LATERAL (SELECT q.* FROM vehicle_positions q WHERE q.tenant_id = s.tenant_id AND (q.shipment_id = s.id OR q.vehicle_id = s.vehicle_id) AND q.seen_at >= s.dispatched_at AND q.seen_at > now() - $3 * interval '1 minute' ORDER BY q.seen_at DESC LIMIT 1) p ON true
          WHERE s.tenant_id = $1 AND s.customer_partner_id = $2 AND s.status IN ('dispatched','in_transit') LIMIT ${MOST}`, [...ours, SILENT_MINUTES]),
      this.db.query(
        `SELECT id, details, status, reason, created_at AS at FROM delivery_requests
          WHERE tenant_id = $1 AND partner_id = $2 AND (status = 'waiting' OR (status = 'refused' AND decided_at > now() - interval '7 days')) ORDER BY created_at DESC LIMIT ${MOST}`, ours),
      this.db.query(`SELECT coalesce(sum(for_client), 0)::float8 AS "collectedToday" FROM cash_collections WHERE tenant_id = $1 AND customer_partner_id = $2 AND (created_at AT TIME ZONE $3)::date = $4::date`, [...ours, o.timezone, o.today]),
      this.shipments.usual(o.tenantId, o.partnerId),
      o.signed ? this.money(o) : null,
    ]);
    const codes = this.givesCode(o);
    const deliveries = rows.map((r) => {
      const l = live.find((x) => x.id === r.id);
      return {
        ...plain(r, o.signed), today: r.day <= o.today, arrivesAt: l?.arrivesAt ?? null,
        position: l?.lat != null && l.next && o.settings?.riderOnMap !== false ? { latitude: l.lat, longitude: l.lng!, heading: l.heading, recent: l.recent, seenAt: l.seenAt! } : null,
        destination: l?.toLat != null && l.toLng != null ? { latitude: l.toLat, longitude: l.toLng } : null,
        code: codes && !ENDED.includes(r.status) ? this.updates.code(r.id) : null,
      };
    });
    const now = deliveries.filter((d) => d.today), count = (...s: string[]) => now.filter((d) => s.includes(d.status)).length;
    return {
      business, client: o.name, today: o.today, signed: o.signed, openUntil: o.signed ? null : o.openUntil,
      counts: { all: now.length, onTheWay: count('dispatched', 'in_transit'), delivered: count('delivered'), failed: count('delivery_failed', 'returned'), collected: collectedToday },
      deliveries, requests, may: this.may(o),
      /** What they owe the business, and what the business collected for them and still has to pay out. Null: only after signing in. */
      money,
      usual: { feeFrom: (!this.may(o).cash && ['receiver', 'goods'].includes(usual.feeFrom ?? '') ? null : usual.feeFrom) ?? o.settings?.feeFrom ?? 'paid', pickup: usual.pickup },
    };
  }

  /** What the business has switched on for its clients. */
  private may(o: Owner) {
    const s = { ...DEFAULT_OPERATIONAL_SETTINGS, ...o.settings };
    return { send: s.clientRequests, share: s.customerLinks, cash: s.cashAtDoor };
  }

  /** The client has the codes, unless Atlas gives them to receivers itself. */
  private givesCode(o: Owner) {
    return toldTo(o.settings) === 'client' && asksCode(proofOf({ ...DEFAULT_OPERATIONAL_SETTINGS, ...o.settings }));
  }

  private async money(o: Owner) {
    const ours = [o.tenantId, o.partnerId];
    const [invoices, [notBilled], [collected]] = await Promise.all([
      this.db.query(
        `SELECT number, (total - paid)::float8 AS "left", due_on::text AS "dueOn", due_on < $3::date AS late, share_locked AS token FROM sales_invoices
          WHERE tenant_id = $1 AND customer_partner_id = $2 AND status = 'open' ORDER BY due_on, number LIMIT 50`, [...ours, o.today]),
      this.db.query(`SELECT coalesce(sum(d.left_over), 0)::float8 AS amount, count(*)::int AS count FROM (${DELIVERIES} AND s.status::text = 'delivered' AND s.customer_partner_id = $2) d WHERE d.left_over > 0`, ours),
      this.db.query(
        `SELECT coalesce(sum(for_client) FILTER (WHERE status = 'office'), 0)::float8 AS ready, coalesce(sum(for_client) FILTER (WHERE status <> 'office'), 0)::float8 AS coming
           FROM cash_collections WHERE tenant_id = $1 AND customer_partner_id = $2 AND payout_id IS NULL`, ours),
    ]);
    return { owes: { total: (invoices as { left: number }[]).reduce((sum, i) => plus(sum, i.left), notBilled.amount) as number, invoices: (invoices as { token: string | null }[]).map((i) => ({ ...i, token: i.token && openLink(i.token) })), notBilled }, collected };
  }

  // ------------------------------------------------------------- the days before

  /** The days that had something, the newest first. */
  async days(token: string, sessions?: string) {
    const o = await this.signed(token, sessions);
    return {
      today: o.today, from: addDays(o.today, -HISTORY_DAYS),
      data: await this.mine(o, `x.day < $4::text AND x.day >= $5 AND x.status IN ('delivered','returned','delivery_failed') GROUP BY x.day ORDER BY x.day DESC`, [addDays(o.today, -HISTORY_DAYS)],
        `x.day, count(*)::int AS "all", count(*) FILTER (WHERE x.status = 'delivered')::int AS delivered, count(*) FILTER (WHERE x.status <> 'delivered')::int AS failed, coalesce(sum(x."forClient"), 0)::float8 AS collected`),
    };
  }
  async day(token: string, day: string, sessions?: string) {
    const o = await this.signed(token, sessions);
    if (day < addDays(o.today, -HISTORY_DAYS)) throw ClientLinkErrors.tooManyLines();
    const rows: Mine[] = await this.mine(o, `x.day = $5 ORDER BY coalesce(x."deliveredAt", x."endedAt", x."createdAt") LIMIT ${MOST}`, [day]);
    return { day, data: rows.map((r) => plain(r, true)) };
  }
  private async signed(token: string, sessions?: string) {
    const o = await this.access.owner(token, sessions);
    if (!o.signed) throw ClientLinkErrors.signIn();
    return o;
  }

  /** Their deliveries as an Excel file: today, or days they choose after signing in. */
  async file(token: string, q: { from?: string; to?: string }, sessions?: string) {
    const o = await this.access.let(token, sessions), from = q.from ?? o.today, to = q.to ?? q.from ?? o.today;
    if (!o.signed && (from !== o.today || to !== o.today)) throw ClientLinkErrors.signIn();
    if (to < from || addDays(from, HISTORY_DAYS + 2) < to) throw ClientLinkErrors.tooManyLines();
    const rows: Mine[] = await this.mine(o, `x.day BETWEEN $5 AND $6 ORDER BY x.day, x.number LIMIT 10000`, [from, to]);
    const time = (d: Date | null) => (d ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: o.timezone }).format(new Date(d)) : '');
    const price = `Price (${o.currency})`, collected = `Collected for you (${o.currency})`;
    const headings = ['Day', 'Delivery', 'Goes to', 'Address', 'Status', 'Rider', 'Set off', 'Delivered', 'How', ...(o.signed ? [price, collected] : [])];
    const lines = rows.map((r) => ({
      Day: r.day, Delivery: r.number, 'Goes to': r.receiver ?? '', Address: r.place, Status: SAYS[r.status] ?? r.status, Rider: r.rider, 'Set off': time(r.sentAt), Delivered: time(r.deliveredAt), How: PROOF[r.proof ?? ''] ?? '',
      ...(o.signed && { [price]: String(r.charge ?? ''), [collected]: String(r.forClient ?? '') }),
    })) as Record<string, string>[];
    return { name: `deliveries-${from}${to !== from ? `-to-${to}` : ''}.xlsx`, buffer: await writeXlsx(headings, lines, 'Deliveries', o.signed ? [price, collected] : []) };
  }

  // ------------------------------------------------------------- one of them

  async follow(token: string, shipmentId: string, sessions?: string) {
    const { o, receiver } = await this.own(token, shipmentId, sessions);
    const [page, steps] = await Promise.all([
      toldTo(o.settings) === 'client' ? this.updates.withCode(shipmentId, o.signed) : this.updates.pageForSender(shipmentId, o.signed),
      stepsOf(this.db, o.tenantId, shipmentId, (lat, lng) => this.updates.placeName(lat, lng)),
    ]);
    return { ...page, receiver, steps, mayShare: this.may(o).share };
  }
  /** A page of this one delivery to send to their own customer, and the words to go with it. The code is in the words, never on that page. */
  async share(token: string, shipmentId: string, sessions?: string) {
    const { o, receiver, phone, status } = await this.own(token, shipmentId, sessions);
    if (!this.may(o).share) throw ClientLinkErrors.noSharing();
    const { url } = await this.updates.shareLink(shipmentId, o.tenantId);
    return { url, phone, words: await text(this.db, o.tenantId, 'sms.share', { customer: receiver?.split(' ')[0] ?? 'there', client: o.name, link: url, code: this.givesCode(o) && !ENDED.includes(status) ? this.updates.code(shipmentId) : null }) };
  }
  /** The client answers for their customer, unless Atlas asks the receiver itself. */
  async answer(token: string, shipmentId: string, sessions: string | undefined, say: (id: string) => Promise<void>) {
    const { o } = await this.own(token, shipmentId, sessions);
    if (toldTo(o.settings) !== 'client') throw ClientLinkErrors.requestNotFound();
    await say(shipmentId);
    return this.follow(token, shipmentId, sessions);
  }
  ready = (token: string, id: string, dto: ReadyDto, sessions?: string) => this.answer(token, id, sessions, (x) => this.updates.readyFor(x, dto));
  came = (token: string, id: string, came: boolean, sessions?: string) => this.answer(token, id, sessions, (x) => this.updates.cameFor(x, came));
  regular = (token: string, id: string, on: boolean, sessions?: string) => this.answer(token, id, sessions, (x) => this.updates.regularFor(x, on));

  private async own(token: string, shipmentId: string, sessions?: string) {
    const o = await this.access.let(token, sessions);
    const [mine] = await this.db.query('SELECT receiver_name AS receiver, receiver_phone AS phone, status::text AS status FROM shipments WHERE id = $1 AND tenant_id = $2 AND customer_partner_id = $3', [shipmentId, o.tenantId, o.partnerId]);
    if (!mine) throw ClientLinkErrors.deliveryNotFound();
    return { o, ...(mine as { receiver: string | null; phone: string | null; status: string }) };
  }

  async ask(token: string, deliveries: RequestDto[], sessions?: string) {
    const o = await this.access.let(token, sessions);
    if (!this.may(o).send) throw ClientLinkErrors.noRequests();
    if (!o.branchId) throw ClientLinkErrors.noBranch();
    const branchId = o.branchId;
    deliveries.forEach((d, i) => this.check(o, d, i, deliveries.length));
    await this.db.transaction(async (m) => {
      // One at a time per client, so the limit holds.
      await m.query('SELECT 1 FROM client_links WHERE id = $1 FOR UPDATE', [o.linkId]);
      if ((await m.countBy(DeliveryRequest, { tenantId: o.tenantId, partnerId: o.partnerId, status: 'waiting' })) + deliveries.length > MOST_WAITING) throw ClientLinkErrors.tooMany();
      await m.save(deliveries.map((details) => m.create(DeliveryRequest, { tenantId: o.tenantId, partnerId: o.partnerId, branchId, details })));
    });
    const people = (await holdersOf(this.db, o.tenantId, 'shipments.manage', branchId)).map((h) => h.id);
    await this.notices.tell(o.tenantId, people, {
      title: deliveries.length === 1 ? `${o.name} sent a delivery` : `${o.name} sent ${deliveries.length} deliveries`,
      detail: `${deliveries.slice(0, 3).map((d) => `${d.receiverName}, ${d.address.city || d.address.line1}`).join('; ')}. Accept or refuse.`, href: '/today/requests',
    });
    return { sent: deliveries.length };
  }

  /** Mistakes are said now, to whoever typed them, and not to the office later. */
  private check(o: Owner, d: RequestDto, i: number, of: number) {
    try {
      if (d.deliverOn && d.deliverOn < o.today) throw ClientLinkErrors.dayPast();
      if (!this.may(o).cash && (d.collectGoods || d.feeFrom === 'goods' || d.feeFrom === 'receiver')) throw CashErrors.off();
      if (d.feeFrom === 'goods' && !d.collectGoods) throw CashErrors.goodsNeeded();
      d.receiverPhone = this.settings.normalisePhone(d.receiverPhone, o.country)!;
    } catch (e) {
      if (of === 1 || !(e instanceof HttpException)) throw e;
      throw ClientLinkErrors.rowWrong(i + 1, d.receiverName, reasonOf(e));
    }
  }

  async withdraw(token: string, id: string, sessions?: string) {
    const o = await this.access.let(token, sessions);
    const { affected } = await this.db.getRepository(DeliveryRequest).update({ id, tenantId: o.tenantId, partnerId: o.partnerId, status: 'waiting' }, { status: 'withdrawn', decidedAt: new Date() });
    if (!affected) throw ClientLinkErrors.decided();
    return { withdrawn: true };
  }

  // ============================================================= the office answers

  async waiting(tenantId: string, branchId: string | undefined, scope: BranchScope) {
    const data = await this.db.query(
      `SELECT r.id, r.branch_id AS "branchId", r.partner_id AS "clientId", c.name AS client, r.details, r.created_at AS at
         FROM delivery_requests r JOIN partners c ON c.id = r.partner_id AND c.tenant_id = r.tenant_id
        WHERE r.tenant_id = $1 AND r.status = 'waiting' AND ($2::uuid[] IS NULL OR r.branch_id = ANY($2)) AND ($3::uuid IS NULL OR r.branch_id = $3) ORDER BY c.name, r.created_at LIMIT 300`,
      [tenantId, scope === 'all' ? null : scope, branchId ?? null],
    );
    return { data, total: data.length };
  }

  /** Taken from the list by one person at a time. */
  private async take(m: EntityManager, tenantId: string, ids: string[], scope: BranchScope) {
    const rows = await m.find(DeliveryRequest, { where: { tenantId, id: In(ids), ...(scope !== 'all' && { branchId: In(scope) }) }, order: { createdAt: 'ASC', id: 'ASC' }, lock: { mode: 'pessimistic_write' } });
    if (rows.length !== ids.length) throw ClientLinkErrors.requestNotFound();
    if (rows.some((r) => r.status !== 'waiting')) throw ClientLinkErrors.decided();
    return rows;
  }

  async accept(user: AuthUser, dto: AcceptRequestsDto, scope: BranchScope) {
    await this.shipments.assertBranch(user.tenantId, dto.branchId, scope);
    const made = await this.db.transaction(async (m) => {
      const done: { id: string; number: string; client: string }[] = [];
      const asks = await this.take(m, user.tenantId, dto.ids, scope);
      // The clients' names once, not again for every request.
      const names = new Map((await m.findBy(Partner, { tenantId: user.tenantId, id: In([...new Set(asks.map((r) => r.partnerId))]) })).map((p) => [p.id, p.name]));
      for (const r of asks) {
        const { feeFrom, ...asked } = r.details;
        try {
          const s = await this.shipments.createIn(m, user, { ...asked, branchId: dto.branchId, customerId: r.partnerId, deliverOn: dto.deliverOn ?? asked.deliverOn, charge: dto.charge, feeFrom: dto.feeFrom ?? feeFrom });
          await m.update(DeliveryRequest, r.id, { status: 'accepted', shipmentId: s.id, decidedBy: user.userId, decidedAt: new Date() });
          done.push({ id: s.id, number: s.number, client: names.get(r.partnerId) ?? '' });
        } catch (e) {
          if (dto.ids.length === 1 || !(e instanceof HttpException)) throw e;
          throw ClientLinkErrors.rowWrong(done.length + 1, asked.receiverName, reasonOf(e));
        }
      }
      return done;
    });
    for (const s of made) await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'delivery_request.accepted', entityType: 'shipment', entityId: s.id, details: { name: s.client, delivery: s.number } });
    return { count: made.length, deliveries: made.map(({ id, number }) => ({ id, number })) };
  }

  async refuse(user: AuthUser, id: string, reason: string, scope: BranchScope) {
    const partnerId = await this.db.transaction(async (m) => {
      const [r] = await this.take(m, user.tenantId, [id], scope);
      await m.update(DeliveryRequest, id, { status: 'refused', reason, decidedBy: user.userId, decidedAt: new Date() });
      return r.partnerId;
    });
    const c = await this.db.getRepository(Partner).findOneByOrFail({ id: partnerId });
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'delivery_request.refused', entityType: 'partner', entityId: partnerId, details: { name: c.name } });
    return { refused: true };
  }
}

const reasonOf = (e: HttpException) => (e.getResponse() as { message?: string }).message ?? e.message;
