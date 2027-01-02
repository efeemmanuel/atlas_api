/**
 * ArrivalsService: when each shipment on the road should arrive. refresh() runs every minute (delivery-updates.module.ts)
 * and asks the traffic service (TomTom) about the trips whose answer is getting old: every FRESH minutes in the last hour
 * of a trip, less often before that. Without a key, or when TomTom can't answer or today's free share is used up, the
 * arrival is a guess from the distance. Only deliveries with a place on the map are counted. A rider with several gets an
 * order and a time for each of them (routes/planner.ts); one whose phone is silent is counted from the last sure place.
 */
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { dropOrder } from '../routes/planner';
import type { RouteStop } from '../routes/route.entity';
import { CREW } from './crew';
import { guessMinutes, kmBetween, SILENT_MINUTES } from './tracking.service';
import { Point, TrafficService } from './traffic.service';

const FRESH = 5;
const FRESH_FAR = 15;
const FAR_MINUTES = 60;

/** How long a drop takes when nobody planned a route. */
const STOP_MINUTES = 10;
/** A silent phone: this long after the next drop should have happened, a time would be made up. */
const SILENT_TOO_LONG = 45;

interface Trip { id: string; tenantId: string; leftAt: Date }
interface Answer { minutes: number; km: number; trafficMinutes: number; /** Deliveries that come first. */ before: number; heard: boolean; route: Point[] | null; source: 'traffic' | 'guess' }
interface Crew { tenantId: string; type: string | null; lat: number; lng: number; at: string; heard: boolean; drops: { id: string; leftAt: string; lat: number; lng: number; before: string | null; /** A rider from outside says they go here now. */ going: boolean | null }[] }

/** The last place that is sure: the phone, a door they were just at, or where they left from. Newest first; a door or a start counts as heard for ten minutes. $1: a phone older than this is silent. */
const LAST_PLACE = (phone: string, theirs: string, leftAt: string, start?: string) => `
  SELECT l.lat, l.lng, l.at, (l.phone OR l.at > now() - interval '10 minutes') AS heard FROM (
    SELECT q.latitude::float AS lat, q.longitude::float AS lng, q.seen_at AS at, true AS phone FROM vehicle_positions q WHERE ${phone} AND q.seen_at > now() - $1 * interval '1 minute' AND q.seen_at >= ${leftAt}
    UNION ALL SELECT (s.destination_address->>'latitude')::float, (s.destination_address->>'longitude')::float, s.delivered_at, false FROM shipments s WHERE ${theirs} AND s.status = 'delivered' AND s.delivered_at > ${leftAt}
    UNION ALL ${start ? `SELECT (${start}->>'latitude')::float, (${start}->>'longitude')::float, ${leftAt}, false` : `SELECT (s.pickup_address->>'latitude')::float, (s.pickup_address->>'longitude')::float, s.dispatched_at, false FROM shipments s WHERE ${theirs} AND s.status IN ('dispatched','in_transit')`}
  ) l WHERE l.lat IS NOT NULL AND l.lng IS NOT NULL ORDER BY l.at DESC LIMIT 1`;

@Injectable()
export class ArrivalsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly traffic: TrafficService,
  ) {}

  async refresh() {
    return (await this.refreshCrews()) + (await this.refreshRoutes());
  }

  /** Everything one rider has on the road without a planned route, together: the order is worked out from where they are now, and again after every drop. */
  private async refreshCrews() {
    const crews: Crew[] = await this.db.query(
      `WITH out AS (
         SELECT s.*, ${CREW} AS crew, (s.destination_address->>'latitude')::float AS lat, (s.destination_address->>'longitude')::float AS lng
           FROM shipments s JOIN tenants t ON t.id = s.tenant_id AND t.status <> 'suspended' WHERE s.status IN ('dispatched','in_transit') AND s.route_id IS NULL),
       crews AS (
         SELECT o.tenant_id, o.crew, max(o.vehicle_id::text)::uuid AS vehicle_id, max(o.truck_type) AS truck_type, min(o.dispatched_at) AS left_at, array_agg(o.id) AS ids, min(coalesce(a.checked_at, '2000-01-01')) AS checked, min(a.arrives_at) AS next,
                json_agg(json_build_object('id', o.id, 'leftAt', o.dispatched_at, 'lat', o.lat, 'lng', o.lng, 'before', o.customer_before, 'going', o.driver_id IS NULL AND o.going_there_at >= o.dispatched_at)) AS drops
           FROM out o LEFT JOIN shipment_arrivals a ON a.shipment_id = o.id WHERE o.lat IS NOT NULL AND o.lng IS NOT NULL GROUP BY o.tenant_id, o.crew)
       SELECT c.tenant_id AS "tenantId", coalesce(v.type::text, c.truck_type) AS type, c.drops, p.lat, p.lng, p.at, p.heard
         FROM crews c LEFT JOIN vehicles v ON v.id = c.vehicle_id
         CROSS JOIN LATERAL (${LAST_PLACE(`q.tenant_id = c.tenant_id AND (q.shipment_id = ANY(c.ids) OR q.vehicle_id = c.vehicle_id)`, `s.tenant_id = c.tenant_id AND ${CREW} = c.crew`, 'c.left_at')}) p
        WHERE c.checked < now() - (CASE WHEN c.next > now() + $4::int * interval '1 minute' THEN $3::int ELSE $2::int END) * interval '1 minute'
           OR EXISTS (SELECT 1 FROM shipments s WHERE s.tenant_id = c.tenant_id AND ${CREW} = c.crew AND s.status IN ('delivered','delivery_failed','returned') AND s.updated_at > c.checked AND s.dispatched_at IS NOT NULL)
        ORDER BY c.checked LIMIT 200`,
      [SILENT_MINUTES, FRESH, FRESH_FAR, FAR_MINUTES],
    );
    let told = 0;
    for (const c of crews) told += await this.tell(c, this.inOrder(c).map((d) => ({ ...d, drop: d.id })), STOP_MINUTES);
    return told;
  }

  /** What the rider says comes first; the rest the shortest way from there. */
  private inOrder(c: Crew) {
    const first = c.drops.find((d) => d.going);
    if (!first) return dropOrder([c.lat, c.lng], c.drops, STOP_MINUTES);
    const rest = c.drops.filter((d) => d !== first);
    return [first, ...(rest.length ? dropOrder([first.lat, first.lng], rest, STOP_MINUTES) : [])];
  }

  /** Vehicles on a planned route: one question for all of its stops, in the order they are visited, with the time each stop takes. */
  private async refreshRoutes() {
    const routes: (Omit<Crew, 'drops'> & { stopMinutes: number; stops: RouteStop[]; out: { id: string; status: string; leftAt: string }[]; done: string[] })[] = await this.db.query(
      `SELECT r.tenant_id AS "tenantId", v.type, r.stop_minutes AS "stopMinutes", r.stops, p.lat, p.lng, p.at, p.heard, x.out, x.done
         FROM routes r
         JOIN tenants t ON t.id = r.tenant_id AND t.status <> 'suspended'
         JOIN LATERAL (SELECT json_agg(json_build_object('id', s.id, 'status', s.status, 'leftAt', s.dispatched_at)) FILTER (WHERE s.status IN ('dispatched','in_transit')) AS out, coalesce(json_agg(s.id) FILTER (WHERE s.status IN ('delivered','returned','delivery_failed')), '[]') AS done,
                              max(s.updated_at) FILTER (WHERE s.status IN ('delivered','returned','delivery_failed')) AS ended,
                              min(s.dispatched_at) AS left_at, min(coalesce(a.checked_at, '2000-01-01')) FILTER (WHERE s.status IN ('dispatched','in_transit') AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.stops) e WHERE e->>'shipmentId' = s.id::text AND e->>'kind' = 'drop' AND e->>'lat' IS NOT NULL)) AS checked
                         FROM shipments s LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id WHERE s.route_id = r.id) x ON x.out IS NOT NULL AND (x.checked < now() - $2::int * interval '1 minute' OR x.checked < x.ended)
         LEFT JOIN vehicles v ON v.id = r.vehicle_id
         LEFT JOIN branches o ON o.id = r.branch_id
         CROSS JOIN LATERAL (${LAST_PLACE(`q.tenant_id = r.tenant_id AND (q.vehicle_id = r.vehicle_id OR q.shipment_id IN (SELECT id FROM shipments WHERE route_id = r.id))`, 's.route_id = r.id', 'x.left_at', 'o.address')}) p
        WHERE r.cancelled_at IS NULL LIMIT 100`,
      [SILENT_MINUTES, FRESH],
    );
    let told = 0;
    for (const r of routes) {
      const ahead = stopsAhead(r.stops, r.out, r.done).map((s) => ({ lat: s.lat!, lng: s.lng!, id: s.shipmentId, drop: s.kind === 'drop' ? s.shipmentId : null, leftAt: r.out.find((x) => x.id === s.shipmentId)!.leftAt }));
      if (ahead.length) told += await this.tell(r, ahead, r.stopMinutes);
    }
    return told;
  }

  /** The time of every stop, one after the other. A phone nobody hears: counted from the last place that is sure, and not at all once that can't be true any more. */
  private async tell(c: Omit<Crew, 'drops'>, ahead: { id: string; drop: string | null; lat: number; lng: number; leftAt: string }[], stopMinutes: number) {
    const places: Point[] = [[c.lat, c.lng], ...ahead.map((s): Point => [s.lat, s.lng])];
    const way = c.heard ? await this.traffic.along(places, c.type) : null;
    const legs = ahead.map((s, n) => way?.legs[n] ?? this.guess(places[n], places[n + 1]));
    const gone = c.heard ? 0 : (Date.now() - new Date(c.at).getTime()) / 60_000;
    if (gone > legs[0].minutes + SILENT_TOO_LONG) return 0;
    let minutes = -Math.min(gone, legs[0].minutes), km = 0, trafficMinutes = 0, before = 0;
    for (const [n, s] of ahead.entries()) {
      minutes += legs[n].minutes + (n ? stopMinutes : 0);
      km += legs[n].km;
      trafficMinutes += legs[n].trafficMinutes;
      if (!s.drop) continue;
      // The road shows on that customer's own page: never past the doors of others.
      await this.save({ id: s.id, tenantId: c.tenantId, leftAt: new Date(s.leftAt) }, { minutes, km, trafficMinutes, before: before++, heard: c.heard, source: way ? 'traffic' : 'guess', route: way && ahead.length === 1 ? way.path : null });
    }
    return before;
  }

  private async save(t: Pick<Trip, 'id' | 'tenantId' | 'leftAt'>, a: Answer) {
    await this.db.query(
        `INSERT INTO shipment_arrivals (shipment_id, tenant_id, arrives_at, km_left, traffic_minutes, source, route, planned_route, checked_at, first_arrives_at, first_checked_at, most_traffic_minutes, stops_before, heard)
         VALUES ($1, $2, now() + $3::float8 * interval '1 minute', $4, $5, $6, $7, $7, now(), now() + $3::float8 * interval '1 minute', now(), $5, $9, $10)
         ON CONFLICT (shipment_id) DO UPDATE SET stops_before = excluded.stops_before, heard = excluded.heard, arrives_at = excluded.arrives_at, km_left = excluded.km_left, traffic_minutes = excluded.traffic_minutes, source = excluded.source, route = excluded.route, checked_at = excluded.checked_at,
           -- The road it set out on stays, until it is sent out again.
           planned_route = CASE WHEN shipment_arrivals.first_checked_at >= $8 THEN coalesce(shipment_arrivals.planned_route, excluded.route) ELSE excluded.route END,
           off_since = CASE WHEN shipment_arrivals.first_checked_at >= $8 THEN shipment_arrivals.off_since END,
           -- The first answer and the worst traffic of this trip stay, for the reports. A shipment sent out again starts afresh.
           first_arrives_at = CASE WHEN shipment_arrivals.first_checked_at >= $8 THEN shipment_arrivals.first_arrives_at ELSE excluded.first_arrives_at END,
           most_traffic_minutes = CASE WHEN shipment_arrivals.first_checked_at >= $8 THEN greatest(shipment_arrivals.most_traffic_minutes, excluded.most_traffic_minutes) ELSE excluded.most_traffic_minutes END,
           first_checked_at = CASE WHEN shipment_arrivals.first_checked_at >= $8 THEN shipment_arrivals.first_checked_at ELSE excluded.first_checked_at END`,
        [t.id, t.tenantId, a.minutes, a.km, a.trafficMinutes, a.source, a.route && JSON.stringify(a.route), t.leftAt, a.before, a.heard],
    );
  }

  private guess([lat1, lng1]: Point, [lat2, lng2]: Point) {
    const km = kmBetween(lat1, lng1, lat2, lng2);
    return { minutes: guessMinutes(km), km, trafficMinutes: 0 };
  }
}

/** What is still to come: everything after the last stop that is done. Goods that are in transit were picked up already. */
export function stopsAhead(stops: RouteStop[], out: { id: string; status: string }[], done: string[]) {
  const last = stops.reduce((at, s, n) => (s.kind === 'drop' && done.includes(s.shipmentId) ? n : at), -1);
  return stops.filter((s, n) => {
    const x = out.find((o) => o.id === s.shipmentId);
    return x && s.lat !== null && (s.kind === 'drop' || (x.status === 'dispatched' && n > last));
  });
}
