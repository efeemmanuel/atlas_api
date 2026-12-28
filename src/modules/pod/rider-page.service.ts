/**
 * RiderPageService: one page for a rider, without a sign-in, with everything they carry. It is what their phone keeps for when there is no network.
 *   link / renew   the office gives a rider their page, or changes its address
 *   phone          it opens on one phone: the first where the rider says it is theirs. Another one asks, and the office lets it in
 *   page           what they carry, in the order of their route; what is done today; the cash they hold
 *   agree          once for all of it
 *   position       one reading of the phone counts for every delivery on the road
 */
import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { linkHash } from '../../common/link-key';
import { holdersOf } from '../access/holders';
import { NoticesService } from '../notices/notices.service';
import { BranchScope } from '../access/access.service';
import { agree, toAgree } from '../consent/consent';
import { PositionDto } from './dto/pod.dto';
import { RiderPage } from './pod.entity';
import { PodErrors } from './pod.errors';
import { newRiderPage, PodService, riderPage } from './pod.service';
import { PAGE_KEY } from './rider-phone.guard';
import { EARNED } from '../rider-pay/earn';

const MOST = 60;

/** Minutes between two notices about phones that ask. */
const QUIET = 5;

interface Rider { id: string; branchId: string; phoneHash: string | null; askHash: string | null; tenantId: string; driverId: string; name: string; business: string; logoUrl: string | null; brandColor: string | null; phone: string | null; country: string; currency: string }

@Injectable()
export class RiderPageService {
  constructor(private readonly db: DataSource, private readonly pod: PodService, private readonly config: ConfigService, private readonly audit: AuditService, private readonly notices: NoticesService) {}

  private async driver(user: AuthUser, id: string, scope: BranchScope) {
    const [d] = await this.db.query(`SELECT full_name AS name, branch_id AS "branchId", status FROM drivers WHERE tenant_id = $1 AND id = $2`, [user.tenantId, id]);
    if (!d || d.status === 'inactive' || (scope !== 'all' && !scope.includes(d.branchId))) throw PodErrors.riderNotFound();
    return d as { name: string };
  }
  private url(token: string) {
    return { url: `${(this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001').replace(/\/$/, '')}/r/${token}` };
  }

  async link(user: AuthUser, driverId: string, scope: BranchScope) {
    await this.driver(user, driverId, scope);
    return this.url((await riderPage(this.db, user.tenantId, driverId)).token);
  }

  /** The old address stops working at once, with every delivery opened from it. */
  async renew(user: AuthUser, driverId: string, scope: BranchScope) {
    const d = await this.driver(user, driverId, scope), had = await this.db.getRepository(RiderPage).existsBy({ tenantId: user.tenantId, driverId });
    if (!had) return this.link(user, driverId, scope);
    const { token } = await newRiderPage(this.db, user.tenantId, driverId);
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'rider_page.renewed', entityType: 'driver', entityId: driverId, details: { name: d.name } });
    return this.url(token);
  }

  // ------------------------------------------------------------- on one phone only

  /** For the office: which phone it opens on, and which one asks. */
  async phones(user: AuthUser, driverId: string, scope: BranchScope) {
    await this.driver(user, driverId, scope);
    const p = await this.db.getRepository(RiderPage).findOneBy({ tenantId: user.tenantId, driverId });
    return {
      phone: p?.phoneHash ? { name: p.phoneName, since: p.phoneSince } : null,
      ask: p?.askHash ? { id: p.askHash.slice(0, 16), name: p.askName, at: p.askedAt } : null,
    };
  }

  /** `ask` says which one they saw: another phone may have asked in between. A yes puts it in the place of the first phone. */
  async decide(user: AuthUser, driverId: string, ask: string, yes: boolean, scope: BranchScope) {
    const d = await this.driver(user, driverId, scope);
    const [, n] = await this.db.query(
      `UPDATE rider_pages SET ${yes ? 'phone_hash = ask_hash, phone_name = ask_name, phone_since = now(), ' : ''}ask_hash = NULL, ask_name = NULL, asked_at = NULL, updated_at = now()
        WHERE tenant_id = $1 AND driver_id = $2 AND left(ask_hash, 16) = $3`, [user.tenantId, driverId, ask]);
    if (!n) throw PodErrors.askGone();
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: yes ? 'rider_page.phone_let_in' : 'rider_page.phone_refused', entityType: 'driver', entityId: driverId, details: { name: d.name } });
    return this.phones(user, driverId, scope);
  }

  /** "This is my phone": the first one is in at once, another one asks the office. */
  async phone(token: string, key: string, name = 'A phone') {
    if (!PAGE_KEY.test(key)) throw PodErrors.phoneFirst();
    const r = await this.rider(token), mine = linkHash(key);
    // Two phones at once: only one is the first.
    const [, first] = await this.db.query('UPDATE rider_pages SET phone_hash = $2, phone_name = $3, phone_since = now(), updated_at = now() WHERE id = $1 AND phone_hash IS NULL', [r.id, mine, name]);
    if (first || r.phoneHash === mine) return { in: true };
    const [rows] = await this.db.query(
      `UPDATE rider_pages p SET ask_hash = $2, ask_name = $3, asked_at = now(), updated_at = now() FROM (SELECT id, ask_hash, asked_at FROM rider_pages WHERE id = $1 FOR UPDATE) old
        WHERE p.id = old.id AND p.phone_hash <> $2 RETURNING old.asked_at IS NULL OR old.asked_at < now() - interval '${QUIET} minutes' AS tell`, [r.id, mine, name]);
    if (!rows.length) return { in: true };
    if (rows[0].tell) {
      const office = await holdersOf(this.db, r.tenantId, 'shipments.dispatch', r.branchId);
      await this.notices.tell(r.tenantId, office.map((x) => x.id), { title: `${r.name} asks to use another phone`, detail: `${name}. Call them if you are not sure, then let it in on their page.`, href: `/drivers/${r.driverId}` });
    }
    return { in: false };
  }

  private async rider(token: string): Promise<Rider> {
    const [x] = PAGE_KEY.test(token) ? await this.db.query(
      `SELECT p.id, p.phone_hash AS "phoneHash", p.ask_hash AS "askHash", d.branch_id AS "branchId", p.tenant_id AS "tenantId", p.driver_id AS "driverId", d.full_name AS name, coalesce(o.trading_name, '') AS business, o.logo_url AS "logoUrl", o.brand_color AS "brandColor", o.contact_phone AS phone, o.country, o.currency
         FROM rider_pages p JOIN drivers d ON d.id = p.driver_id AND d.tenant_id = p.tenant_id AND d.status <> 'inactive'
         JOIN tenants t ON t.id = p.tenant_id AND t.status <> 'suspended' JOIN organisation_settings o ON o.tenant_id = p.tenant_id WHERE p.token_hash = $1`, [linkHash(token)]) : [];
    if (!x) throw PodErrors.linkInvalid();
    return x;
  }

  /** Another phone learns only whose page it is and how to ask. */
  async page(token: string, key = '') {
    const r = await this.rider(token), mine = [r.tenantId, r.driverId], hash = linkHash(key);
    const look = { rider: r.name.split(' ')[0], business: r.business, logoUrl: r.logoUrl, brandColor: r.brandColor, office: { phone: r.phone, country: r.country } };
    if (r.phoneHash !== hash) return { ...look, phone: !r.phoneHash ? ('first' as const) : r.askHash === hash ? ('asked' as const) : ('other' as const) };
    const open: { id: string; arrivesAt: Date | null }[] = await this.db.query(
      `SELECT s.id, a.arrives_at AS "arrivesAt" FROM shipments s LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.checked_at > now() - interval '20 minutes' AND s.status IN ('dispatched','in_transit') LEFT JOIN routes ro ON ro.id = s.route_id AND ro.tenant_id = s.tenant_id WHERE s.tenant_id = $1 AND s.driver_id = $2 AND s.status IN ('assigned','ready','dispatched','in_transit','delivery_failed')
        ORDER BY a.stops_before NULLS LAST, ro.day NULLS LAST, ro.leaves_at, s.route_stop, s.expected_delivery_to NULLS LAST, s.created_at LIMIT ${MOST}`, mine);
    const [done, [held], [pay], consent] = await Promise.all([
      this.db.query(
        `SELECT s.number, s.receiver_name AS receiver, s.delivered_at AS at FROM shipments s JOIN organisation_settings o ON o.tenant_id = s.tenant_id
          WHERE s.tenant_id = $1 AND s.driver_id = $2 AND s.status = 'delivered' AND (s.delivered_at AT TIME ZONE o.timezone)::date = (now() AT TIME ZONE o.timezone)::date ORDER BY s.delivered_at DESC`, mine),
      this.db.query(`SELECT coalesce(sum(collected), 0)::float8 AS cash FROM cash_collections WHERE tenant_id = $1 AND driver_id = $2 AND status = 'driver' AND method = 'cash'`, mine),
      this.db.query(
        `SELECT coalesce(sum(${EARNED}) FILTER (WHERE (s.delivered_at AT TIME ZONE o.timezone)::date = (now() AT TIME ZONE o.timezone)::date), 0)::float8 AS today, coalesce(sum(${EARNED}) FILTER (WHERE e.payment_id IS NULL), 0)::float8 AS owed, count(*)::int AS n
           FROM rider_earnings e JOIN shipments s ON s.id = e.shipment_id JOIN organisation_settings o ON o.tenant_id = e.tenant_id WHERE e.tenant_id = $1 AND e.driver_id = $2`, mine),
      toAgree(this.db, { tenantId: r.tenantId, linkId: r.id }, 'location'),
    ]);
    const deliveries: ({ key: string; /** When Atlas thinks they are there. The list is in the best order to go. */ arrivesAt: Date | null } & Awaited<ReturnType<PodService['open']>>)[] = [];
    for (const { id, arrivesAt } of open) {
      // One that ended a moment ago (sent by this phone, or the office took it back) is left out; the others still show.
      const one = await this.pod.open(`${token}.${id}`).catch((e) => { if (e instanceof NotFoundException) return null; throw e; });
      if (one) deliveries.push({ key: `${token}.${id}`, arrivesAt, ...one });
    }
    return { ...look, phone: null, currency: r.currency, consent, holds: held.cash, pay: pay.n ? { today: pay.today, owed: pay.owed } : null, deliveries, done };
  }

  async agree(token: string, version: number) {
    const r = await this.rider(token);
    await agree(this.db, { tenantId: r.tenantId, linkId: r.id, name: r.name }, 'location', version);
    return { agreed: true };
  }

  async position(token: string, dto: PositionDto) {
    const r = await this.rider(token);
    const rows: { id: string }[] = await this.db.query(`SELECT id FROM shipments WHERE tenant_id = $1 AND driver_id = $2 AND status IN ('dispatched','in_transit','delivery_failed') ORDER BY dispatched_at LIMIT ${MOST}`, [r.tenantId, r.driverId]);
    if (!rows.length) throw PodErrors.nothingOnRoad();
    let ask: ({ key: string } & NonNullable<Awaited<ReturnType<PodService['position']>>['ask']>) | null = null;
    for (const { id } of rows) {
      const key = `${token}.${id}`, got = await this.pod.position(key, dto);
      if (!ask && got.ask) ask = { key, ...got.ask };
    }
    return { saved: true, ask };
  }
}
