/**
 * FactsService: keeps the permanent store of figures (facts.entity.ts) up to date from the real records, in the background.
 *   totals   the days on which something changed are added up again (facts.sources.ts)
 *   trips    each finished trip is worked out once more whenever its shipment changes
 *   roads    the positions of whole past hours are added to the speeds, once each
 * One server at a time does this (JobsService.every); each step also takes a lock, so a second one could do no harm.
 */
import { Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { DIMENSIONS, FACT_SOURCES, FactSource } from './facts.sources';

/** A change saved by a long transaction can turn up a little after its own time. */
const LOOK_BACK_MINUTES = 15;
/** Every night, to catch what no "last changed" shows: a record moved to another day. */
const AGAIN_DAYS = 62;
const TRIPS_AT_ONCE = 200;
const PATH_POINTS = 120;
/** Closer together than this it stood still (positions wander a little). */
const STILL_KM = 0.1;
/** Two positions further apart in time than this say nothing about the road between them. */
const GAP_MINUTES = 10;
const FASTEST_KMH = 150;
const EPOCH = '1970-01-01T00:00:00Z';

const DIMS = Object.keys(DIMENSIONS);
/** Kilometres between two points, in SQL. Both must be there: least() skips a null. */
const km = (lat1: string, lng1: string, lat2: string, lng2: string) =>
  `(12742 * asin(least(1, sqrt(sin(radians((${lat2}) - (${lat1})) / 2) ^ 2 + cos(radians(${lat1})) * cos(radians(${lat2})) * sin(radians((${lng2}) - (${lng1})) / 2) ^ 2))))`;

@Injectable()
export class FactsService {
  private readonly logger = new Logger(FactsService.name);

  constructor(private readonly db: DataSource) {}

  /** Every few minutes. One part that fails doesn't stop the others; it is tried again next time. */
  async refresh() {
    const steps: [string, () => Promise<unknown>][] = [['trips', () => this.trips()], ['roads', () => this.roads()], ...FACT_SOURCES.map((s) => [s.key, () => this.totals(s)] as [string, () => Promise<unknown>])];
    const failed: string[] = [];
    for (const [name, step] of steps) {
      try {
        await step();
      } catch (e) {
        this.logger.error(`Working out "${name}" failed: ${(e as Error).message}`);
        failed.push(name);
      }
    }
    if (failed.length) throw new Error(`Not worked out: ${failed.join(', ')}`);
  }

  /** At night: the last two months once more, whatever changed. */
  async again() {
    for (const s of FACT_SOURCES) await this.totals(s, AGAIN_DAYS);
  }

  async totals(source: FactSource, againDays?: number) {
    const cols = DIMS.filter((d) => new RegExp(`\\b${d}\\b`).test(source.rows));
    await this.step(source.key, async (m, since) => {
      const which = againDays ? `day >= current_date - $1::int` : `changed_at >= $1::timestamptz - interval '${LOOK_BACK_MINUTES} minutes'`;
      await m.query(`CREATE TEMP TABLE days ON COMMIT DROP AS SELECT DISTINCT tenant_id, day FROM (${source.rows}) x WHERE ${which}`, [againDays ?? since]);
      // Days that lost their last record have no rows left to show it.
      if (againDays) await m.query(`INSERT INTO days SELECT DISTINCT tenant_id, day FROM day_totals WHERE source = $1 AND day >= current_date - $2::int`, [source.key, againDays]);
      await m.query(`DELETE FROM day_totals t USING days d WHERE t.source = $1 AND t.tenant_id = d.tenant_id AND t.day = d.day`, [source.key]);
      await m.query(
        `INSERT INTO day_totals (source, tenant_id, day, kind, ${cols.map((c) => `${c}, `).join('')}count, quantity, amount)
         SELECT $1, x.tenant_id, x.day, x.kind, ${cols.map((c) => `x.${c}, `).join('')}sum(x.count), sum(x.quantity), sum(x.amount)
           FROM (${source.rows}) x WHERE x.kind IS NOT NULL AND (x.tenant_id, x.day) IN (SELECT tenant_id, day FROM days)
          GROUP BY x.tenant_id, x.day, x.kind${cols.map((c) => `, x.${c}`).join('')}`,
        [source.key],
      );
      return !againDays;
    });
  }

  /** Works out trips that ended, or whose shipment changed since. What came from positions stays, once those are gone. */
  async trips() {
    for (;;) {
      const ids: { id: string }[] = await this.db.query(
        `SELECT s.id FROM shipments s LEFT JOIN trip_facts f ON f.shipment_id = s.id
          WHERE s.dispatched_at IS NOT NULL AND s.status IN ('delivered','delivery_failed','returned') AND (f.shipment_id IS NULL OR f.worked_out_at < s.updated_at)
          ORDER BY s.dispatched_at LIMIT $1`,
        [TRIPS_AT_ONCE],
      );
      if (ids.length) await this.workOut(ids.map((r) => r.id));
      if (ids.length < TRIPS_AT_ONCE) return;
    }
  }

  private workOut(ids: string[]) {
    return this.db.query(
      `WITH trip AS (
         SELECT s.*, z.timezone, coalesce(s.delivered_at, (SELECT max(e.occurred_at) FROM shipment_events e WHERE e.shipment_id = s.id AND e.to_status = 'delivery_failed'), s.updated_at) AS ended_at
           FROM shipments s JOIN organisation_settings z ON z.tenant_id = s.tenant_id WHERE s.id = ANY($1)
       ),
       seen AS (
         SELECT DISTINCT ON (t.id, p.seen_at) t.id, p.seen_at, p.latitude::float AS lat, p.longitude::float AS lng
           FROM trip t JOIN vehicle_trail p ON p.tenant_id = t.tenant_id AND (p.shipment_id = t.id OR p.vehicle_id = t.vehicle_id) AND p.seen_at BETWEEN t.dispatched_at AND t.ended_at
                AND (t.route_id IS NULL OR p.seen_at >= coalesce((SELECT max(b.delivered_at) FROM shipments b WHERE b.route_id = t.route_id AND b.id <> t.id AND b.delivered_at < t.ended_at), t.dispatched_at))
          ORDER BY t.id, p.seen_at
       ),
       legs AS (
         SELECT id, seen_at, lat, lng, row_number() OVER w AS n, count(*) OVER (PARTITION BY id) AS total,
                extract(epoch FROM seen_at - lag(seen_at) OVER w) / 60 AS minutes, CASE WHEN lag(lat) OVER w IS NOT NULL THEN ${km('lag(lat) OVER w', 'lag(lng) OVER w', 'lat', 'lng')} END AS km
           FROM seen WINDOW w AS (PARTITION BY id ORDER BY seen_at)
       ),
       driven AS (
         SELECT id, sum(km) AS km, coalesce(sum(minutes) FILTER (WHERE km < ${STILL_KM}), 0)::int AS still,
                jsonb_agg(jsonb_build_array(round(lat::numeric, 5), round(lng::numeric, 5)) ORDER BY seen_at) FILTER (WHERE (n - 1) % greatest(1, ceil(total / ${PATH_POINTS - 1}.0)::int) = 0 OR n = total) AS path
           FROM legs GROUP BY id HAVING count(*) > 1
       )
       INSERT INTO trip_facts (shipment_id, tenant_id, branch_id, source_type, outcome, day, weekday, hour, left_at, ended_at, minutes, expected_minutes, on_time, origin_location_id, destination_location_id, area,
                               from_lat, from_lng, to_lat, to_lng, partner_id, driver_id, vehicle_id, vehicle_type, km, still_minutes, traffic_minutes, units, weight_kg, path, worked_out_at)
       SELECT t.id, t.tenant_id, t.branch_id, t.source_type::text, CASE WHEN t.status = 'delivered' THEN 'delivered' ELSE 'failed' END,
              (t.dispatched_at AT TIME ZONE t.timezone)::date, extract(isodow FROM t.dispatched_at AT TIME ZONE t.timezone), extract(hour FROM t.dispatched_at AT TIME ZONE t.timezone),
              t.dispatched_at, t.ended_at, greatest(0, round(extract(epoch FROM t.ended_at - t.dispatched_at) / 60)),
              CASE WHEN a.first_checked_at >= t.dispatched_at THEN round(extract(epoch FROM a.first_arrives_at - t.dispatched_at) / 60) END,
              t.on_time, t.origin_location_id, t.destination_location_id,
              left(coalesce(nullif(l.address->>'city', ''), nullif(l.address->>'state', ''), nullif(t.destination_address->>'city', ''), nullif(t.destination_address->>'state', '')), 120),
              coalesce(o.latitude, (t.pickup_address->>'latitude')::numeric), coalesce(o.longitude, (t.pickup_address->>'longitude')::numeric),
              coalesce(l.latitude, (t.destination_address->>'latitude')::numeric), coalesce(l.longitude, (t.destination_address->>'longitude')::numeric),
              coalesce(r.customer_partner_id, t.customer_partner_id), t.driver_id, t.vehicle_id, v.type::text,
              d.km, d.still, CASE WHEN a.first_checked_at >= t.dispatched_at AND a.source = 'traffic' THEN a.most_traffic_minutes END,
              coalesce(g.units, 0), CASE WHEN g.weighed THEN g.kg END, d.path, now()
         FROM trip t
         LEFT JOIN driven d ON d.id = t.id
         LEFT JOIN shipment_arrivals a ON a.shipment_id = t.id
         LEFT JOIN orders r ON r.id = t.order_id
         LEFT JOIN vehicles v ON v.id = t.vehicle_id
         LEFT JOIN locations o ON o.id = t.origin_location_id
         LEFT JOIN locations l ON l.id = t.destination_location_id
         LEFT JOIN LATERAL (
           SELECT sum(q) AS units, sum(q * p.weight_kg) AS kg, bool_and(p.weight_kg IS NOT NULL) AS weighed
             FROM (SELECT product_id, coalesce(quantity_loaded, quantity_planned) AS q FROM shipment_lines WHERE shipment_id = t.id) x LEFT JOIN products p ON p.id = x.product_id
         ) g ON true
       ON CONFLICT (shipment_id) DO UPDATE SET branch_id = excluded.branch_id, outcome = excluded.outcome, day = excluded.day, weekday = excluded.weekday, hour = excluded.hour,
         left_at = excluded.left_at, ended_at = excluded.ended_at, minutes = excluded.minutes, expected_minutes = coalesce(excluded.expected_minutes, trip_facts.expected_minutes), on_time = excluded.on_time,
         origin_location_id = excluded.origin_location_id, destination_location_id = excluded.destination_location_id, area = excluded.area, from_lat = excluded.from_lat, from_lng = excluded.from_lng, to_lat = excluded.to_lat, to_lng = excluded.to_lng,
         partner_id = excluded.partner_id, driver_id = excluded.driver_id, vehicle_id = excluded.vehicle_id, vehicle_type = excluded.vehicle_type, km = coalesce(excluded.km, trip_facts.km), still_minutes = coalesce(excluded.still_minutes, trip_facts.still_minutes),
         traffic_minutes = coalesce(excluded.traffic_minutes, trip_facts.traffic_minutes), units = excluded.units, weight_kg = excluded.weight_kg, path = coalesce(excluded.path, trip_facts.path), worked_out_at = excluded.worked_out_at`,
      [ids],
    );
  }

  /** Whole past hours only, each exactly once: the speeds and how far they go are saved together. */
  async roads() {
    await this.step('roads', async (m, since) => {
      const [{ until }] = await m.query(`SELECT date_trunc('hour', now()) AS until`);
      if (until <= since) return false;
      await m.query(
        `INSERT INTO road_speeds (tenant_id, lat, lng, month, weekday, hour, passes, km, minutes)
         SELECT tenant_id, floor((lat + was_lat) / 2 * 100), floor((lng + was_lng) / 2 * 100), date_trunc('month', at)::date, extract(isodow FROM at), extract(hour FROM at), count(*), sum(km), sum(minutes)
           FROM (
             SELECT *, ${km('was_lat', 'was_lng', 'lat', 'lng')} AS km, extract(epoch FROM seen_at - was_at) / 60 AS minutes, seen_at AT TIME ZONE timezone AS at
               FROM (
                 SELECT p.tenant_id, p.seen_at, p.lat, p.lng, z.timezone, lag(p.lat) OVER w AS was_lat, lag(p.lng) OVER w AS was_lng, lag(p.seen_at) OVER w AS was_at
                   FROM (SELECT DISTINCT ON (tenant_id, coalesce(vehicle_id, shipment_id), seen_at) tenant_id, coalesce(vehicle_id, shipment_id) AS mover, seen_at, latitude::float AS lat, longitude::float AS lng
                           FROM vehicle_trail WHERE seen_at >= $1::timestamptz - interval '${GAP_MINUTES} minutes' AND seen_at < $2) p
                   JOIN organisation_settings z ON z.tenant_id = p.tenant_id
                 WINDOW w AS (PARTITION BY p.tenant_id, p.mover ORDER BY p.seen_at)
               ) pairs WHERE was_at IS NOT NULL AND seen_at >= $1
           ) legs
          WHERE km >= ${STILL_KM} AND minutes <= ${GAP_MINUTES} AND km / minutes * 60 <= ${FASTEST_KMH}
          GROUP BY 1, 2, 3, 4, 5, 6
         ON CONFLICT (tenant_id, lat, lng, month, weekday, hour) DO UPDATE SET passes = road_speeds.passes + excluded.passes, km = road_speeds.km + excluded.km, minutes = road_speeds.minutes + excluded.minutes`,
        [since, until],
      );
      return until;
    });
  }

  /** Runs one step in a transaction that holds its place. `work` says how far it got: a time, true for "now", false for no further. */
  private async step(source: string, work: (m: EntityManager, since: Date) => Promise<Date | boolean>) {
    await this.db.transaction(async (m) => {
      await m.query(`INSERT INTO fact_progress (source, until) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [source, EPOCH]);
      const [{ until, now }] = await m.query(`SELECT until, now() AS now FROM fact_progress WHERE source = $1 FOR UPDATE`, [source]);
      const reached = await work(m, until);
      if (reached) await m.query(`UPDATE fact_progress SET until = $2 WHERE source = $1`, [source, reached === true ? now : reached]);
    });
  }
}
