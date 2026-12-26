/**
 * RoadService: what happens to loads on the road, and who hears about it.
 *   ask, answer   Atlas asks the driver why, on the delivery link, before it bothers the office
 *   report        SOS, a breakdown, a bad road...: the office hears at once
 *   handle        somebody in the office writes what was done, and it leaves the list
 *   watch         run every minute: long stops, leaving the planned road, arriving too late, and telling people
 * These are facts with a time and a place. Nothing here says that anybody did something wrong.
 */
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { holdersOf, ownersOf } from '../access/holders';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import type { Shipment } from '../shipments/shipment.entity';
import { officeOf } from '../tracking/office';
import { type Moving, SILENT_MINUTES } from '../tracking/tracking.service';
import { AnswerDto, ReportDto, ZoneDto } from './road.dto';
import { MapZone, NOWHERE, Reason, RoadEvent, RoadKind } from './road.entity';
import { RoadErrors } from './road.errors';
import { metresToWay } from './visits';

/** Off the road for this long before it counts: a GPS that jumps is back within a minute. */
const OFF_MINUTES = 5;
/** Older news than this isn't news. */
const NEWS_MINUTES = 60;
const ENDED = ['delivered', 'returned', 'cancelled'];

export const WORDS: Record<RoadKind, string> = {
  visit: 'At a place', stopped: 'Standing still', off_route: 'Off the planned road', late_ahead: 'Will arrive late', sos: 'SOS', seal_broken: 'The seal was not whole', count_diff: 'The counts differ', check_failed: 'Failed the safety check', not_ready: "The customer can't receive it",
  breakdown: 'Breakdown', accident: 'Accident', checkpoint: 'Held at a checkpoint', bad_road: 'Bad road', police: 'Stopped by the police', other: 'Problem on the road',
};
export const REASON_WORDS: Record<Reason, string> = {
  rest: 'resting or eating', fuel: 'buying fuel', traffic: 'in traffic', checkpoint: 'at a checkpoint', road_closed: 'the road is closed', customer: 'waiting for a customer', other: 'something else',
};
export const span = (minutes: number) => { const m = Math.max(0, Math.round(minutes)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };

@Injectable()
export class RoadService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly settings: SettingsService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
  ) {}

  // ==================================================================== zones

  /** Zones of one branch, and the ones for everybody. */
  zones(tenantId: string, scope: BranchScope): Promise<MapZone[]> {
    const q = this.db.getRepository(MapZone).createQueryBuilder('z').where('z.tenant_id = :tenantId', { tenantId });
    if (scope !== 'all') q.andWhere('(z.branch_id IS NULL OR z.branch_id = ANY(:scope))', { scope });
    return q.orderBy('z.danger', 'DESC').addOrderBy('z.name').take(500).getMany();
  }

  async saveZone(user: AuthUser, id: string | null, dto: ZoneDto, scope: BranchScope) {
    const repo = this.db.getRepository(MapZone);
    const branchId = dto.branchId ?? null;
    // Somebody of one branch can't watch over all of them.
    const mine = (b: string | null) => scope === 'all' || (!!b && scope.includes(b));
    const zone = id ? await repo.findOneBy({ id, tenantId: user.tenantId }) : repo.create({ tenantId: user.tenantId, createdBy: user.userId });
    if (!zone || !mine(branchId) || (id && !mine(zone.branchId))) throw RoadErrors.zoneNotFound();
    const { name, danger, latitude, longitude, radiusM, tell } = dto;
    const saved = await repo.save({ ...zone, name, danger, latitude, longitude, radiusM, tell, branchId });
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: id ? 'zone.updated' : 'zone.created', entityType: 'map_zone', entityId: saved.id, details: { name } });
    return saved;
  }

  async removeZone(user: AuthUser, id: string, scope: BranchScope) {
    const repo = this.db.getRepository(MapZone);
    const zone = await repo.findOneBy({ id, tenantId: user.tenantId });
    if (!zone || (scope !== 'all' && !(zone.branchId && scope.includes(zone.branchId)))) throw RoadErrors.zoneNotFound();
    await repo.delete({ id, tenantId: user.tenantId });
    await this.db.query(`UPDATE road_events SET ended_at = now() WHERE tenant_id = $1 AND place_id = $2 AND kind = 'visit' AND ended_at IS NULL`, [user.tenantId, id]);
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'zone.removed', entityType: 'map_zone', entityId: id, details: { name: zone.name } });
    return { removed: true };
  }

  // =================================================================== driver

  /** The question for the driver's phone, if there is one. Notes that it was shown. */
  async ask(tenantId: string, shipmentId: string) {
    const [e] = await this.db.query(
      `SELECT id, kind, started_at AS "startedAt" FROM road_events WHERE tenant_id = $1 AND shipment_id = $2 AND kind IN ('stopped','off_route') AND ended_at IS NULL AND answered_at IS NULL AND handled_at IS NULL ORDER BY started_at LIMIT 1`,
      [tenantId, shipmentId],
    );
    if (!e) return null;
    await this.db.query(`UPDATE road_events SET asked_at = now() WHERE id = $1 AND asked_at IS NULL`, [e.id]);
    return { id: e.id, kind: e.kind, minutes: Math.round((Date.now() - new Date(e.startedAt).getTime()) / 60_000) };
  }

  async answer(tenantId: string, shipmentId: string, id: string, dto: AnswerDto) {
    const r = await this.db.getRepository(RoadEvent).createQueryBuilder().update().set({ answer: dto.reason, answerNote: dto.note || null, answeredAt: new Date() })
      .where(`id = :id AND tenant_id = :tenantId AND shipment_id = :shipmentId AND kind IN ('stopped','off_route') AND ended_at IS NULL AND answered_at IS NULL`, { id, tenantId, shipmentId }).execute();
    if (!r.affected) throw RoadErrors.noQuestion();
    return { saved: true };
  }

  /** The same thing told twice stays one, with the newest words. */
  async report(shipment: Shipment, dto: ReportDto) {
    if (ENDED.includes(shipment.status)) throw RoadErrors.notOnTheWay();
    const { tenantId, id } = shipment;
    const [who] = await this.db.query(
      `SELECT coalesce(v.registration_number, s.truck_plate) AS plate, coalesce(d.full_name, s.truck_driver) AS driver FROM shipments s LEFT JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = $1 LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = $1 WHERE s.id = $2`,
      [tenantId, id],
    );
    return this.reported(shipment, dto, {
      plate: who?.plate, driver: who?.driver, href: `/shipments/${id}`, entity: 'shipment', office: () => officeOf(this.db, tenantId, id, null),
      // An emergency is for everybody who can act on it, not only whoever sent the truck off.
      help: () => holdersOf(this.db, tenantId, 'road.handle', shipment.branchId),
    });
  }

  /** The same from the driver of a bus with passengers. Whoever runs the trip, at either end, hears it. */
  async reportBus(trip: Moving & { number: string; toBranchId: string; plate: string | null; driver: string | null }, dto: ReportDto) {
    const run = async (branchId: string) => holdersOf(this.db, trip.tenantId, 'passengers.run', branchId);
    return this.reported(trip, dto, {
      plate: trip.plate, driver: trip.driver, href: `/trips/${trip.id}`, entity: 'bus_trip', help: () => run(trip.toBranchId),
      office: async () => { const ids = (await run(trip.branchId)).map((h) => h.id); return ids.length ? ids : ownersOf(this.db, trip.tenantId); },
    });
  }

  private async reported(of: Moving & { number: string }, dto: ReportDto, by: { plate: string | null; driver: string | null; href: string; entity: string; office: () => Promise<string[]>; help: () => Promise<{ id: string }[]> }) {
    const { tenantId, id: shipmentId } = of;
    const [last] = await this.db.query(`SELECT latitude::float AS lat, longitude::float AS lng FROM vehicle_positions WHERE tenant_id = $1 AND shipment_id = $2 AND seen_at > now() - interval '30 minutes'`, [tenantId, shipmentId]);
    const [lat, lng] = dto.latitude != null && dto.longitude != null ? [dto.latitude, dto.longitude] : [last?.lat ?? null, last?.lng ?? null];
    const rows: { id: string; fresh: boolean }[] = await this.db.query(
      `INSERT INTO road_events (tenant_id, shipment_id, vehicle_id, driver_id, kind, note, latitude, longitude, started_at, told_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), now())
       ON CONFLICT (shipment_id, kind, place_id) WHERE ended_at IS NULL DO UPDATE SET note = coalesce(excluded.note, road_events.note), latitude = coalesce(excluded.latitude, road_events.latitude), longitude = coalesce(excluded.longitude, road_events.longitude), updated_at = now()
       RETURNING id, (xmax = 0) AS fresh`,
      [tenantId, shipmentId, of.vehicleId, of.driverId, dto.kind, dto.note || null, lat, lng],
    );
    if (!rows[0].fresh) return { id: rows[0].id, sent: true };
    const sos = dto.kind === 'sos';
    const name = by.driver ?? 'The driver';
    const title = sos ? `SOS from ${name}, ${by.plate ?? of.number}` : `${WORDS[dto.kind]}: ${by.plate ?? of.number}`;
    const detail = [dto.note, sos ? 'Call the driver now.' : `Reported by ${name} on ${of.number}.`, lat == null ? 'The phone gave no position.' : ''].filter(Boolean).join(' ');
    const to = await by.office();
    if (sos) to.push(...(await by.help()).map((h) => h.id));
    if (sos || dto.kind === 'accident') to.push(...(await ownersOf(this.db, tenantId)));
    await this.notices.tell(tenantId, to, { title, detail, href: by.href, email: sos || dto.kind === 'accident' });
    await this.audit.record({ tenantId, actorUserId: null, action: 'road.reported', entityType: by.entity, entityId: shipmentId, details: { name: of.number, kind: dto.kind } });
    return { id: rows[0].id, sent: true };
  }

  // =================================================================== office

  async handle(user: AuthUser, id: string, note: string, scope: BranchScope) {
    const [e] = await this.db.query(
      `SELECT e.id, e.kind, e.handled_at AS "handledAt", e.shipment_id AS "shipmentId", s.branch_id AS "branchId" FROM road_events e JOIN shipments s ON s.id = e.shipment_id AND s.tenant_id = $1 WHERE e.tenant_id = $1 AND e.id = $2 AND e.kind <> 'visit'`,
      [user.tenantId, id],
    );
    if (!e || (scope !== 'all' && !scope.includes(e.branchId))) throw RoadErrors.eventNotFound();
    // What somebody reported is over once it is handled. A long stop or another road goes on until the truck says otherwise.
    const goesOn = ['stopped', 'late_ahead'].includes(e.kind);
    const [, n] = await this.db.query(
      `UPDATE road_events SET handled_by = $2, handled_at = now(), handled_note = $3, updated_at = now(), ended_at = CASE WHEN $4 THEN ended_at ELSE coalesce(ended_at, now()) END WHERE id = $1 AND handled_at IS NULL`,
      [id, user.userId, note, goesOn],
    );
    if (!n) throw RoadErrors.handled();
    // The new road is fine: from now on this is the planned one.
    if (e.kind === 'off_route') await this.db.query(`UPDATE shipment_arrivals SET planned_route = route, off_since = NULL WHERE shipment_id = $1`, [e.shipmentId]);
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'road.handled', entityType: 'shipment', entityId: e.shipmentId, details: { kind: e.kind, note } });
    return { handled: true };
  }

  /** What the driver of a bus reported, handled. The caller has checked that the trip is theirs. */
  async handleBus(user: AuthUser, tripId: string, id: string, note: string) {
    const rows = await this.db.query(
      `UPDATE road_events SET handled_by = $4, handled_at = now(), handled_note = $5, updated_at = now(), ended_at = coalesce(ended_at, now()) WHERE id = $1 AND tenant_id = $2 AND shipment_id = $3 AND handled_at IS NULL RETURNING kind`,
      [id, user.tenantId, tripId, user.userId, note],
    );
    if (!rows[0].length) throw RoadErrors.handled();
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'road.handled', entityType: 'bus_trip', entityId: tripId, details: { kind: rows[0][0].kind, note } });
    return { handled: true };
  }

  /** What still waits for somebody on one bus trip, worst first. */
  async openOnBus(tenantId: string, tripId: string) {
    const rows: { id: string; kind: RoadKind; note: string | null; latitude: number | null; longitude: number | null; at: Date }[] = await this.db.query(
      `SELECT id, kind, note, latitude::float AS latitude, longitude::float AS longitude, started_at AS at FROM road_events WHERE tenant_id = $1 AND shipment_id = $2 AND ended_at IS NULL ORDER BY (kind = 'sos') DESC, (kind IN ('accident','breakdown')) DESC, started_at`,
      [tenantId, tripId],
    );
    return rows.map((r) => ({ ...r, title: WORDS[r.kind] }));
  }

  // =============================================================== by itself

  async watch() {
    await this.close();
    await this.stops();
    await this.offRoute();
    await this.lateAhead();
    return this.tellOffice();
  }

  /** The load isn't on the road any more. What a driver reported stays until somebody handled it. */
  private async close() {
    // What was wrong before leaving is over once it left, or never will.
    await this.db.query(`UPDATE road_events e SET ended_at = now(), updated_at = now() FROM shipments s WHERE s.id = e.shipment_id AND e.ended_at IS NULL AND e.kind IN ('check_failed','not_ready') AND s.status NOT IN ('draft','assigned','ready')`);
    return this.db.query(
      `UPDATE road_events e SET ended_at = greatest(e.started_at, coalesce(s.delivered_at, now())), updated_at = now() FROM shipments s
        WHERE s.id = e.shipment_id AND e.ended_at IS NULL AND e.kind IN ('visit','stopped','off_route','late_ahead') AND s.status NOT IN ('dispatched','in_transit','delivery_failed')`,
    );
  }

  private async stops() {
    // It moved on: the rest it was having is a newer one.
    await this.db.query(
      `UPDATE road_events e SET ended_at = p.rest_since, updated_at = now() FROM vehicle_positions p WHERE p.shipment_id = e.shipment_id AND e.kind = 'stopped' AND e.ended_at IS NULL AND p.rest_since > e.started_at`,
    );
    // Not at a warehouse or the customer: there, standing still is what it should do. The same stop is noted once, also after it was handled.
    await this.db.query(
      `INSERT INTO road_events (tenant_id, shipment_id, vehicle_id, driver_id, kind, latitude, longitude, started_at)
       SELECT s.tenant_id, s.id, s.vehicle_id, s.driver_id, 'stopped', p.latitude, p.longitude, p.rest_since
         FROM shipments s JOIN tenants t ON t.id = s.tenant_id AND t.status <> 'suspended' JOIN organisation_settings o ON o.tenant_id = s.tenant_id
         JOIN vehicle_positions p ON p.shipment_id = s.id AND p.seen_at > now() - $1::int * interval '1 minute' AND p.seen_at >= s.dispatched_at
        CROSS JOIN LATERAL (SELECT coalesce((o.settings->>'stopMinutes')::int, 30) AS minutes) x
        WHERE s.status IN ('dispatched','in_transit') AND x.minutes > 0 AND p.rest_since < now() - x.minutes * interval '1 minute'
          AND NOT EXISTS (SELECT 1 FROM road_events v WHERE v.shipment_id = s.id AND v.kind = 'visit' AND v.ended_at IS NULL AND v.place_kind IN ('warehouse','customer'))
          AND NOT EXISTS (SELECT 1 FROM road_events v WHERE v.shipment_id = s.id AND v.kind = 'stopped' AND v.started_at >= p.rest_since)
       ON CONFLICT DO NOTHING`,
      [SILENT_MINUTES],
    );
  }

  /** Against the road the traffic service gave when it set out. Without that service there is no planned road, so nothing is said. */
  private async offRoute() {
    const rows: { id: string; tenantId: string; vehicleId: string | null; driverId: string | null; lat: number; lng: number; route: [number, number][]; km: number; since: Date | null; open: string | null; there: boolean }[] = await this.db.query(
      `SELECT s.id, s.tenant_id AS "tenantId", s.vehicle_id AS "vehicleId", s.driver_id AS "driverId", p.raw_latitude::float AS lat, p.raw_longitude::float AS lng, a.planned_route AS route, a.off_since AS since,
              coalesce((o.settings->>'offRouteKm')::float, 2) AS km, e.id AS open,
              EXISTS (SELECT 1 FROM road_events v WHERE v.shipment_id = s.id AND v.kind = 'visit' AND v.ended_at IS NULL AND v.place_kind IN ('warehouse','customer')) AS there
         FROM shipments s JOIN tenants t ON t.id = s.tenant_id AND t.status <> 'suspended' JOIN organisation_settings o ON o.tenant_id = s.tenant_id
         JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.planned_route IS NOT NULL
         JOIN vehicle_positions p ON p.shipment_id = s.id AND p.seen_at > now() - interval '3 minutes' AND p.seen_at >= s.dispatched_at AND p.raw_latitude IS NOT NULL
         LEFT JOIN road_events e ON e.shipment_id = s.id AND e.kind = 'off_route' AND e.ended_at IS NULL
        WHERE s.status IN ('dispatched','in_transit') LIMIT 1000`,
    );
    for (const x of rows) {
      const off = x.km > 0 && !x.there && kmToRoad(x.route, x.lat, x.lng) > x.km;
      if (!off) {
        if (x.since) await this.db.query(`UPDATE shipment_arrivals SET off_since = NULL WHERE shipment_id = $1`, [x.id]);
        if (x.open) await this.db.query(`UPDATE road_events SET ended_at = now(), updated_at = now() WHERE id = $1`, [x.open]);
      } else if (!x.since) await this.db.query(`UPDATE shipment_arrivals SET off_since = now() WHERE shipment_id = $1`, [x.id]);
      else if (!x.open && Date.now() - new Date(x.since).getTime() >= OFF_MINUTES * 60_000)
        await this.db.query(
          `INSERT INTO road_events (tenant_id, shipment_id, vehicle_id, driver_id, kind, latitude, longitude, started_at) VALUES ($1, $2, $3, $4, 'off_route', $5, $6, $7) ON CONFLICT DO NOTHING`,
          [x.tenantId, x.id, x.vehicleId, x.driverId, x.lat, x.lng, x.since],
        );
    }
  }

  /** Before it is late: the time of arrival is past the last hour of the day it was promised for. */
  private async lateAhead() {
    const LATE = `s.status IN ('dispatched','in_transit') AND a.checked_at > now() - interval '20 minutes' AND ${CLOSING} > now() AND a.arrives_at > ${CLOSING}`;
    await this.db.query(
      `INSERT INTO road_events (tenant_id, shipment_id, vehicle_id, driver_id, kind, started_at)
       SELECT s.tenant_id, s.id, s.vehicle_id, s.driver_id, 'late_ahead', now() FROM shipments s JOIN tenants t ON t.id = s.tenant_id AND t.status <> 'suspended' JOIN organisation_settings o ON o.tenant_id = s.tenant_id JOIN shipment_arrivals a ON a.shipment_id = s.id
        WHERE ${LATE} ON CONFLICT DO NOTHING`,
    );
    // In time after all, or late by now, which the map says itself.
    await this.db.query(
      `UPDATE road_events e SET ended_at = now(), updated_at = now() FROM shipments s JOIN organisation_settings o ON o.tenant_id = s.tenant_id JOIN shipment_arrivals a ON a.shipment_id = s.id
        WHERE e.shipment_id = s.id AND e.kind = 'late_ahead' AND e.ended_at IS NULL AND a.checked_at > now() - interval '20 minutes' AND NOT (${LATE})`,
    );
  }

  /** Each thing once: the row is taken first, so two servers never tell it twice. */
  private async tellOffice() {
    const rows: any[] = await this.db.query(
      `SELECT e.id, e.tenant_id AS "tenantId", e.kind, e.note, e.place, e.place_kind AS "placeKind", e.danger, e.tell, e.started_at AS "startedAt", e.ended_at AS "endedAt", e.asked_at AS "askedAt", e.answer, e.told_at AS "toldAt",
              s.id AS "shipmentId", s.number, s.followed_by AS "followedBy", coalesce(v.registration_number, s.truck_plate, s.number) AS truck, a.arrives_at AS "arrivesAt", o.timezone, ${CLOSING} AS closing,
              coalesce((o.settings->>'tellArrivals')::boolean, true) AS arrivals,
              EXISTS (SELECT 1 FROM road_events x WHERE x.shipment_id = e.shipment_id AND x.kind = 'late_ahead' AND x.id <> e.id AND x.told_at IS NOT NULL) AS said
         FROM road_events e JOIN shipments s ON s.id = e.shipment_id AND s.tenant_id = e.tenant_id JOIN tenants t ON t.id = e.tenant_id AND t.status <> 'suspended' JOIN organisation_settings o ON o.tenant_id = e.tenant_id
         LEFT JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = s.tenant_id LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id
        CROSS JOIN LATERAL (SELECT coalesce((o.settings->>'askDriverMinutes')::int, 10) AS ask, coalesce((o.settings->>'stopMinutes')::int, 30) AS stop) x
        WHERE e.handled_at IS NULL AND (
          (e.kind = 'visit' AND e.told_at IS NULL AND e.tell IN ('enter','both') AND e.started_at > now() - $1::int * interval '1 minute')
          OR (e.kind = 'visit' AND e.left_told_at IS NULL AND e.tell IN ('leave','both') AND e.ended_at > now() - $1::int * interval '1 minute')
          OR (e.kind IN ('seal_broken','check_failed','not_ready','count_diff') AND e.told_at IS NULL AND e.ended_at IS NULL)
          OR (e.kind = 'late_ahead' AND e.told_at IS NULL AND e.ended_at IS NULL)
          -- The driver gets some minutes to say why. An answer keeps it quiet for a while, not for good.
          OR (e.kind IN ('stopped','off_route') AND e.told_at IS NULL AND e.ended_at IS NULL AND e.answered_at IS NULL AND e.created_at < now() - x.ask * interval '1 minute')
          OR (e.kind = 'stopped' AND e.told_at IS NULL AND e.ended_at IS NULL AND e.answered_at < now() - 2 * x.stop * interval '1 minute')
        ) ORDER BY e.started_at LIMIT 300`,
      [NEWS_MINUTES],
    );
    const on = new Map<string, boolean>();
    let told = 0;
    for (const x of rows) {
      const leaving = x.kind === 'visit' && (x.toldAt !== null || !['enter', 'both'].includes(x.tell));
      const column = leaving ? 'left_told_at' : 'told_at';
      const [, n] = await this.db.query(`UPDATE road_events SET ${column} = now() WHERE id = $1 AND ${column} IS NULL`, [x.id]);
      if (!n || (x.kind === 'visit' && x.placeKind === 'customer' && !x.arrivals) || (x.kind === 'late_ahead' && x.said)) continue;
      if (!on.has(x.tenantId)) on.set(x.tenantId, await this.settings.isModuleEnabled(x.tenantId, 'shipments'));
      if (!on.get(x.tenantId)) continue;
      const to = await officeOf(this.db, x.tenantId, x.shipmentId, x.followedBy);
      if (x.danger || ['seal_broken', 'count_diff'].includes(x.kind)) to.push(...(await ownersOf(this.db, x.tenantId)));
      await this.notices.tell(x.tenantId, to, { ...this.news(x, leaving), href: `/shipments/${x.shipmentId}` });
      told++;
    }
    return told;
  }

  private news(x: any, leaving: boolean): { title: string; detail: string } {
    const long = span((Date.now() - new Date(x.startedAt).getTime()) / 60_000);
    const clock = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeStyle: 'short', timeZone: x.timezone }).format(new Date(d));
    if (x.kind === 'visit') {
      if (leaving) return { title: `${x.truck} left ${x.place}`, detail: `${x.number} was there ${span((new Date(x.endedAt).getTime() - new Date(x.startedAt).getTime()) / 60_000)}, until ${clock(x.endedAt)}.` };
      return { title: `${x.truck} ${x.danger ? 'is in the danger area' : 'arrived at'} ${x.place}`, detail: `${x.number}, at ${clock(x.startedAt)}.${x.danger ? ' Call the driver and ask if all is well.' : ''}` };
    }
    if (x.kind === 'late_ahead') return { title: `${x.number} will arrive late`, detail: `${x.truck} should get there about ${clock(x.arrivesAt)}, and deliveries are taken until ${clock(x.closing)}. Tell the customer before they ask.` };
    if (x.kind === 'seal_broken') return { title: `${x.truck}: the seal was not whole`, detail: `${x.number}. ${x.note} Compare what was loaded with what was received.` };
    if (x.kind === 'count_diff') return { title: `${x.number}: two people counted differently`, detail: `${x.note} Ask ${x.truck}'s driver and the receiver today, while they still remember.` };
    if (x.kind === 'not_ready') return { title: `${x.number}: the customer can't receive it as planned`, detail: `${x.note} Change the day or the address before it leaves.` };
    if (x.kind === 'check_failed') return { title: `${x.truck} failed the safety check`, detail: `${x.number}. ${x.note} It stays until that is put right.` };
    const why = x.answer ? `The driver said: ${REASON_WORDS[x.answer as Reason]}. It is still so.` : x.askedAt ? 'Atlas asked the driver on their phone and got no answer.' : "The driver's page isn't open, so nobody was asked yet.";
    return { title: x.kind === 'stopped' ? `${x.truck} has been standing still for ${long}` : `${x.truck} left the planned road`, detail: `${x.number}. ${why} Call and ask.` };
  }
}

/** The last hour deliveries are taken on the day a shipment is due. */
export const CLOSING = `((s.expected_delivery_to::timestamp + coalesce((o.settings->>'deliveriesUntil')::int, 18) * interval '1 hour') AT TIME ZONE o.timezone)`;

export const kmToRoad = (route: [number, number][], lat: number, lng: number) => {
  let best = Infinity;
  for (let i = 1; i < route.length; i++) best = Math.min(best, metresToWay({ lat, lng }, { latitude: route[i - 1][0], longitude: route[i - 1][1] }, { latitude: route[i][0], longitude: route[i][1] }));
  return best / 1000;
};
export { NOWHERE };
