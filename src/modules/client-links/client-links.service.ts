/**
 * ClientLinksService: a client's own page, without a sign-in.
 *   link / renew / close   the office gives a client their page, changes its address, or shuts it
 *   page                   the client's deliveries, what they owe, and what was collected for them
 *   follow                 one of their deliveries on the map
 *   ask / withdraw         they send deliveries, and take back what nobody answered yet
 *   waiting                what clients sent, for the office
 *   accept / refuse        accepting makes the deliveries, all of them or none
 */
import { UNSURE } from '../tracking/crew';
import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { holdersOf } from '../access/holders';
import { plus } from '../billing/days';
import { CashErrors } from '../cash/cash.errors';
import { DeliveryUpdatesService } from '../delivery-updates/delivery-updates.service';
import { DELIVERIES } from '../invoices/deliveries';
import { NoticesService } from '../notices/notices.service';
import { Partner, PartnerStatus } from '../partners/entities/partner.entity';
import { SettingsService } from '../settings/settings.service';
import { ShipmentsService } from '../shipments/shipments.service';
import { ClientLink, DeliveryRequest } from './client-link.entity';
import { AcceptRequestsDto, RequestDto } from './client-links.dto';
import { ClientLinkErrors } from './client-links.errors';

const TOKEN = /^[\w-]{32}$/;
/** What ended stays on the page this long; what is open always shows. */
const DAYS = 30, MOST = 100, MOST_WAITING = 100;

interface Owner { tenantId: string; partnerId: string; name: string; branchId: string | null; today: string; country: string; business: string; logoUrl: string | null; brandColor: string | null; phone: string | null; email: string | null; timezone: string; currency: string; settings: { feeFrom?: string } }

@Injectable()
export class ClientLinksService {
  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
    private readonly shipments: ShipmentsService,
    private readonly updates: DeliveryUpdatesService,
    private readonly settings: SettingsService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
  ) {}

  // ============================================================= the office gives it

  private async client(tenantId: string, id: string) {
    const c = await this.db.getRepository(Partner).findOneBy({ tenantId, id, status: PartnerStatus.ACTIVE });
    if (!c) throw ClientLinkErrors.clientNotFound();
    return c;
  }
  private record(user: AuthUser, action: string, entityId: string, name: string) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'partner', entityId, details: { name } });
  }
  private url(token: string) {
    return { url: `${(this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001').replace(/\/$/, '')}/s/${token}` };
  }

  /** Always the same address, until somebody renews or closes it. */
  async link(user: AuthUser, partnerId: string) {
    const c = await this.client(user.tenantId, partnerId), links = this.db.getRepository(ClientLink);
    const made = await links.createQueryBuilder().insert().values({ tenantId: user.tenantId, partnerId, token: newToken() }).orIgnore().returning('id').execute();
    if (made.raw.length) await this.record(user, 'client_link.made', partnerId, c.name);
    return this.url((await links.findOneByOrFail({ tenantId: user.tenantId, partnerId })).token);
  }

  /** The old address stops working at once. */
  async renew(user: AuthUser, partnerId: string) {
    const c = await this.client(user.tenantId, partnerId), token = newToken();
    const { affected } = await this.db.getRepository(ClientLink).update({ tenantId: user.tenantId, partnerId }, { token });
    if (!affected) return this.link(user, partnerId);
    await this.record(user, 'client_link.renewed', partnerId, c.name);
    return this.url(token);
  }

  async close(user: AuthUser, partnerId: string) {
    const c = await this.db.getRepository(Partner).findOneBy({ tenantId: user.tenantId, id: partnerId });
    if (!c) throw ClientLinkErrors.clientNotFound();
    const { affected } = await this.db.getRepository(ClientLink).delete({ tenantId: user.tenantId, partnerId });
    if (affected) await this.record(user, 'client_link.closed', partnerId, c.name);
    return { closed: true };
  }

  // ============================================================= the client's page

  private async owner(token: string): Promise<Owner> {
    const [x] = TOKEN.test(token)
      ? await this.db.query(
          `SELECT l.tenant_id AS "tenantId", l.partner_id AS "partnerId", c.name, coalesce(b.id, m.id) AS "branchId", (now() AT TIME ZONE o.timezone)::date::text AS today, o.country, coalesce(o.trading_name, '') AS business,
                  o.logo_url AS "logoUrl", o.brand_color AS "brandColor", o.contact_phone AS phone, o.contact_email AS email, o.timezone, o.currency, o.settings
             FROM client_links l JOIN partners c ON c.id = l.partner_id AND c.tenant_id = l.tenant_id AND c.status = 'active'
             JOIN tenants t ON t.id = l.tenant_id AND t.status <> 'suspended' JOIN organisation_settings o ON o.tenant_id = l.tenant_id
             LEFT JOIN branches b ON b.id = c.branch_id AND b.tenant_id = l.tenant_id AND b.status = 'active'
             LEFT JOIN LATERAL (SELECT id FROM branches WHERE tenant_id = l.tenant_id AND status = 'active' ORDER BY is_default DESC, created_at LIMIT 1) m ON true
            WHERE l.token = $1`, [token])
      : [];
    if (!x) throw ClientLinkErrors.closed();
    return x;
  }

  async page(token: string) {
    const o = await this.owner(token), mine = [o.tenantId, o.partnerId];
    const [deliveries, requests, invoices, [notBilled], [collected], usual] = await Promise.all([
      this.db.query(
        `SELECT s.id, s.number, s.status, s.receiver_name AS receiver, concat_ws(', ', s.destination_address->>'line1', s.destination_address->>'city') AS place, s.expected_delivery_to::text AS "dueBy", s.delivered_at AS "deliveredAt", CASE WHEN s.status IN ('dispatched','in_transit') AND ${UNSURE} = 0 THEN a.arrives_at END AS "arrivesAt",
                s.charge::float8 AS charge, s.fee_from AS "feeFrom", s.collect_goods::float8 AS "collectGoods", split_part(coalesce(d.full_name, s.truck_driver, ''), ' ', 1) AS rider
           FROM shipments s LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = s.tenant_id LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.checked_at > now() - interval '20 minutes'
          WHERE s.tenant_id = $1 AND s.customer_partner_id = $2 AND s.status <> 'cancelled' AND (s.status NOT IN ('delivered','returned') OR coalesce(s.delivered_at, s.updated_at) > now() - $3 * interval '1 day')
          ORDER BY (s.status IN ('delivered','returned')), coalesce(s.delivered_at, s.created_at) DESC LIMIT ${MOST}`, [...mine, DAYS]),
      this.db.query(
        `SELECT id, details, status, reason, created_at AS at FROM delivery_requests
          WHERE tenant_id = $1 AND partner_id = $2 AND (status = 'waiting' OR (status = 'refused' AND decided_at > now() - interval '7 days')) ORDER BY created_at DESC LIMIT ${MOST}`, mine),
      this.db.query(
        `SELECT number, (total - paid)::float8 AS "left", due_on::text AS "dueOn", due_on < $3::date AS late, share_token AS token FROM sales_invoices
          WHERE tenant_id = $1 AND customer_partner_id = $2 AND status = 'open' ORDER BY due_on, number LIMIT 50`, [...mine, o.today]),
      this.db.query(`SELECT coalesce(sum(d.left_over), 0)::float8 AS amount, count(*)::int AS count FROM (${DELIVERIES} AND s.status::text = 'delivered' AND s.customer_partner_id = $2) d WHERE d.left_over > 0`, mine),
      this.db.query(
        `SELECT coalesce(sum(for_client) FILTER (WHERE status = 'office'), 0)::float8 AS ready, coalesce(sum(for_client) FILTER (WHERE status <> 'office'), 0)::float8 AS coming
           FROM cash_collections WHERE tenant_id = $1 AND customer_partner_id = $2 AND payout_id IS NULL`, mine),
      this.shipments.usual(o.tenantId, o.partnerId),
    ]);
    const owed = (invoices as { left: number }[]).reduce((sum, i) => plus(sum, i.left), notBilled.amount);
    return {
      business: { name: o.business, logoUrl: o.logoUrl, brandColor: o.brandColor, phone: o.phone, email: o.email, timezone: o.timezone, country: o.country, currency: o.currency },
      client: o.name, today: o.today,
      deliveries, requests,
      /** What they owe the business, and what the business collected for them and still has to pay out. */
      owes: { total: owed, invoices, notBilled }, collected,
      usual: { feeFrom: usual.feeFrom ?? o.settings?.feeFrom ?? 'paid', pickup: usual.pickup },
    };
  }

  async follow(token: string, shipmentId: string) {
    await this.own(token, shipmentId);
    return this.updates.pageForSender(shipmentId);
  }
  /** A link to send to whoever asks "where is it?". */
  async share(token: string, shipmentId: string) {
    return this.updates.shareLink(shipmentId, (await this.own(token, shipmentId)).tenantId);
  }
  private async own(token: string, shipmentId: string) {
    const o = await this.owner(token);
    const [mine] = await this.db.query('SELECT 1 FROM shipments WHERE id = $1 AND tenant_id = $2 AND customer_partner_id = $3', [shipmentId, o.tenantId, o.partnerId]);
    if (!mine) throw ClientLinkErrors.requestNotFound();
    return o;
  }

  async ask(token: string, deliveries: RequestDto[]) {
    const o = await this.owner(token);
    if (!o.branchId) throw ClientLinkErrors.noBranch();
    const branchId = o.branchId;
    deliveries.forEach((d, i) => this.check(o, d, i, deliveries.length));
    await this.db.transaction(async (m) => {
      // One at a time per client, so the limit holds.
      await m.query('SELECT 1 FROM client_links WHERE token = $1 FOR UPDATE', [token]);
      if ((await m.countBy(DeliveryRequest, { tenantId: o.tenantId, partnerId: o.partnerId, status: 'waiting' })) + deliveries.length > MOST_WAITING) throw ClientLinkErrors.tooMany();
      await m.save(deliveries.map((details) => m.create(DeliveryRequest, { tenantId: o.tenantId, partnerId: o.partnerId, branchId, details })));
    });
    const people = (await holdersOf(this.db, o.tenantId, 'shipments.manage', branchId)).map((h) => h.id);
    await this.notices.tell(o.tenantId, people, {
      title: deliveries.length === 1 ? `${o.name} sent a delivery` : `${o.name} sent ${deliveries.length} deliveries`,
      detail: `${deliveries.slice(0, 3).map((d) => `${d.receiverName}, ${d.address.city || d.address.line1}`).join('; ')}. Accept or refuse.`, href: '/today/requests',
    });
    return this.page(token);
  }

  /** Mistakes are said now, to whoever typed them, and not to the office later. */
  private check(o: Owner, d: RequestDto, i: number, of: number) {
    try {
      if (d.deliverOn && d.deliverOn < o.today) throw ClientLinkErrors.dayPast();
      if (d.feeFrom === 'goods' && !d.collectGoods) throw CashErrors.goodsNeeded();
      d.receiverPhone = this.settings.normalisePhone(d.receiverPhone, o.country)!;
    } catch (e) {
      if (of === 1 || !(e instanceof HttpException)) throw e;
      throw ClientLinkErrors.rowWrong(i + 1, d.receiverName, reasonOf(e));
    }
  }

  async withdraw(token: string, id: string) {
    const o = await this.owner(token);
    const { affected } = await this.db.getRepository(DeliveryRequest).update({ id, tenantId: o.tenantId, partnerId: o.partnerId, status: 'waiting' }, { status: 'withdrawn', decidedAt: new Date() });
    if (!affected) throw ClientLinkErrors.decided();
    return this.page(token);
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
      for (const r of await this.take(m, user.tenantId, dto.ids, scope)) {
        const { feeFrom, ...asked } = r.details;
        try {
          const s = await this.shipments.createIn(m, user, { ...asked, branchId: dto.branchId, customerId: r.partnerId, deliverOn: dto.deliverOn ?? asked.deliverOn, charge: dto.charge, feeFrom: dto.feeFrom ?? feeFrom });
          await m.update(DeliveryRequest, r.id, { status: 'accepted', shipmentId: s.id, decidedBy: user.userId, decidedAt: new Date() });
          done.push({ id: s.id, number: s.number, client: (await m.findOneByOrFail(Partner, { id: r.partnerId })).name });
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
    await this.record(user, 'delivery_request.refused', partnerId, c.name);
    return { refused: true };
  }
}

const newToken = () => randomBytes(24).toString('base64url');
const reasonOf = (e: HttpException) => (e.getResponse() as { message?: string }).message ?? e.message;
