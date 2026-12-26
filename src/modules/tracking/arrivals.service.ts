/**
 * ArrivalsService: when each shipment on the road should arrive. refresh() runs every minute (delivery-updates.module.ts)
 * and asks the traffic service (TomTom) about the trips whose answer is getting old: every FRESH minutes in the last hour
 * of a trip, less often before that. Without a key, or when TomTom can't answer or today's free share is used up, the
 * arrival is a guess from the distance. Only trips with a known place to go and a position heard lately are counted;
 * a trip that just left and isn't heard yet starts from its warehouse.
 */
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { RouteStop } from '../routes/route.entity';
import { busMinutes, guessMinutes, kmBetween, SILENT_MINUTES, wayOf } from './tracking.service';
import { Point, TrafficService } from './traffic.service';

const FRESH = 5;
const FRESH_FAR = 15;
const FAR_MINUTES = 60;

interface Trip { id: string; tenantId: string; leftAt: Date; type: string | null; fromLat: number; fromLng: number; toLat: number; toLng: number }
interface Answer { minutes: number; km: number; trafficMinutes: number; route: Point[] | null; source: 'traffic' | 'guess' }

@Injectable()
export class ArrivalsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly traffic: TrafficService,
  ) {}

  async refresh() {
    return (await this.refreshAlone()) + (await this.refreshRoutes());
  }

  private async refreshAlone() {
    const trips: Trip[] = await this.db.query(
      `SELECT s.id, s.tenant_id AS "tenantId", s.dispatched_at AS "leftAt", coalesce(v.type::text, s.truck_type) AS type,
              coalesce(p.latitude, o.latitude)::float AS "fromLat", coalesce(p.longitude, o.longitude)::float AS "fromLng", g.lat AS "toLat", g.lng AS "toLng"
         FROM shipments s
         JOIN tenants t ON t.id = s.tenant_id AND t.status <> 'suspended'
         LEFT JOIN vehicles v ON v.id = s.vehicle_id
         LEFT JOIN locations l ON l.id = s.destination_location_id
         CROSS JOIN LATERAL (SELECT coalesce(l.latitude, (s.destination_address->>'latitude')::numeric)::float AS lat, coalesce(l.longitude, (s.destination_address->>'longitude')::numeric)::float AS lng) g
         LEFT JOIN LATERAL (
           SELECT x.latitude, x.longitude FROM vehicle_positions x
            WHERE x.tenant_id = s.tenant_id AND (x.shipment_id = s.id OR x.vehicle_id = s.vehicle_id) AND x.seen_at > now() - $1 * interval '1 minute' AND x.seen_at >= s.dispatched_at
            ORDER BY x.seen_at DESC LIMIT 1
         ) p ON true
         LEFT JOIN locations o ON o.id = s.origin_location_id AND s.dispatched_at > now() - interval '10 minutes'
         LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id
        WHERE s.status IN ('dispatched','in_transit') AND s.route_id IS NULL AND g.lat IS NOT NULL AND g.lng IS NOT NULL AND coalesce(p.latitude, o.latitude) IS NOT NULL AND coalesce(p.longitude, o.longitude) IS NOT NULL
          AND (a.shipment_id IS NULL OR a.checked_at < now() - (CASE WHEN a.arrives_at > now() + $4::int * interval '1 minute' THEN $3::int ELSE $2::int END) * interval '1 minute')
        ORDER BY a.checked_at NULLS FIRST LIMIT 200`,
      [SILENT_MINUTES, FRESH, FRESH_FAR, FAR_MINUTES],
    );
    for (const t of trips) {
      const way = await this.traffic.along([[t.fromLat, t.fromLng], [t.toLat, t.toLng]], t.type);
      await this.save(t, way ? { ...way.legs[0], route: way.path, source: 'traffic' } : this.guess(t));
    }
    return trips.length;
  }

  /** Vehicles with several stops: one question for all of them, in the order they are visited, with the time each stop takes. */
  private async refreshRoutes() {
    const routes: { tenantId: string; type: string | null; stopMinutes: number; stops: RouteStop[]; lat: number; lng: number; out: { id: string; status: string; leftAt: string }[]; done: string[] }[] = await this.db.query(
      `SELECT r.tenant_id AS "tenantId", v.type, r.stop_minutes AS "stopMinutes", r.stops, coalesce(p.latitude, o.latitude)::float AS lat, coalesce(p.longitude, o.longitude)::float AS lng, x.out, x.done
         FROM routes r
         JOIN tenants t ON t.id = r.tenant_id AND t.status <> 'suspended'
         JOIN LATERAL (SELECT json_agg(json_build_object('id', s.id, 'status', s.status, 'leftAt', s.dispatched_at)) FILTER (WHERE s.status IN ('dispatched','in_transit')) AS out, coalesce(json_agg(s.id) FILTER (WHERE s.status IN ('delivered','returned','delivery_failed')), '[]') AS done,
                              min(s.dispatched_at) AS left_at, min(coalesce(a.checked_at, '2000-01-01')) FILTER (WHERE s.status IN ('dispatched','in_transit') AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.stops) e WHERE e->>'shipmentId' = s.id::text AND e->>'kind' = 'drop' AND e->>'lat' IS NOT NULL)) AS checked
                         FROM shipments s LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id WHERE s.route_id = r.id) x ON x.out IS NOT NULL AND x.checked < now() - $2::int * interval '1 minute'
         LEFT JOIN vehicles v ON v.id = r.vehicle_id
         LEFT JOIN LATERAL (SELECT y.latitude, y.longitude FROM vehicle_positions y WHERE y.tenant_id = r.tenant_id AND (y.vehicle_id = r.vehicle_id OR y.shipment_id IN (SELECT id FROM shipments WHERE route_id = r.id))
                              AND y.seen_at > now() - $1 * interval '1 minute' AND y.seen_at >= x.left_at ORDER BY y.seen_at DESC LIMIT 1) p ON true
         LEFT JOIN locations o ON o.id = r.start_location_id AND x.left_at > now() - interval '10 minutes'
        WHERE r.cancelled_at IS NULL AND coalesce(p.latitude, o.latitude) IS NOT NULL LIMIT 100`,
      [SILENT_MINUTES, FRESH],
    );
    let told = 0;
    for (const r of routes) {
      const ahead = stopsAhead(r.stops, r.out, r.done);
      if (!ahead.length) continue;
      const places: Point[] = [[r.lat, r.lng], ...ahead.map((s): Point => [s.lat!, s.lng!])];
      const way = await this.traffic.along(places, r.type);
      let minutes = 0, km = 0, trafficMinutes = 0;
      for (const [n, stop] of ahead.entries()) {
        const l = way?.legs[n] ?? this.guess({ fromLat: places[n][0], fromLng: places[n][1], toLat: stop.lat!, toLng: stop.lng! });
        minutes += l.minutes + (n ? r.stopMinutes : 0);
        km += l.km;
        trafficMinutes += l.trafficMinutes;
        const s = r.out.find((x) => x.id === stop.shipmentId);
        if (stop.kind !== 'drop' || !s) continue;
        // The road shows on that customer's own page: never past the doors of others.
        await this.save({ id: s.id, tenantId: r.tenantId, leftAt: new Date(s.leftAt) }, { minutes, km, trafficMinutes, source: way ? 'traffic' : 'guess', route: way && ahead.length === 1 ? way.path : null });
        told++;
      }
    }
    return told;
  }

  /** Buses with passengers, by the id of their trip. Asked by the passengers module, every minute. */
  async refreshBuses() {
    const trips: (Trip & { minutes: number; aLat: number | null; aLng: number | null })[] = await this.db.query(
      `SELECT t.id, t.tenant_id AS "tenantId", t.departed_at AS "leftAt", v.type, t.minutes, b.latitude::float AS "toLat", b.longitude::float AS "toLng", o.latitude::float AS "aLat", o.longitude::float AS "aLng",
              coalesce(p.latitude, o.latitude)::float AS "fromLat", coalesce(p.longitude, o.longitude)::float AS "fromLng"
         FROM bus_trips t JOIN tenants n ON n.id = t.tenant_id AND n.status <> 'suspended' JOIN bus_lines l ON l.id = t.line_id JOIN terminals o ON o.id = l.from_id JOIN terminals b ON b.id = l.to_id LEFT JOIN vehicles v ON v.id = t.vehicle_id
         LEFT JOIN vehicle_positions p ON p.shipment_id = t.id AND p.seen_at > now() - $1 * interval '1 minute' AND p.seen_at >= t.departed_at
         LEFT JOIN shipment_arrivals a ON a.shipment_id = t.id
        WHERE t.status = 'departed' AND b.latitude IS NOT NULL AND b.longitude IS NOT NULL AND (p.id IS NOT NULL OR (t.departed_at > now() - interval '10 minutes' AND o.latitude IS NOT NULL AND o.longitude IS NOT NULL))
          AND (a.shipment_id IS NULL OR a.checked_at < now() - (CASE WHEN a.arrives_at > now() + $4::int * interval '1 minute' THEN $3::int ELSE $2::int END) * interval '1 minute')
        ORDER BY a.checked_at NULLS FIRST LIMIT 200`,
      [SILENT_MINUTES, FRESH, FRESH_FAR, FAR_MINUTES],
    );
    for (const t of trips) {
      const way = await this.traffic.along([[t.fromLat, t.fromLng], [t.toLat, t.toLng]], t.type);
      const km = kmBetween(t.fromLat, t.fromLng, t.toLat, t.toLng);
      await this.save(t, way ? { ...way.legs[0], route: way.path, source: 'traffic' } : { minutes: busMinutes(t.minutes, km, wayOf({ fromLat: t.aLat, fromLng: t.aLng, toLat: t.toLat, toLng: t.toLng })), km, trafficMinutes: 0, route: null, source: 'guess' });
    }
    return trips.length;
  }

  private async save(t: Pick<Trip, 'id' | 'tenantId' | 'leftAt'>, a: Answer) {
    await this.db.query(
        `INSERT INTO shipment_arrivals (shipment_id, tenant_id, arrives_at, km_left, traffic_minutes, source, route, planned_route, checked_at, first_arrives_at, first_checked_at, most_traffic_minutes)
         VALUES ($1, $2, now() + $3::float8 * interval '1 minute', $4, $5, $6, $7, $7, now(), now() + $3::float8 * interval '1 minute', now(), $5)
         ON CONFLICT (shipment_id) DO UPDATE SET arrives_at = excluded.arrives_at, km_left = excluded.km_left, traffic_minutes = excluded.traffic_minutes, source = excluded.source, route = excluded.route, checked_at = excluded.checked_at,
           -- The road it set out on stays, until it is sent out again.
           planned_route = CASE WHEN shipment_arrivals.first_checked_at >= $8 THEN coalesce(shipment_arrivals.planned_route, excluded.route) ELSE excluded.route END,
           off_since = CASE WHEN shipment_arrivals.first_checked_at >= $8 THEN shipment_arrivals.off_since END,
           -- The first answer and the worst traffic of this trip stay, for the reports. A shipment sent out again starts afresh.
           first_arrives_at = CASE WHEN shipment_arrivals.first_checked_at >= $8 THEN shipment_arrivals.first_arrives_at ELSE excluded.first_arrives_at END,
           most_traffic_minutes = CASE WHEN shipment_arrivals.first_checked_at >= $8 THEN greatest(shipment_arrivals.most_traffic_minutes, excluded.most_traffic_minutes) ELSE excluded.most_traffic_minutes END,
           first_checked_at = CASE WHEN shipment_arrivals.first_checked_at >= $8 THEN shipment_arrivals.first_checked_at ELSE excluded.first_checked_at END`,
        [t.id, t.tenantId, a.minutes, a.km, a.trafficMinutes, a.source, a.route && JSON.stringify(a.route), t.leftAt],
    );
  }

  private guess(t: Pick<Trip, 'fromLat' | 'fromLng' | 'toLat' | 'toLng'>): Answer {
    const km = kmBetween(t.fromLat, t.fromLng, t.toLat, t.toLng);
    return { minutes: guessMinutes(km), km, trafficMinutes: 0, route: null, source: 'guess' };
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
