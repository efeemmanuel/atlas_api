/**
 * FollowersService: somebody from the business who goes along with a load, and what the office is told while it is on the road.
 *   mine       the loads one person goes along with
 *   position   where their phone is; it stands in for the truck while the driver's phone is silent
 *   where      where one shipment is now: the truck, the follower, and how old the news is
 *   watch      run every minute: tells the office when nothing was heard for long, or when truck and follower are far from each other
 * A phone shares its place only while the page is open, so silence is common and says nothing bad about anybody.
 */
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { ownersOf } from '../access/holders';
import { assertAgreed } from '../consent/consent';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import { Shipment } from '../shipments/shipment.entity';
import { ShipmentWatch, VehiclePosition } from './position.entity';
import { kmBetween, ON_ROAD, SILENT_MINUTES, TrackingService } from './tracking.service';

/** Two phones are compared only when both spoke at almost the same moment: a truck does a kilometre a minute. */
const SAME_SECONDS = 60;
const APART_KM = 3;
const APART_MINUTES = 5;
/** What was forgotten on the road for longer is not lost signal any more. */
const OLD_DAYS = 14;

@Injectable()
export class FollowersService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly tracking: TrackingService,
    private readonly settings: SettingsService,
    private readonly notices: NoticesService,
  ) {}

  /** Names only: who could go along. */
  people(tenantId: string, q = '', limit = 30) {
    return this.db.query(`SELECT id, full_name AS name FROM users WHERE tenant_id = $1 AND status = 'active' AND full_name ILIKE $2 ORDER BY full_name LIMIT $3`, [tenantId, `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, limit]);
  }

  async mine(user: AuthUser) {
    const data = await this.db.query(
      `SELECT s.id, s.number, s.status, s.expected_delivery_to::text AS "dueBy", s.receiver_name AS receiver, s.provider_name AS provider,
              coalesce(v.registration_number, s.truck_plate) AS plate, coalesce(d.full_name, s.truck_driver) AS driver, coalesce(d.phone, s.truck_driver_phone) AS "driverPhone",
              coalesce(l.name, nullif(concat_ws(', ', s.destination_address->>'line1', s.destination_address->>'city'), '')) AS destination, w.seen_at AS "seenAt"
         FROM shipments s
         LEFT JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = $1
         LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = $1
         LEFT JOIN locations l ON l.id = s.destination_location_id AND l.tenant_id = $1
         LEFT JOIN shipment_watch w ON w.shipment_id = s.id AND w.user_id = $2
        WHERE s.tenant_id = $1 AND s.followed_by = $2 AND s.status IN ('assigned','ready','dispatched','in_transit','delivery_failed')
        ORDER BY s.dispatched_at NULLS LAST, s.created_at LIMIT 50`,
      [user.tenantId, user.userId],
    );
    return { data };
  }

  /** One phone, all the loads this person goes along with. */
  async position(user: AuthUser, at: { latitude: number; longitude: number; accuracy?: number; heading?: number }) {
    const loads = await this.db.getRepository(Shipment).findBy({ tenantId: user.tenantId, followedBy: user.userId, status: In(ON_ROAD) });
    if (!loads.length) throw new ConflictException({ code: 'NOTHING_ON_THE_ROAD', message: 'Nothing you go along with is on the road right now.' });
    await assertAgreed(this.db, { tenantId: user.tenantId, userId: user.userId }, 'location');
    for (const s of loads) {
      await this.db.transaction(async (m) => {
        const before = await m.findOneBy(ShipmentWatch, { shipmentId: s.id });
        const same = before?.userId === user.userId;
        await m.upsert(ShipmentWatch, { shipmentId: s.id, tenantId: s.tenantId, userId: user.userId, latitude: at.latitude, longitude: at.longitude, seenAt: new Date(), ...(!same && { apartSince: null, apartToldAt: null }) }, ['shipmentId']);
        const truck = await m.findOneBy(VehiclePosition, { shipmentId: s.id });
        const silent = !truck || truck.source === 'follower' || Date.now() - truck.seenAt.getTime() > SILENT_MINUTES * 60_000;
        // Last seen far from each other: this phone says nothing about the truck then.
        if (silent && !(same && before.apartSince)) await this.tracking.record(m, s, at, 'follower');
      });
    }
    return { saved: loads.length };
  }

  async where(tenantId: string, id: string, scope: BranchScope) {
    const [x] = await this.db.query(
      `SELECT s.branch_id AS "branchId", s.status, s.dispatched_at AS "dispatchedAt", s.followed_by AS "followedBy", coalesce(v.type::text, s.truck_type) AS type,
              coalesce(l.latitude, (s.destination_address->>'latitude')::numeric)::float AS "toLat", coalesce(l.longitude, (s.destination_address->>'longitude')::numeric)::float AS "toLng",
              p.latitude::float AS lat, p.longitude::float AS lng, p.heading, p.accuracy_m AS "accuracyM", p.seen_at AS "seenAt", p.source,
              u.full_name AS follower, w.latitude::float AS "wLat", w.longitude::float AS "wLng", w.seen_at AS "wSeenAt",
              a.arrives_at AS "arrivesAt", a.km_left AS "kmLeft", a.source AS "arrivalSource",
              EXISTS (SELECT 1 FROM delivery_links k WHERE k.tenant_id = $1 AND k.shipment_id = s.id AND k.role = 'driver' AND k.used_at IS NULL AND k.expires_at > now()) AS "driverLink"
         FROM shipments s
         LEFT JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = $1
         LEFT JOIN locations l ON l.id = s.destination_location_id AND l.tenant_id = $1
         LEFT JOIN users u ON u.id = s.followed_by AND u.tenant_id = $1
         LEFT JOIN shipment_watch w ON w.shipment_id = s.id AND w.user_id = s.followed_by AND w.seen_at >= s.dispatched_at
         LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.checked_at > now() - interval '20 minutes' AND s.status IN ('dispatched','in_transit')
         LEFT JOIN LATERAL (SELECT * FROM vehicle_positions q WHERE q.tenant_id = $1 AND (q.shipment_id = s.id OR q.vehicle_id = s.vehicle_id) AND q.seen_at >= s.dispatched_at ORDER BY q.seen_at DESC LIMIT 1) p ON true
        WHERE s.tenant_id = $1 AND s.id = $2`,
      [tenantId, id],
    );
    if (!x || (scope !== 'all' && !scope.includes(x.branchId))) throw new NotFoundException({ code: 'SHIPMENT_NOT_FOUND', message: 'Shipment not found.' });
    const onRoad = ON_ROAD.includes(x.status);
    const last = Math.max(...[x.seenAt, x.wSeenAt].filter(Boolean).map((d) => new Date(d).getTime()), 0);
    const live = Date.now() - last <= SILENT_MINUTES * 60_000;
    const apart = live && x.source === 'driver' && x.wSeenAt ? apartKm({ lat: x.lat, lng: x.lng, at: x.seenAt }, { lat: x.wLat, lng: x.wLng, at: x.wSeenAt }) : null;
    return {
      onRoad,
      signal: !last ? 'none' : live ? 'live' : 'lost',
      lastHeardAt: last ? new Date(last) : null,
      truck: x.lat == null ? null : { latitude: x.lat, longitude: x.lng, heading: x.heading, accuracyM: x.accuracyM, seenAt: x.seenAt, source: x.source, type: x.type },
      follower: x.followedBy ? { id: x.followedBy, name: x.follower, latitude: x.wLat, longitude: x.wLng, seenAt: x.wSeenAt } : null,
      /** Kilometres between truck and follower, when both were heard at the same moment and they aren't together. */
      apartKm: apart !== null && apart >= APART_KM ? Math.round(apart * 10) / 10 : null,
      arrival: x.arrivesAt && onRoad ? { at: x.arrivesAt, kmLeft: Math.round(x.kmLeft * 10) / 10, traffic: x.arrivalSource === 'traffic' } : null,
      destination: x.toLat == null || x.toLng == null ? null : { latitude: x.toLat, longitude: x.toLng },
      driverLink: x.driverLink,
    };
  }

  // =============================================================== by itself

  async watch() {
    return (await this.lostSignals()) + (await this.farApart());
  }

  /** Only loads somebody meant to track: a rented truck with its details, one that is followed, or one that was heard before. Once for each silence. */
  private async lostSignals() {
    const rows: { id: string; tenantId: string; number: string; followedBy: string | null; last: Date; heard: boolean; truck: string | null }[] = await this.db.query(
      `SELECT * FROM (
         SELECT s.id, s.tenant_id AS "tenantId", s.number, s.followed_by AS "followedBy", greatest(s.dispatched_at, p.seen, w.seen_at) AS last, (p.seen IS NOT NULL OR w.seen_at >= s.dispatched_at) IS TRUE AS heard,
                coalesce(s.truck_driver, s.truck_plate) AS truck, coalesce((o.settings->>'lostSignalHours')::int, 2) AS hours, w.silent_told_at AS told
           FROM shipments s
           JOIN tenants t ON t.id = s.tenant_id AND t.status <> 'suspended'
           JOIN organisation_settings o ON o.tenant_id = s.tenant_id
           LEFT JOIN shipment_watch w ON w.shipment_id = s.id
           LEFT JOIN LATERAL (SELECT max(q.seen_at) AS seen FROM vehicle_positions q WHERE q.tenant_id = s.tenant_id AND (q.shipment_id = s.id OR q.vehicle_id = s.vehicle_id) AND q.seen_at >= s.dispatched_at) p ON true
          WHERE s.status IN ('dispatched','in_transit') AND s.dispatched_at > now() - $1::int * interval '1 day' AND (s.truck_driver_phone IS NOT NULL OR s.truck_plate IS NOT NULL OR s.followed_by IS NOT NULL OR p.seen IS NOT NULL)
       ) x WHERE x.hours > 0 AND x.last < now() - x.hours * interval '1 hour' AND (x.told IS NULL OR x.told < x.last) ORDER BY x.last LIMIT 200`,
      [OLD_DAYS],
    );
    let told = 0;
    for (const x of await this.allowed(rows)) {
      // Taking the row first: two servers never tell it twice.
      const taken = await this.db.query(
        `INSERT INTO shipment_watch (shipment_id, tenant_id, silent_told_at) VALUES ($1, $2, now())
         ON CONFLICT (shipment_id) DO UPDATE SET silent_told_at = now() WHERE shipment_watch.silent_told_at IS NULL OR shipment_watch.silent_told_at < $3 RETURNING shipment_id`,
        [x.id, x.tenantId, x.last],
      );
      if (!taken.length) continue;
      const hours = Math.max(1, Math.floor((Date.now() - new Date(x.last).getTime()) / 3600_000));
      const long = hours === 1 ? 'an hour' : `${hours} hours`;
      const detail = `${x.heard ? `The last position came ${long} ago.` : `It left ${long} ago and nobody has shared a position yet.`} Often the page was only closed. Call ${x.truck ?? 'the driver'} and ask.`;
      await this.notices.tell(x.tenantId, await this.office(x.tenantId, x.id, x.followedBy), { title: `No signal from ${x.number}`, detail, href: `/shipments/${x.id}` });
      if (x.followedBy) await this.notices.tell(x.tenantId, [x.followedBy], { title: `Where is ${x.number}?`, detail: 'The office has not seen it for a while. Open this page to share your position.', href: '/following' });
      told++;
    }
    return told;
  }

  private async farApart() {
    const rows: { id: string; tenantId: string; number: string; follower: string; followedBy: string; lat: number; lng: number; at: Date; wLat: number; wLng: number; wAt: Date; since: Date | null; told: Date | null }[] = await this.db.query(
      `SELECT s.id, s.tenant_id AS "tenantId", s.number, s.followed_by AS "followedBy", u.full_name AS follower, p.latitude::float AS lat, p.longitude::float AS lng, p.seen_at AS at,
              w.latitude::float AS "wLat", w.longitude::float AS "wLng", w.seen_at AS "wAt", w.apart_since AS since, w.apart_told_at AS told
         FROM shipments s JOIN tenants t ON t.id = s.tenant_id AND t.status <> 'suspended'
         JOIN shipment_watch w ON w.shipment_id = s.id AND w.user_id = s.followed_by AND w.seen_at > now() - interval '3 minutes' AND w.seen_at >= s.dispatched_at
         JOIN vehicle_positions p ON p.shipment_id = s.id AND p.source = 'driver' AND p.seen_at > now() - interval '3 minutes' AND p.seen_at >= s.dispatched_at
         JOIN users u ON u.id = s.followed_by AND u.tenant_id = s.tenant_id
        WHERE s.status IN ('dispatched','in_transit') LIMIT 500`,
    );
    let told = 0;
    for (const x of await this.allowed(rows)) {
      const km = apartKm({ lat: x.lat, lng: x.lng, at: x.at }, { lat: x.wLat, lng: x.wLng, at: x.wAt });
      if (km === null) continue;
      if (km < APART_KM) {
        if (x.since) await this.db.getRepository(ShipmentWatch).update({ shipmentId: x.id }, { apartSince: null, apartToldAt: null });
        continue;
      }
      if (!x.since) await this.db.getRepository(ShipmentWatch).update({ shipmentId: x.id }, { apartSince: new Date() });
      else if (!x.told && Date.now() - new Date(x.since).getTime() >= APART_MINUTES * 60_000) {
        const taken = await this.db.createQueryBuilder().update(ShipmentWatch).set({ apartToldAt: new Date() }).where('shipment_id = :id AND apart_told_at IS NULL', { id: x.id }).execute();
        if (!taken.affected) continue;
        const who = [...(await this.office(x.tenantId, x.id, x.followedBy)), ...(await ownersOf(this.db, x.tenantId))];
        await this.notices.tell(x.tenantId, who, { title: `${x.number}: the truck and ${x.follower} are ${Math.round(km)} km apart`, detail: 'Both phones were heard just now, from different places. Call them both.', href: `/shipments/${x.id}` });
        told++;
      }
    }
    return told;
  }

  /** Whoever gave the load to the truck or sent it off; the owners when there is nobody else. */
  private async office(tenantId: string, shipmentId: string, follower: string | null): Promise<string[]> {
    const rows: { id: string }[] = await this.db.query(
      `SELECT DISTINCT e.actor_id AS id FROM shipment_events e JOIN users u ON u.id = e.actor_id AND u.tenant_id = $1 AND u.status = 'active' WHERE e.tenant_id = $1 AND e.shipment_id = $2 AND e.actor_type = 'user' AND e.to_status IN ('assigned','dispatched')`,
      [tenantId, shipmentId],
    );
    const ids = rows.map((r) => r.id).filter((id) => id !== follower);
    return ids.length ? ids : ownersOf(this.db, tenantId);
  }

  private async allowed<T extends { tenantId: string }>(rows: T[]): Promise<T[]> {
    const on = new Map<string, boolean>();
    for (const { tenantId } of rows) if (!on.has(tenantId)) on.set(tenantId, await this.settings.isModuleEnabled(tenantId, 'shipments'));
    return rows.filter((r) => on.get(r.tenantId));
  }
}

interface Heard { lat: number; lng: number; at: Date | string }
/** Null when they weren't heard at the same moment: then the distance says nothing. */
export function apartKm(a: Heard, b: Heard): number | null {
  if (Math.abs(new Date(a.at).getTime() - new Date(b.at).getTime()) > SAME_SECONDS * 1000) return null;
  return kmBetween(a.lat, a.lng, b.lat, b.lng);
}
