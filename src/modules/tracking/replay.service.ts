/**
 * Replay: one rider's day, for the office. The way they went, and what happened, in plain lines with a time.
 *   riders   who had something on a day, and how many they delivered
 *   day      the places they were seen at, the stops in order, and the times nobody knows about
 * Only what is known is said. Between two places too long apart nothing is drawn: Atlas doesn't know which way they went.
 * A delivery counts for whoever carried it then, also when somebody else took it later.
 */
import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { BranchScope } from '../access/access.service';
import { REASON_WORDS, span, WORDS } from '../road/road.service';
import type { Reason, RoadKind } from '../road/road.entity';
import { kmBetween } from './tracking.service';

/** A phone that shares its place is heard at least every 5 minutes, also when it stands still. After this long without it, the way is not known. */
export const QUIET_SECONDS = 10 * 60;
/** In the same place for this long is worth a line. */
const STOOD_SECONDS = 15 * 60;
const SAME_PLACE_KM = 0.08;
/** Several deliveries picked up one after another are one stop. */
const TOGETHER_SECONDS = 10 * 60;

/** Epoch seconds and a place, to keep it small. */
export type Point = [at: number, latitude: number, longitude: number];
export type StopKind = 'picked_up' | 'delivered' | 'failed' | 'returned' | 'stood' | 'place' | 'sos' | 'problem' | 'off_route';
export interface Stop { at: number; until: number | null; kind: StopKind; title: string; detail: string | null; latitude: number | null; longitude: number | null; deliveries: { id: string; number: string }[] }
/** quiet: they had a delivery with them, and the phone said nothing. free: nothing with them, so nothing is recorded. */
export interface Gap { from: number; to: number; kind: 'quiet' | 'free' }
interface Carried { from: number; to: number }

const only = (scope: BranchScope, branchId?: string): string[] | null => (branchId ? (scope === 'all' || scope.includes(branchId) ? [branchId] : []) : scope === 'all' ? null : scope);
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const HOW: Record<string, string> = { photo: 'Without the code, a photo was taken', wrong_code: 'With a wrong code, a photo was taken', none: 'Without the code' };
/** Who had delivery s at the moment `at`: a rider who couldn't deliver it had it until then, even if somebody else took it after. */
const CARRIER = (at: string) => `coalesce((SELECT f.driver_id FROM failed_visits f WHERE f.tenant_id = s.tenant_id AND f.shipment_id = s.id AND f.at >= ${at} ORDER BY f.at LIMIT 1), s.driver_id)`;
/** The business's own day $2 in its time zone $3. */
const TODAY = (at: string) => `${at} >= ($2::date::timestamp AT TIME ZONE $3) AND ${at} < (($2::date + 1)::timestamp AT TIME ZONE $3)`;

@Injectable()
export class ReplayService {
  constructor(private readonly db: DataSource) {}

  /** Riders with something to show on that day. `deliveries` is null for whoever may not see deliveries. */
  async riders(tenantId: string, scope: BranchScope, shipments: BranchScope | null, day: string, timezone: string, branchId?: string) {
    const data: { id: string; name: string; deliveries: number }[] = await this.db.query(
      `WITH seen AS (
         SELECT DISTINCT t.driver_id AS id FROM vehicle_trail t WHERE t.tenant_id = $1 AND t.driver_id IS NOT NULL AND ${TODAY('t.seen_at')}
       ), done AS (
         SELECT s.driver_id AS id, count(*)::int AS n FROM shipments s
          WHERE s.tenant_id = $1 AND s.driver_id IS NOT NULL AND s.status::text = 'delivered' AND ${TODAY('s.delivered_at')} AND $5::boolean AND ($6::uuid[] IS NULL OR s.branch_id = ANY($6)) GROUP BY 1
       ), tried AS (SELECT DISTINCT f.driver_id AS id FROM failed_visits f JOIN shipments s ON s.id = f.shipment_id AND s.tenant_id = $1
          WHERE f.tenant_id = $1 AND f.driver_id IS NOT NULL AND ${TODAY('f.at')} AND $5::boolean AND ($6::uuid[] IS NULL OR s.branch_id = ANY($6)))
       SELECT d.id, d.full_name AS name, coalesce(done.n, 0) AS deliveries FROM drivers d LEFT JOIN done ON done.id = d.id
        WHERE d.tenant_id = $1 AND ($4::uuid[] IS NULL OR d.branch_id = ANY($4)) AND (done.id IS NOT NULL OR d.id IN (SELECT id FROM seen) OR d.id IN (SELECT id FROM tried))
        ORDER BY d.full_name, d.id`,
      [tenantId, day, timezone, only(scope, branchId), shipments !== null, shipments === null || shipments === 'all' ? null : shipments]);
    return { data: data.map((r) => ({ ...r, deliveries: shipments === null ? null : r.deliveries })) };
  }

  /** `shipments` null: this person may see where riders went, not what they carried. */
  async day(tenantId: string, scope: BranchScope, shipments: BranchScope | null, driverId: string, day: string, timezone: string, now = Math.floor(Date.now() / 1000)) {
    const [rider] = await this.db.query(`SELECT id, full_name AS name, branch_id AS "branchId" FROM drivers WHERE tenant_id = $1 AND id = $2`, [tenantId, driverId]);
    if (!rider || (scope !== 'all' && !scope.includes(rider.branchId))) throw new NotFoundException({ code: 'DRIVER_NOT_FOUND', message: 'Rider not found.' });
    const mine = [tenantId, day, timezone, driverId], sees = [...mine, shipments === null || shipments === 'all' ? null : shipments];
    const none = Promise.resolve([] as any[]);
    const may = shipments !== null;
    const [seen, vehicles, carried, picked, done, tried, back, road]: any[][] = await Promise.all([
      this.db.query(
        `SELECT DISTINCT ON (date_trunc('minute', t.seen_at)) extract(epoch FROM t.seen_at)::int AS at, t.latitude::float AS lat, t.longitude::float AS lng
           FROM vehicle_trail t WHERE t.tenant_id = $1 AND t.driver_id = $4 AND ${TODAY('t.seen_at')} ORDER BY date_trunc('minute', t.seen_at), t.seen_at`, mine),
      this.db.query(
        `SELECT v.registration_number AS "registrationNumber", v.type FROM vehicle_trail t JOIN vehicles v ON v.id = t.vehicle_id AND v.tenant_id = $1
          WHERE t.tenant_id = $1 AND t.driver_id = $4 AND ${TODAY('t.seen_at')} GROUP BY v.id ORDER BY max(t.seen_at) DESC LIMIT 1`, mine),
      // From each time it left until it was delivered, brought back or taken off the road. Asked for everybody: it only says why nothing was heard.
      this.db.query(
        `SELECT extract(epoch FROM e.occurred_at)::int AS "from",
                extract(epoch FROM (SELECT min(CASE WHEN x.to_status = 'delivered' THEN least(x.occurred_at, s.delivered_at) ELSE x.occurred_at END) FROM shipment_events x
                  WHERE x.tenant_id = $1 AND x.shipment_id = s.id AND x.occurred_at > e.occurred_at AND x.to_status NOT IN ('dispatched','in_transit','delivery_failed')))::int AS "to"
           FROM shipment_events e JOIN shipments s ON s.id = e.shipment_id AND s.tenant_id = $1
          WHERE e.tenant_id = $1 AND e.to_status = 'dispatched' AND e.occurred_at < (($2::date + 1)::timestamp AT TIME ZONE $3) AND e.occurred_at > (($2::date - 7)::timestamp AT TIME ZONE $3) AND ${CARRIER('e.occurred_at')} = $4`, mine),
      // The rider confirms the goods; without that, when it was sent off.
      !may ? none : this.db.query(
        `SELECT extract(epoch FROM z.at)::int AS at, z.lat, z.lng, s.id, s.number, p.name AS client FROM shipments s
           JOIN LATERAL (SELECT coalesce(c.at, e.occurred_at) AS at, c.lat, c.lng FROM shipment_events e
             LEFT JOIN LATERAL (SELECT coalesce(c.happened_at, c.recorded_at) AS at, c.latitude::float AS lat, c.longitude::float AS lng FROM custody_records c
               WHERE c.tenant_id = $1 AND c.shipment_id = s.id AND c.kind = 'loading_confirmed' ORDER BY c.recorded_at LIMIT 1) c ON true
             WHERE e.tenant_id = $1 AND e.shipment_id = s.id AND e.to_status = 'dispatched' ORDER BY e.occurred_at LIMIT 1) z ON true
           LEFT JOIN partners p ON p.id = s.customer_partner_id AND p.tenant_id = $1
          WHERE s.tenant_id = $1 AND s.id IN (SELECT x.shipment_id FROM shipment_events x WHERE x.tenant_id = $1 AND x.to_status = 'dispatched' AND x.occurred_at > (($2::date - 3)::timestamp AT TIME ZONE $3) AND x.occurred_at < (($2::date + 2)::timestamp AT TIME ZONE $3))
            AND ${TODAY('z.at')} AND ${CARRIER('z.at')} = $4 AND ($5::uuid[] IS NULL OR s.branch_id = ANY($5)) ORDER BY z.at, s.number`, sees),
      !may ? none : this.db.query(
        `SELECT extract(epoch FROM s.delivered_at)::int AS at, c.lat, c.lng, c.how, s.id, s.number, s.receiver_name AS receiver, p.name AS client FROM shipments s
           LEFT JOIN LATERAL (SELECT latitude::float AS lat, longitude::float AS lng, proof_method AS how FROM custody_records c WHERE c.tenant_id = $1 AND c.shipment_id = s.id AND c.kind = 'delivered' ORDER BY c.recorded_at DESC LIMIT 1) c ON true
           LEFT JOIN partners p ON p.id = s.customer_partner_id AND p.tenant_id = $1
          WHERE s.tenant_id = $1 AND s.driver_id = $4 AND s.status::text = 'delivered' AND ${TODAY('s.delivered_at')} AND ($5::uuid[] IS NULL OR s.branch_id = ANY($5))`, sees),
      !may ? none : this.db.query(
        `SELECT extract(epoch FROM f.at)::int AS at, f.latitude::float AS lat, f.longitude::float AS lng, f.reason, s.id, s.number, s.receiver_name AS receiver, p.name AS client
           FROM failed_visits f JOIN shipments s ON s.id = f.shipment_id AND s.tenant_id = $1 LEFT JOIN partners p ON p.id = s.customer_partner_id AND p.tenant_id = $1
          WHERE f.tenant_id = $1 AND f.driver_id = $4 AND ${TODAY('f.at')} AND ($5::uuid[] IS NULL OR s.branch_id = ANY($5))`, sees),
      !may ? none : this.db.query(
        `SELECT extract(epoch FROM e.occurred_at)::int AS at, s.id, s.number, p.name AS client FROM shipment_events e JOIN shipments s ON s.id = e.shipment_id AND s.tenant_id = $1
           LEFT JOIN partners p ON p.id = s.customer_partner_id AND p.tenant_id = $1
          WHERE e.tenant_id = $1 AND e.to_status = 'returned' AND s.driver_id = $4 AND ${TODAY('e.occurred_at')} AND ($5::uuid[] IS NULL OR s.branch_id = ANY($5))`, sees),
      !may ? none : this.db.query(
        `SELECT extract(epoch FROM e.started_at)::int AS at, extract(epoch FROM e.ended_at)::int AS until, e.kind, e.place, e.place_kind AS "placeKind", e.note, e.answer, e.answer_note AS "answerNote", e.latitude::float AS lat, e.longitude::float AS lng, s.id, s.number
           FROM road_events e JOIN shipments s ON s.id = e.shipment_id AND s.tenant_id = $1
          WHERE e.tenant_id = $1 AND e.driver_id = $4 AND e.kind NOT IN ('late_ahead','not_ready','never_came','no_code') AND ${TODAY('e.started_at')} AND ($5::uuid[] IS NULL OR s.branch_id = ANY($5)) ORDER BY e.started_at`, sees),
    ]);

    const points: Point[] = seen.map((p) => [p.at, p.lat, p.lng]);
    const of = (r: any) => [{ id: r.id as string, number: r.number as string }];
    /** Where the phone was then, when what happened has no place of its own. */
    const place = (r: any) => (r.lat != null ? { latitude: r.lat as number, longitude: r.lng as number } : near(points, r.at));
    const stops: Stop[] = [];
    for (const group of together(picked)) {
      const clients = [...new Set(group.map((r) => r.client).filter(Boolean))];
      stops.push({ at: group[0].at, until: null, kind: 'picked_up', title: group.length === 1 ? `Picked up${clients[0] ? ` for ${clients[0]}` : ''}` : `Picked up ${group.length} deliveries${clients.length === 1 ? ` for ${clients[0]}` : ''}`,
        detail: clients.length > 1 ? `For ${clients.slice(0, 3).join(', ')}${clients.length > 3 ? ` and ${clients.length - 3} more` : ''}` : null, ...place(group.find((r) => r.lat != null) ?? group[0]), deliveries: group.flatMap(of) });
    }
    for (const r of done) stops.push({ at: r.at, until: null, kind: 'delivered', title: `Delivered${r.receiver ? ` to ${r.receiver}` : ''}`, detail: [r.client && `For ${r.client}`, HOW[r.how]].filter(Boolean).join('. ') || null, ...place(r), deliveries: of(r) });
    for (const r of tried) stops.push({ at: r.at, until: null, kind: 'failed', title: `Couldn't deliver${r.receiver ? ` to ${r.receiver}` : ''}`, detail: [upper(r.reason), r.client && `For ${r.client}`].filter(Boolean).join('. '), ...place(r), deliveries: of(r) });
    for (const group of together(back)) stops.push({ at: group[0].at, until: null, kind: 'returned', title: group.length === 1 ? `Brought back${group[0].client ? `, for ${group[0].client}` : ''}` : `Brought back ${group.length} deliveries`, detail: null, ...place(group[0]), deliveries: group.flatMap(of) });

    // One thing on the road is one line, however many deliveries it was written for.
    const said = new Set<string>(), told = road.filter((e) => { const key = `${e.kind}:${e.place ?? ''}:${Math.round(e.at / 120)}`; return !said.has(key) && !!said.add(key); });
    const answerOf = (e: any) => (e?.answer ? `They said: ${REASON_WORDS[e.answer as Reason]}${e.answerNote ? `, "${e.answerNote}"` : ''}` : null);
    const during = (e: any, s: { at: number; until: number }) => e.at < s.until && (e.until ?? now) > s.at;
    for (const s of stood(points)) {
      // What happened there explains it: the line says how long, and it isn't said twice.
      const here = stops.find((x) => x.until === null && x.at >= s.at - 120 && x.at <= s.until + 120 && ['picked_up', 'delivered', 'failed'].includes(x.kind));
      if (here) { here.detail = [here.detail, `There for ${span((s.until - s.at) / 60)}`].filter(Boolean).join('. '); continue; }
      const visit = told.find((e) => e.kind === 'visit' && e.placeKind !== 'customer' && during(e, s)), why = told.find((e) => e.kind === 'stopped' && during(e, s));
      stops.push({ at: s.at, until: s.until, kind: visit ? 'place' : 'stood', title: visit ? `At ${visit.place} for ${span((s.until - s.at) / 60)}` : `Stood still for ${span((s.until - s.at) / 60)}`, detail: answerOf(why), latitude: s.latitude, longitude: s.longitude, deliveries: [] });
    }
    for (const e of told) {
      if (e.kind === 'visit' || e.kind === 'stopped') continue;
      stops.push({ at: e.at, until: e.until, kind: e.kind === 'sos' ? 'sos' : e.kind === 'off_route' ? 'off_route' : 'problem', title: WORDS[e.kind as RoadKind], detail: [e.kind !== 'off_route' && e.note, answerOf(e)].filter(Boolean).join('. ') || null, ...place(e), deliveries: [] });
    }
    stops.sort((a, b) => a.at - b.at);

    const out: Carried[] = carried.map((c) => ({ from: c.from, to: c.to ?? now }));
    const isToday = out.some((c) => c.to === now) && points.length > 0 && (await this.isToday(day, timezone));
    return {
      day, rider: { id: rider.id as string, name: rider.name as string }, vehicle: (vehicles[0] as { registrationNumber: string; type: string } | undefined) ?? null,
      delivered: may ? done.length : null, km: Math.round(way(points) * 10) / 10,
      points, stops, gaps: gaps(points, out, isToday ? now : undefined),
    };
  }

  private async isToday(day: string, timezone: string) {
    return ((await this.db.query(`SELECT (now() AT TIME ZONE $2)::date = $1::date AS is`, [day, timezone])) as { is: boolean }[])[0].is;
  }
}

/** The nearest time the phone was heard, if that was within three minutes. */
export function near(points: Point[], at: number) {
  const best = points.reduce<Point | null>((b, p) => (!b || Math.abs(p[0] - at) < Math.abs(b[0] - at) ? p : b), null);
  return best && Math.abs(best[0] - at) <= 180 ? { latitude: best[1], longitude: best[2] } : { latitude: null, longitude: null };
}

function together(rows: any[]) {
  const groups: any[][] = [];
  for (const r of [...rows].sort((a, b) => a.at - b.at)) {
    const last = groups.at(-1);
    if (last && r.at - last[0].at <= TOGETHER_SECONDS) last.push(r);
    else groups.push([r]);
  }
  return groups;
}

/** Times it stayed in one place. It ends when the phone is next heard somewhere else, or at the last time it was heard there. */
export function stood(points: Point[]) {
  const list: { at: number; until: number; latitude: number; longitude: number }[] = [];
  for (let i = 0; i < points.length; ) {
    let j = i;
    while (j + 1 < points.length && points[j + 1][0] - points[j][0] < QUIET_SECONDS && kmBetween(points[i][1], points[i][2], points[j + 1][1], points[j + 1][2]) < SAME_PLACE_KM) j++;
    const next = points[j + 1], until = next && next[0] - points[j][0] < QUIET_SECONDS ? next[0] : points[j][0];
    if (until - points[i][0] >= STOOD_SECONDS && j > i) list.push({ at: points[i][0], until, latitude: points[i][1], longitude: points[i][2] });
    i = j + 1;
  }
  return list;
}

/** Times without a place: `now` only for today, when the phone may be silent still. */
export function gaps(points: Point[], carried: Carried[], now?: number): Gap[] {
  const at = [...points.map((p) => p[0]), ...(now ? [now] : [])];
  return at.slice(1).flatMap((to, i) => {
    const from = at[i];
    if (to - from < QUIET_SECONDS) return [];
    // With a delivery then, and not just at the edge of it: the phone should have been heard.
    const busy = Math.max(0, ...carried.map((c) => Math.min(c.to, to) - Math.max(c.from, from)));
    return [{ from, to, kind: busy >= Math.min(QUIET_SECONDS, (to - from) / 2) ? 'quiet' as const : 'free' as const }];
  });
}

const way = (points: Point[]) => points.slice(1).reduce((n, p, i) => n + (p[0] - points[i][0] < QUIET_SECONDS ? kmBetween(points[i][1], points[i][2], p[1], p[2]) : 0), 0);
