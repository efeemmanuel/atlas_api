/**
 * RoadViewsService: what the command center shows besides the map.
 *   attention   everything that needs somebody, worst first
 *   ahead       deliveries due by today: which will be in time, which won't, and by when the others have to leave
 *   story       one trip from beginning to now: load, speed, stops, papers, money, messages
 */
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { BranchScope } from '../access/access.service';
import { guessMinutes, kmBetween, MapAccess, TrackingService } from '../tracking/tracking.service';
import { CLOSING, REASON_WORDS, span, WORDS } from './road.service';
import type { Reason, RoadKind } from './road.entity';

type Tone = 'bad' | 'warn' | 'info';
export interface Attention {
  id: string; kind: string; tone: Tone; title: string; why: string; at: Date | null;
  /** What to pick on the map. */
  itemId: string; shipmentId: string | null;
  /** A bus with passengers: handled on its trip. */
  tripId: string | null;
  /** Can be marked as handled. */
  eventId: string | null;
}
const RANK: Record<string, number> = { sos: 0, accident: 1, breakdown: 2, danger: 3, seal_broken: 3, count_diff: 4, failed: 4, check_failed: 4, not_ready: 6, police: 5, late_ahead: 6, late: 7, off_route: 8, stopped: 9, checkpoint: 10, bad_road: 11, other: 12, silent: 13 };
const since = (d: Date) => span((Date.now() - new Date(d).getTime()) / 60_000);
const only = (scope: BranchScope, branchId?: string): string[] | null => (branchId ? (scope === 'all' || scope.includes(branchId) ? [branchId] : []) : scope === 'all' ? null : scope);
/** Faster than this is a GPS that jumped, not a truck. */
const NO_TRUCK_KMH = 160;

@Injectable()
export class RoadViewsService {
  constructor(@InjectDataSource() private readonly db: DataSource, private readonly tracking: TrackingService) {}

  async attention(tenantId: string, access: MapAccess, branchId?: string): Promise<Attention[]> {
    const [{ items }, events, buses] = await Promise.all([
      this.tracking.map(tenantId, access, branchId),
      access.shipments === null
        ? []
        : (this.db.query(
            `SELECT e.id, e.kind, e.place, e.note, e.started_at AS "startedAt", e.asked_at AS "askedAt", e.answer, e.answer_note AS "answerNote", s.id AS "shipmentId", s.vehicle_id AS "vehicleId", s.number,
                    coalesce(v.registration_number, s.truck_plate, s.provider_name, s.number) AS truck, a.arrives_at AS "arrivesAt", ${CLOSING} AS closing, o.timezone
               FROM road_events e JOIN shipments s ON s.id = e.shipment_id AND s.tenant_id = $1 JOIN organisation_settings o ON o.tenant_id = $1 LEFT JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = $1 LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id
              WHERE e.tenant_id = $1 AND e.ended_at IS NULL AND e.handled_at IS NULL AND (e.kind <> 'visit' OR e.danger) AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) ORDER BY e.started_at LIMIT 300`,
            [tenantId, only(access.shipments, branchId)],
          ) as Promise<any[]>),
      !access.trips
        ? []
        : (this.db.query(
            `SELECT e.id, e.kind, e.note, e.started_at AS "startedAt", t.id AS "tripId", t.vehicle_id AS "vehicleId", coalesce(v.registration_number, t.number) AS truck FROM road_events e JOIN bus_trips t ON t.id = e.shipment_id AND t.tenant_id = $1 LEFT JOIN vehicles v ON v.id = t.vehicle_id AND v.tenant_id = $1
              WHERE e.tenant_id = $1 AND e.ended_at IS NULL AND ($2::uuid[] IS NULL OR t.branch_id = ANY($2) OR t.to_branch_id = ANY($2)) ORDER BY e.started_at LIMIT 100`,
            [tenantId, only(access.trips, branchId)],
          ) as Promise<any[]>),
    ]);
    const list: Attention[] = [...events, ...buses].map((e) => {
      const long = span((Date.now() - new Date(e.startedAt).getTime()) / 60_000);
      const clock = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeStyle: 'short', timeZone: e.timezone }).format(new Date(d));
      const driver = e.answer ? `The driver said: ${REASON_WORDS[e.answer as Reason]}${e.answerNote ? `, "${e.answerNote}"` : ''}.` : e.askedAt ? 'The driver was asked why. No answer yet.' : "The driver's page isn't open, so nobody was asked yet.";
      const kind = e.kind === 'visit' ? 'danger' : (e.kind as RoadKind);
      const why = kind === 'danger' ? `In ${e.place} for ${long}.` : kind === 'late_ahead' ? `Arrives about ${clock(e.arrivesAt)}, deliveries are taken until ${clock(e.closing)}.` : ['stopped', 'off_route'].includes(kind) ? `For ${long}. ${driver}` : (e.note ?? (Date.now() - new Date(e.startedAt).getTime() < 60_000 ? 'Reported just now.' : `Reported ${long} ago.`));
      return { id: e.id, kind, tone: ['sos', 'accident', 'breakdown', 'danger', 'seal_broken', 'check_failed', 'count_diff'].includes(kind) ? 'bad' : e.answer ? 'info' : 'warn', title: `${e.truck}: ${kind === 'danger' ? 'in a danger area' : kind === 'sos' ? 'SOS' : WORDS[kind].toLowerCase()}`, why, at: e.startedAt, itemId: e.vehicleId ?? e.shipmentId ?? e.tripId, shipmentId: e.shipmentId ?? null, tripId: e.tripId ?? null, eventId: kind === 'danger' ? null : e.id };
    });
    for (const i of items) {
      if (!['failed', 'late', 'silent'].includes(i.state) && !(i.state === 'stopped' && i.trip)) continue;
      const truck = i.vehicle?.registrationNumber ?? i.shipment?.truck?.plate ?? i.shipment?.provider ?? 'Transport company';
      const why = i.state === 'failed' ? 'The delivery failed and the goods are still on it.' : i.state === 'stopped' ? `With ${i.trip!.passengers} ${i.trip!.passengers === 1 ? 'passenger' : 'passengers'}, for ${since(i.stoppedSince!)}. Call the driver and ask.` : i.state === 'late' && i.trip ? `It should have been at ${i.trip.destination.name} ${since(i.trip.dueAt)} ago.` : i.state === 'late' ? `It was due ${i.shipment?.dueBy ? new Date(i.shipment.dueBy).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : 'before today'}.` : i.position ? 'No position for a while. Often the page was only closed.' : 'Nobody shares a position yet.';
      list.push({ id: `${i.state}:${i.id}`, kind: i.state, tone: i.state === 'failed' ? 'bad' : ['late', 'stopped'].includes(i.state) ? 'warn' : 'info', title: `${truck}: ${{ failed: 'delivery failed', late: 'late', stopped: 'standing still', silent: 'no signal' }[i.state as 'late']}`, why, at: i.state === 'silent' ? (i.position?.seenAt ?? null) : null, itemId: i.id, shipmentId: i.shipment?.id ?? null, tripId: i.trip?.id ?? null, eventId: null });
    }
    return list.sort((a, b) => RANK[a.kind] - RANK[b.kind] || new Date(a.at ?? 0).getTime() - new Date(b.at ?? 0).getTime());
  }

  /** Times come from the traffic service where it answered, else from the distance (`rough`). Null = not known, and it says so. */
  async ahead(tenantId: string, scope: BranchScope, branchId?: string) {
    const rows: any[] = await this.db.query(
      `SELECT s.id, s.number, s.status, s.vehicle_id AS "vehicleId", coalesce(s.receiver_name, l.name) AS receiver, coalesce(v.registration_number, s.truck_plate) AS truck, s.expected_delivery_to::text AS "dueBy", ${CLOSING} AS closing,
              a.arrives_at AS "arrivesAt", a.source,
              coalesce(f.latitude, (s.pickup_address->>'latitude')::numeric)::float AS "fromLat", coalesce(f.longitude, (s.pickup_address->>'longitude')::numeric)::float AS "fromLng",
              coalesce(l.latitude, (s.destination_address->>'latitude')::numeric)::float AS "toLat", coalesce(l.longitude, (s.destination_address->>'longitude')::numeric)::float AS "toLng"
         FROM shipments s JOIN organisation_settings o ON o.tenant_id = s.tenant_id
         LEFT JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = $1 LEFT JOIN locations l ON l.id = s.destination_location_id AND l.tenant_id = $1 LEFT JOIN locations f ON f.id = s.origin_location_id AND f.tenant_id = $1
         LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.checked_at > now() - interval '20 minutes' AND s.status IN ('dispatched','in_transit')
        WHERE s.tenant_id = $1 AND s.status IN ('draft','assigned','ready','dispatched','in_transit') AND s.expected_delivery_to <= (now() AT TIME ZONE o.timezone)::date AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2))
        ORDER BY s.expected_delivery_to, s.number LIMIT 300`,
      [tenantId, only(scope, branchId)],
    );
    const now = Date.now();
    const data = rows.map((r) => {
      const gone = ['dispatched', 'in_transit'].includes(r.status);
      const closing = new Date(r.closing).getTime();
      const known = r.fromLat != null && r.fromLng != null && r.toLat != null && r.toLng != null;
      const leaveBy = !gone && known ? closing - guessMinutes(kmBetween(r.fromLat, r.fromLng, r.toLat, r.toLng)) * 60_000 : null;
      const arrives = gone && r.arrivesAt ? new Date(r.arrivesAt).getTime() : null;
      // Within half an hour of the limit: traffic decides.
      const verdict = closing < now ? 'late' : arrives !== null ? (arrives > closing ? 'will_be_late' : arrives > closing - 30 * 60_000 ? 'tight' : 'in_time') : leaveBy !== null ? (leaveBy < now ? 'will_be_late' : leaveBy < now + 60 * 60_000 ? 'tight' : 'in_time') : 'unknown';
      return { id: r.id, number: r.number, status: r.status, itemId: r.vehicleId ?? r.id, receiver: r.receiver, truck: r.truck, dueBy: r.dueBy, verdict, arrivesAt: arrives && new Date(arrives), leaveBy: leaveBy && new Date(leaveBy), rough: arrives !== null ? r.source !== 'traffic' : leaveBy !== null };
    });
    const order = ['will_be_late', 'late', 'tight', 'unknown', 'in_time'];
    return { data: data.sort((a, b) => order.indexOf(a.verdict) - order.indexOf(b.verdict) || (a.leaveBy ?? a.arrivesAt ?? new Date(0)).valueOf() - (b.leaveBy ?? b.arrivesAt ?? new Date(0)).valueOf()) };
  }

  /** `may`: what this person can see of it besides the trip itself. */
  async story(tenantId: string, shipmentId: string, scope: BranchScope, may: { costs: boolean; vehicles: boolean; drivers: boolean }) {
    const [s] = await this.db.query(
      `SELECT s.id, s.number, s.status, s.branch_id AS "branchId", s.vehicle_id AS "vehicleId", s.driver_id AS "driverId", s.dispatched_at AS "leftAt", s.delivered_at AS "deliveredAt", d.licence_expires_at::text AS licence
         FROM shipments s LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = $1 WHERE s.tenant_id = $1 AND s.id = $2`, [tenantId, shipmentId]);
    if (!s || (scope !== 'all' && !scope.includes(s.branchId))) throw new NotFoundException({ code: 'SHIPMENT_NOT_FOUND', message: 'Shipment not found.' });
    const [trail, steps, road, told, papers, costs] = await Promise.all([
      this.db.query(`SELECT latitude::float AS lat, longitude::float AS lng, extract(epoch FROM seen_at)::float AS at FROM vehicle_trail WHERE tenant_id = $1 AND shipment_id = $2 AND seen_at >= coalesce($3::timestamptz, 'epoch') ORDER BY seen_at`, [tenantId, shipmentId, s.leftAt]) as Promise<Point[]>,
      this.db.query(`SELECT e.to_status AS status, e.note, e.occurred_at AS at, u.full_name AS by FROM shipment_events e LEFT JOIN users u ON u.id = e.actor_id AND u.tenant_id = $1 WHERE e.tenant_id = $1 AND e.shipment_id = $2 ORDER BY e.occurred_at`, [tenantId, shipmentId]) as Promise<any[]>,
      this.db.query(`SELECT e.*, u.full_name AS "handledName" FROM road_events e LEFT JOIN users u ON u.id = e.handled_by AND u.tenant_id = $1 WHERE e.tenant_id = $1 AND e.shipment_id = $2 ORDER BY e.started_at LIMIT 300`, [tenantId, shipmentId]) as Promise<any[]>,
      this.db.query(
        `SELECT created_at AS at, text, status, channel, 'customer' AS audience, NULL AS who FROM customer_messages WHERE tenant_id = $1 AND shipment_id = $2
         UNION ALL SELECT m.created_at, m.text, m.status, m.channel, m.audience, m.name FROM sent_messages m WHERE m.tenant_id = $1 AND m.shipment_id = $2 ORDER BY 1`, [tenantId, shipmentId]) as Promise<any[]>,
      may.vehicles && s.vehicleId
        ? (this.db.query(`SELECT t.name, x.expires_at::text AS "expiresAt" FROM vehicle_documents x JOIN vehicle_document_types t ON t.id = x.document_type_id WHERE x.tenant_id = $1 AND x.vehicle_id = $2 AND x.status = 'current' ORDER BY x.expires_at`, [tenantId, s.vehicleId]) as Promise<any[]>)
        : null,
      may.costs ? (this.db.query(`SELECT t.name, c.currency, sum(c.amount)::float AS total FROM delivery_costs c JOIN cost_types t ON t.id = c.cost_type_id WHERE c.tenant_id = $1 AND c.shipment_id = $2 GROUP BY 1, 2 HAVING sum(c.amount) <> 0 ORDER BY 3 DESC`, [tenantId, shipmentId]) as Promise<any[]>) : null,
    ]);
    const stood = road.filter((e) => e.kind === 'stopped' || (e.kind === 'visit' && e.place_kind === 'customer'));
    const minutes = (list: any[]) => Math.round(list.reduce((n, e) => n + (new Date(e.ended_at ?? Date.now()).getTime() - new Date(e.started_at).getTime()) / 60_000, 0));
    const timeline = [
      ...steps.map((e) => ({ at: e.at, kind: 'step', title: `status:${e.status}`, detail: [e.note, e.by].filter(Boolean).join('. ') || null, minutes: null, handled: null })),
      ...road.map((e) => ({
        at: e.started_at, kind: e.kind === 'visit' && e.danger ? 'danger' : e.kind, title: e.kind === 'visit' ? `At ${e.place}` : WORDS[e.kind as RoadKind],
        detail: [e.note, e.answer && `The driver said: ${REASON_WORDS[e.answer as Reason]}${e.answer_note ? `, "${e.answer_note}"` : ''}`].filter(Boolean).join('. ') || null,
        minutes: ['visit', 'stopped', 'off_route'].includes(e.kind) ? minutes([e]) : null, handled: e.handled_at ? { by: e.handledName ?? 'Somebody', note: e.handled_note } : null,
      })),
      ...told.map((m) => ({ at: m.at, kind: 'message', title: m.audience === 'customer' ? 'Message to the customer' : `Message to ${m.who}`, detail: `${m.text}${m.status === 'failed' ? ' (It did not go.)' : ''}`, minutes: null, handled: null })),
    ].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
    return {
      number: s.number, leftAt: s.leftAt, deliveredAt: s.deliveredAt, ...speeds(trail, !['dispatched', 'in_transit'].includes(s.status)), kmDriven: Math.round(trail.reduce((n, p, i) => n + (i ? kmBetween(trail[i - 1].lat, trail[i - 1].lng, p.lat, p.lng) : 0), 0) * 10) / 10,
      stoppedMinutes: minutes(stood.filter((e) => e.kind === 'stopped')), waitedMinutes: minutes(stood.filter((e) => e.kind === 'visit')),
      papers: papers && [...papers, ...(may.drivers && s.licence ? [{ name: "Driver's licence", expiresAt: s.licence }] : [])], costs, timeline,
    };
  }
}

interface Point { lat: number; lng: number; at: number }
/** Km an hour from the places it was seen at: about right, not a speedometer. Null when there is too little to say. */
export function speeds(trail: Point[], ended = false, now = Date.now() / 1000): { speedNow: number | null; speedMost: number | null } {
  const legs = trail.slice(1).flatMap((p, i) => {
    const seconds = p.at - trail[i].at, km = kmBetween(trail[i].lat, trail[i].lng, p.lat, p.lng);
    const kmh = (km / seconds) * 3600;
    return seconds >= 20 && seconds <= 600 && kmh <= NO_TRUCK_KMH ? [{ at: p.at, kmh, km }] : [];
  });
  const last = legs.at(-1);
  const real = legs.filter((l) => l.km >= 0.3);
  return { speedNow: !ended && last && now - last.at < 300 ? Math.round(last.kmh) : null, speedMost: real.length ? Math.round(Math.max(...real.map((l) => l.kmh))) : null };
}
