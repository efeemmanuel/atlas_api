/**
 * RiderPageService: one page for a rider, without a sign-in, with everything they carry. It is what their phone keeps for when there is no network.
 *   link / renew   the office gives a rider their page, or changes its address
 *   page           what they carry, in the order of their route; what is done today; the cash they hold
 *   agree          once for all of it
 *   position       one reading of the phone counts for every delivery on the road
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { agree, toAgree } from '../consent/consent';
import { PositionDto } from './dto/pod.dto';
import { RiderPage } from './pod.entity';
import { PodErrors } from './pod.errors';
import { newPageToken, PodService, riderPage } from './pod.service';
import { EARNED } from '../rider-pay/earn';

const TOKEN = /^[\w-]{32}$/;
const MOST = 60;

interface Rider { id: string; tenantId: string; driverId: string; name: string; business: string; logoUrl: string | null; brandColor: string | null; phone: string | null; country: string; currency: string }

@Injectable()
export class RiderPageService {
  constructor(private readonly db: DataSource, private readonly pod: PodService, private readonly config: ConfigService, private readonly audit: AuditService) {}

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
    const d = await this.driver(user, driverId, scope), token = newPageToken();
    const { affected } = await this.db.getRepository(RiderPage).update({ tenantId: user.tenantId, driverId }, { token });
    if (!affected) return this.link(user, driverId, scope);
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'rider_page.renewed', entityType: 'driver', entityId: driverId, details: { name: d.name } });
    return this.url(token);
  }

  private async rider(token: string): Promise<Rider> {
    const [x] = TOKEN.test(token) ? await this.db.query(
      `SELECT p.id, p.tenant_id AS "tenantId", p.driver_id AS "driverId", d.full_name AS name, coalesce(o.trading_name, '') AS business, o.logo_url AS "logoUrl", o.brand_color AS "brandColor", o.contact_phone AS phone, o.country, o.currency
         FROM rider_pages p JOIN drivers d ON d.id = p.driver_id AND d.tenant_id = p.tenant_id AND d.status <> 'inactive'
         JOIN tenants t ON t.id = p.tenant_id AND t.status <> 'suspended' JOIN organisation_settings o ON o.tenant_id = p.tenant_id WHERE p.token = $1`, [token]) : [];
    if (!x) throw PodErrors.linkInvalid();
    return x;
  }

  async page(token: string) {
    const r = await this.rider(token), mine = [r.tenantId, r.driverId];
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
    for (const { id, arrivesAt } of open) deliveries.push({ key: `${token}.${id}`, arrivesAt, ...(await this.pod.open(`${token}.${id}`)) });
    return { rider: r.name.split(' ')[0], business: r.business, logoUrl: r.logoUrl, brandColor: r.brandColor, office: { phone: r.phone, country: r.country }, currency: r.currency, consent, holds: held.cash, pay: pay.n ? { today: pay.today, owed: pay.owed } : null, deliveries, done };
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
