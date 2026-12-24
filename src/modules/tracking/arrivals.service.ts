/**
 * ArrivalsService: when each shipment on the road should arrive. refresh() runs every minute (delivery-updates.module.ts)
 * and asks the traffic service (TomTom) about the trips whose answer is getting old: every FRESH minutes in the last hour
 * of a trip, less often before that. Without a key, or when TomTom can't answer or today's free share is used up, the
 * arrival is a guess from the distance. Only trips with a known place to go and a position heard lately are counted;
 * a trip that just left and isn't heard yet starts from its warehouse.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { guessMinutes, kmBetween, SILENT_MINUTES } from './tracking.service';

const FRESH = 5;
const FRESH_FAR = 15;
const FAR_MINUTES = 60;
/** TomTom gives 2,500 answers a day for free; a few are left for tests. */
const DAILY = 2400;
/** After TomTom fails, leave it alone for this long. */
const REST_MS = 10 * 60_000;
const ROUTE_POINTS = 200;

interface Trip { id: string; tenantId: string; leftAt: Date; type: string | null; fromLat: number; fromLng: number; toLat: number; toLng: number }
interface Answer { minutes: number; km: number; trafficMinutes: number; route: [number, number][] | null; source: 'traffic' | 'guess' }

@Injectable()
export class ArrivalsService {
  private readonly logger = new Logger(ArrivalsService.name);
  private used = { day: '', count: 0 };
  private restUntil = 0;

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly config: ConfigService,
  ) {}

  async refresh() {
    const trips: Trip[] = await this.db.query(
      `SELECT s.id, s.tenant_id AS "tenantId", s.dispatched_at AS "leftAt", v.type,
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
        WHERE s.status IN ('dispatched','in_transit') AND g.lat IS NOT NULL AND g.lng IS NOT NULL AND coalesce(p.latitude, o.latitude) IS NOT NULL AND coalesce(p.longitude, o.longitude) IS NOT NULL
          AND (a.shipment_id IS NULL OR a.checked_at < now() - (CASE WHEN a.arrives_at > now() + $4::int * interval '1 minute' THEN $3::int ELSE $2::int END) * interval '1 minute')
        ORDER BY a.checked_at NULLS FIRST LIMIT 200`,
      [SILENT_MINUTES, FRESH, FRESH_FAR, FAR_MINUTES],
    );
    for (const t of trips) {
      const a = (await this.ask(t)) ?? this.guess(t);
      await this.db.query(
        `INSERT INTO shipment_arrivals (shipment_id, tenant_id, arrives_at, km_left, traffic_minutes, source, route, checked_at, first_arrives_at, first_checked_at, most_traffic_minutes)
         VALUES ($1, $2, now() + $3::float8 * interval '1 minute', $4, $5, $6, $7, now(), now() + $3::float8 * interval '1 minute', now(), $5)
         ON CONFLICT (shipment_id) DO UPDATE SET arrives_at = excluded.arrives_at, km_left = excluded.km_left, traffic_minutes = excluded.traffic_minutes, source = excluded.source, route = excluded.route, checked_at = excluded.checked_at,
           -- The first answer and the worst traffic of this trip stay, for the reports. A shipment sent out again starts afresh.
           first_arrives_at = CASE WHEN shipment_arrivals.first_checked_at >= $8 THEN shipment_arrivals.first_arrives_at ELSE excluded.first_arrives_at END,
           most_traffic_minutes = CASE WHEN shipment_arrivals.first_checked_at >= $8 THEN greatest(shipment_arrivals.most_traffic_minutes, excluded.most_traffic_minutes) ELSE excluded.most_traffic_minutes END,
           first_checked_at = CASE WHEN shipment_arrivals.first_checked_at >= $8 THEN shipment_arrivals.first_checked_at ELSE excluded.first_checked_at END`,
        [t.id, t.tenantId, a.minutes, a.km, a.trafficMinutes, a.source, a.route && JSON.stringify(a.route), t.leftAt],
      );
    }
    return trips.length;
  }

  private guess(t: Trip): Answer {
    const km = kmBetween(t.fromLat, t.fromLng, t.toLat, t.toLng);
    return { minutes: guessMinutes(km), km, trafficMinutes: 0, route: null, source: 'guess' };
  }

  /** Null when there is no answer: the caller guesses. */
  private async ask(t: Trip): Promise<Answer | null> {
    const key = this.config.get<string>('TOMTOM_API_KEY');
    const day = new Date().toISOString().slice(0, 10);
    if (this.used.day !== day) this.used = { day, count: 0 };
    if (!key || Date.now() < this.restUntil || this.used.count >= DAILY) return null;
    this.used.count++;
    const mode = t.type === 'motorbike' ? 'motorcycle' : t.type === 'truck' || t.type === 'tanker' ? 'truck' : 'car';
    const url = `https://api.tomtom.com/routing/1/calculateRoute/${t.fromLat},${t.fromLng}:${t.toLat},${t.toLng}/json?${new URLSearchParams({ key, traffic: 'true', travelMode: mode })}`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      // 400: no road between these two places. Only this trip has the problem.
      if (res.status === 400) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const route = (await res.json()).routes[0];
      const points: [number, number][] = route.legs.flatMap((l: any) => l.points.map((p: any) => [p.latitude, p.longitude]));
      const every = Math.ceil(points.length / ROUTE_POINTS);
      const s = route.summary;
      return { minutes: s.travelTimeInSeconds / 60, km: s.lengthInMeters / 1000, trafficMinutes: Math.round((s.trafficDelayInSeconds ?? 0) / 60), route: points.filter((_, n) => n % every === 0 || n === points.length - 1), source: 'traffic' };
    } catch (e) {
      // Never the address: it holds the key.
      this.logger.warn(`TomTom gave no arrival time (${(e as Error).message}); guessing for ${REST_MS / 60_000} minutes.`);
      this.restUntil = Date.now() + REST_MS;
      return null;
    }
  }
}
