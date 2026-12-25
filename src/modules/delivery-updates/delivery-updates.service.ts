/**
 * DeliveryUpdatesService: keeps customers told about their deliveries.
 *   link       the customer's page for a shipment (made the first time it is asked for)
 *   log        what the customer was told
 *   sendNow    a person sends where things stand now
 *   tellAll    run every minute: sends what is due, for businesses that turned it on (Settings, Deliveries)
 *   page       what the customer's page shows, no sign-in
 * Which way: the customer's own choice, else the business's. Only orders have customers; transfers don't.
 *   ready      the customer's answer to "will somebody be there?", asked the day before
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { JobsService } from '../../common/jobs/jobs.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { MessagingService, SendResult } from '../integrations/senders.service';
import type { UpdatesBy } from '../partners/entities/partner.entity';
import { DEFAULT_OPERATIONAL_SETTINGS, OperationalSettings, UpdateMoment } from '../settings/entities/organisation-settings.entity';
import { SettingsService } from '../settings/settings.service';
import { SILENT_MINUTES } from '../tracking/tracking.service';
import { CustomerMessage, TrackingLink } from './delivery-update.entity';
import type { Shipment } from '../shipments/shipment.entity';
import { roadNews } from '../trips/leave';
import { ReadyDto } from './ready.dto';
import { clock, dayWords, sentence, windowOf } from './wording';
import { mail } from '../templates/mail';

const MINUTE = 60_000;
/** Older news than this isn't news: turning the messages on doesn't tell everyone about last week. */
const NEWS_HOURS = 12;
const NEARBY_MINUTES = 15;
const DELAY_MINUTES = 30;
/** The hours of the day customers are asked if somebody can receive it. */
const ASK_FROM = 8, ASK_UNTIL = 20;
/** The customer's page closes this long after the delivery ended. */
const PAGE_HOURS = 48;
/** The job that sends a message again. */
export const RETRY = 'deliveries.message';
/** What a message says is only true while the shipment is at one of these. */
const BEFORE = ['draft', 'assigned', 'ready'];
const STILL_TRUE: Record<UpdateMoment, string[]> = {
  ready: BEFORE,
  on_the_way: ['dispatched', 'in_transit'], delayed: ['dispatched', 'in_transit'], nearby: ['dispatched', 'in_transit'], delivered: ['delivered'], failed: ['delivery_failed'],
};

interface Row {
  id: string; tenantId: string; branchId: string; number: string; status: string; sourceType: string; dispatchedAt: Date | null; deliveredAt: Date | null; updatedAt: Date; dueBy: string | null; answer: Shipment['customerAnswer']; today: string; hour: number;
  receiver: string | null; receiverPhone: string | null; receiverEmail: string | null;
  customer: string | null; customerPhone: string | null; customerEmail: string | null; updatesBy: UpdatesBy | 'none' | null;
  business: string; timezone: string; settings: Partial<OperationalSettings>;
  arrivesAt: Date | null; source: 'traffic' | 'guess' | null; seenAt: Date | null; otherStops: number;
}

const SELECT = `SELECT s.id, s.tenant_id AS "tenantId", s.branch_id AS "branchId", s.number, s.status, s.source_type AS "sourceType", s.dispatched_at AS "dispatchedAt", s.delivered_at AS "deliveredAt", s.updated_at AS "updatedAt", s.expected_delivery_to::text AS "dueBy", s.customer_answer AS answer,
    (now() AT TIME ZONE o.timezone)::date::text AS today, extract(hour FROM now() AT TIME ZONE o.timezone)::int AS hour, s.receiver_name AS receiver, s.receiver_phone AS "receiverPhone", s.receiver_email AS "receiverEmail",
    c.name AS customer, c.phone AS "customerPhone", c.email AS "customerEmail", c.updates_by AS "updatesBy",
    o.trading_name AS business, o.timezone, o.settings, a.arrives_at AS "arrivesAt", a.source, p.seen_at AS "seenAt",
    (SELECT count(*)::int FROM shipments x WHERE x.tenant_id = s.tenant_id AND x.vehicle_id = s.vehicle_id AND x.id <> s.id AND x.status IN ('dispatched','in_transit')) AS "otherStops"
  FROM shipments s
  JOIN tenants t ON t.id = s.tenant_id
  JOIN organisation_settings o ON o.tenant_id = s.tenant_id
  LEFT JOIN orders r ON r.id = s.order_id AND r.tenant_id = s.tenant_id
  LEFT JOIN partners c ON c.id = coalesce(r.customer_partner_id, s.customer_partner_id) AND c.tenant_id = s.tenant_id
  LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.checked_at > now() - interval '20 minutes' AND s.status IN ('dispatched','in_transit')
  LEFT JOIN LATERAL (SELECT x.seen_at FROM vehicle_positions x WHERE x.tenant_id = s.tenant_id AND (x.shipment_id = s.id OR x.vehicle_id = s.vehicle_id) AND x.seen_at >= s.dispatched_at ORDER BY x.seen_at DESC LIMIT 1) p ON true`;

@Injectable()
export class DeliveryUpdatesService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly settings: SettingsService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly jobs: JobsService,
  ) {}

  // ================================================================== staff

  async link(user: AuthUser, shipmentId: string, scope: BranchScope) {
    const x = await this.find(user.tenantId, shipmentId, scope);
    return { url: await this.urlFor(x) };
  }

  async log(tenantId: string, shipmentId: string, scope: BranchScope) {
    const x = await this.find(tenantId, shipmentId, scope);
    const messages = await this.db.query(
      `SELECT m.id, m.moment, m.channel, m.sent_to AS "sentTo", m.text, m.status, m.problem, m.created_at AS "at", coalesce(u.full_name, p.full_name) AS "sentBy"
         FROM customer_messages m LEFT JOIN users u ON u.id = m.sent_by LEFT JOIN platform_admins p ON p.id = m.sent_by
        WHERE m.tenant_id = $1 AND m.shipment_id = $2
       UNION ALL
       SELECT m.id, 'written', m.channel, m.sent_to, m.text, m.status, m.problem, m.created_at, coalesce(u.full_name, p.full_name)
         FROM sent_messages m LEFT JOIN users u ON u.id = m.sent_by LEFT JOIN platform_admins p ON p.id = m.sent_by
        WHERE m.tenant_id = $1 AND m.shipment_id = $2 AND m.audience = 'customer' ORDER BY "at" DESC LIMIT 50`,
      [tenantId, shipmentId],
    );
    const ops = { ...DEFAULT_OPERATIONAL_SETTINGS, ...x.settings };
    return { automatic: ops.customerUpdates && x.updatesBy !== 'none', channel: x.updatesBy === 'none' ? null : (x.updatesBy ?? ops.customerUpdatesBy), refused: x.updatesBy === 'none', phone: x.receiverPhone ?? x.customerPhone, messages };
  }

  async sendNow(user: AuthUser, shipmentId: string, scope: BranchScope) {
    const x = await this.find(user.tenantId, shipmentId, scope);
    const moment = NOW[x.status];
    if (!moment) throw new ConflictException({ code: 'NOTHING_TO_TELL', message: "There is nothing to tell the customer until the goods leave." });
    if (x.updatesBy === 'none') throw new ConflictException({ code: 'CUSTOMER_REFUSED', message: 'This customer chose not to get messages. You can still share the tracking link yourself.' });
    const [last] = await this.db.query(`SELECT 1 FROM customer_messages WHERE shipment_id = $1 AND moment = 'by_hand' AND created_at > now() - interval '1 minute'`, [x.id]);
    if (last) throw new ConflictException({ code: 'JUST_SENT', message: 'A message was sent less than a minute ago.' });
    const sent = await this.send(x, moment, user.userId);
    if (sent!.status === 'failed') throw new BadRequestException({ code: 'MESSAGE_NOT_SENT', message: `The message didn't go. ${sent!.problem}` });
    await this.audit.record({ tenantId: x.tenantId, actorUserId: user.userId, action: 'shipment.customer_told', entityType: 'shipment', entityId: x.id, details: { channel: sent!.channel } });
    return { channel: sent!.channel, sentTo: sent!.sentTo };
  }

  // ================================================================ by itself

  async tellAll() {
    const rows: Row[] = await this.db.query(
      `${SELECT} WHERE t.status <> 'suspended' AND (o.settings->>'customerUpdates')::boolean AND s.source_type <> 'transfer' AND c.updates_by IS DISTINCT FROM 'none'
         AND (s.status IN ('dispatched','in_transit') OR (s.status IN ('draft','assigned','ready') AND s.expected_delivery_to BETWEEN (now() AT TIME ZONE o.timezone)::date AND (now() AT TIME ZONE o.timezone)::date + 1) OR (s.status = 'delivered' AND s.delivered_at > now() - $1 * interval '1 hour') OR (s.status = 'delivery_failed' AND s.updated_at > now() - $1 * interval '1 hour'))`,
      [NEWS_HOURS],
    );
    if (!rows.length) return 0;
    const told: { shipmentId: string; moment: string; at: Date; toldArrivesAt: Date | null }[] = await this.db.query(
      `SELECT shipment_id AS "shipmentId", moment, created_at AS at, told_arrives_at AS "toldArrivesAt" FROM customer_messages WHERE shipment_id = ANY($1) ORDER BY created_at`,
      [rows.map((r) => r.id)],
    );
    const on = new Map<string, boolean>();
    let sent = 0;
    for (const x of rows) {
      const moment = dueNow(x, told.filter((m) => m.shipmentId === x.id));
      if (!moment) continue;
      if (!on.has(x.tenantId)) on.set(x.tenantId, await this.settings.isModuleEnabled(x.tenantId, 'shipments'));
      if (on.get(x.tenantId) && (await this.send(x, moment, null))?.status === 'sent') sent++;
    }
    return sent;
  }

  /** Null when another server already sent it. */
  private async send(x: Row, moment: UpdateMoment, by: string | null) {
    const ops = { ...DEFAULT_OPERATIONAL_SETTINGS, ...x.settings };
    const channel = (x.updatesBy as UpdatesBy | null) ?? ops.customerUpdatesBy;
    const to = channel === 'email' ? (x.receiverEmail ?? x.customerEmail) : (x.receiverPhone ?? x.customerPhone);
    const arrival = x.arrivesAt && x.otherStops === 0 ? windowOf(x.arrivesAt, x.source!) : null;
    const text = sentence(moment, moment === 'ready' ? (x.dueBy ? dayWords(x.dueBy) : '') : arrival ? clock(arrival.from, arrival.to, x.timezone) : '');
    const row = { tenantId: x.tenantId, shipmentId: x.id, moment: by ? ('by_hand' as const) : moment, channel, sentTo: to, text, status: 'sending' as const, toldArrivesAt: arrival && x.arrivesAt, sentBy: by };
    // Taking the row first means a message can be missed after a crash, but never sent twice.
    const taken = await this.db.createQueryBuilder().insert().into(CustomerMessage).values(row).orIgnore().returning('id').execute();
    const id = taken.raw[0]?.id;
    if (!id) return null;
    const r = await this.post(x, { channel, to, text, moment });
    // A person is told at once that it didn't go; Atlas itself tries again in a moment.
    if (r.again && !by) {
      await this.jobs.add(RETRY, { id }, { tenantId: x.tenantId, inSeconds: 60 });
      return { status: 'sending' as const, problem: r.problem, channel, sentTo: to };
    }
    const status = r.problem ? ('failed' as const) : ('sent' as const);
    await this.db.getRepository(CustomerMessage).update(id, { status, problem: r.problem?.slice(0, 400) ?? null });
    return { status, problem: r.problem, channel, sentTo: to };
  }

  /** One attempt. `again`: the service was only busy or away. */
  private async post(x: Row, m: { channel: UpdatesBy; to: string | null; text: string; moment: UpdateMoment }): Promise<{ problem: string | null; again?: boolean }> {
    const { channel, to, text } = m;
    if (!to) return { problem: channel === 'email' ? 'There is no email address for this customer.' : 'There is no phone number for this customer.' };
    const d = { name: x.receiver ?? x.customer ?? 'there', number: x.number, business: x.business, text, url: await this.urlFor(x) };
    const arrives = /between .+? and [^.]+/.exec(text)?.[0];
    const words = channel === 'whatsapp' ? null : await mail(this.db, x.tenantId, `${channel === 'sms' ? 'sms' : 'update'}.${m.moment}`, { customer: d.name, number: d.number, business: d.business, message: text, arrives, link: d.url });
    const r: SendResult = await (
      channel === 'email'
        ? this.messaging.email(x.tenantId, to, words!.subject, words!.html)
        : channel === 'sms'
          ? this.messaging.sms(x.tenantId, to, words!.html)
          : this.messaging.whatsapp(x.tenantId, to, [d.name, d.number, d.business, text, d.url])
    ).catch((e: Error) => ({ sent: false, error: e.message }));
    return r.sent ? { problem: null } : { problem: r.error ?? 'The service refused it.', again: r.again };
  }

  /** The second and third try of a message (RETRY). Throws while the service is still away. */
  async sendAgain(id: string, interrupted = false) {
    const m = await this.db.getRepository(CustomerMessage).findOneBy({ id });
    if (m?.status !== 'sending') return;
    if (interrupted) return this.notSent(id, 'Atlas stopped while sending it, so it may not have gone.');
    const [x]: Row[] = await this.db.query(`${SELECT} WHERE s.id = $1 AND t.status <> 'suspended'`, [m.shipmentId]);
    if (!x || x.updatesBy === 'none' || !(STILL_TRUE[m.moment as UpdateMoment] ?? []).includes(x.status)) return this.notSent(id, 'The service was away, and the news was old by the time it came back.');
    const r = await this.post(x, { channel: m.channel, to: m.sentTo, text: m.text, moment: m.moment as UpdateMoment });
    if (r.again) throw new Error(r.problem!);
    if (r.problem) return this.notSent(id, r.problem);
    await this.db.getRepository(CustomerMessage).update(id, { status: 'sent', problem: null });
  }

  async notSent(id: string, reason: string) {
    await this.db.getRepository(CustomerMessage).update({ id, status: 'sending' }, { status: 'failed', problem: reason.slice(0, 400) });
  }

  // ========================================================= the customer's page

  async page(token: string) {
    const link = await this.db.getRepository(TrackingLink).findOneBy({ token });
    const [x] = link
      ? await this.db.query(
          `SELECT s.number, s.status, s.expected_delivery_to::text AS "dueBy", s.customer_answer AS answer, s.customer_day::text AS "answerDay", (now() AT TIME ZONE o.timezone)::date::text AS today, s.delivered_at AS "deliveredAt", s.updated_at AS "updatedAt", s.vehicle_id AS "vehicleId",
                  split_part(coalesce(d.full_name, s.truck_driver), ' ', 1) AS driver, coalesce(v.type::text, s.truck_type) AS "vehicleType", coalesce(v.registration_number, s.truck_plate) AS registration,
                  coalesce(o.trading_name, '') AS business, o.logo_url AS "logoUrl", o.brand_color AS "brandColor", o.contact_phone AS phone, o.contact_email AS email, o.timezone, o.country,
                  coalesce(l.latitude, (s.destination_address->>'latitude')::numeric)::float AS "toLat", coalesce(l.longitude, (s.destination_address->>'longitude')::numeric)::float AS "toLng",
                  p.latitude::float AS lat, p.longitude::float AS lng, p.heading, p.seen_at AS "seenAt",
                  a.arrives_at AS "arrivesAt", a.source, a.traffic_minutes AS "trafficMinutes", a.route,
                  (SELECT count(*)::int FROM shipments y WHERE y.tenant_id = s.tenant_id AND y.vehicle_id = s.vehicle_id AND y.id <> s.id AND y.status IN ('dispatched','in_transit')) AS "otherStops"
             FROM shipments s JOIN organisation_settings o ON o.tenant_id = s.tenant_id
             JOIN tenants t ON t.id = s.tenant_id AND t.status <> 'suspended'
             LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = s.tenant_id
             LEFT JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = s.tenant_id
             LEFT JOIN locations l ON l.id = s.destination_location_id AND l.tenant_id = s.tenant_id
             LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.checked_at > now() - interval '20 minutes'
             LEFT JOIN LATERAL (SELECT * FROM vehicle_positions q WHERE q.tenant_id = s.tenant_id AND (q.shipment_id = s.id OR q.vehicle_id = s.vehicle_id) AND q.seen_at >= s.dispatched_at AND q.seen_at > now() - $2 * interval '1 minute' ORDER BY q.seen_at DESC LIMIT 1) p ON true
            WHERE s.id = $1`,
          [link.shipmentId, SILENT_MINUTES],
        )
      : [];
    const ended = x && ['delivered', 'returned', 'cancelled'].includes(x.status);
    if (!x || (ended && Date.now() - new Date(x.deliveredAt ?? x.updatedAt).getTime() > PAGE_HOURS * 60 * MINUTE)) {
      throw new NotFoundException({ code: 'TRACKING_CLOSED', message: 'This tracking page is closed. Contact the sender if you need help.' });
    }
    // The vehicle is shown only while these goods are on it.
    const onRoad = ['dispatched', 'in_transit'].includes(x.status);
    const window = onRoad && x.arrivesAt ? windowOf(new Date(x.arrivesAt), x.source) : null;
    return {
      business: { name: x.business, logoUrl: x.logoUrl, brandColor: x.brandColor, phone: x.phone, email: x.email, timezone: x.timezone, country: x.country },
      number: x.number,
      status: x.status,
      dueBy: x.dueBy,
      /** Before it leaves: can somebody receive it? They may change their answer until then. */
      ready: BEFORE.includes(x.status) ? { answer: x.answer, day: x.answerDay, today: x.today } : null,
      deliveredAt: x.deliveredAt,
      carrier: onRoad ? { driver: x.driver, vehicleType: x.vehicleType, registrationNumber: x.registration } : null,
      /** With other stops on the vehicle the time is the earliest: nobody knows yet which comes first. */
      arrival: window ? { ...window, traffic: x.source === 'traffic', trafficMinutes: x.trafficMinutes, otherStops: x.otherStops } : null,
      position: onRoad && x.lat != null ? { latitude: x.lat, longitude: x.lng, heading: x.heading, seenAt: x.seenAt } : null,
      destination: x.toLat != null && x.toLng != null ? { latitude: x.toLat, longitude: x.toLng } : null,
      route: onRoad && x.lat != null && x.otherStops === 0 ? x.route : null,
    };
  }

  /** The customer says if somebody can receive it. What isn't a yes goes on the list of what needs attention; a person changes the day or the address. */
  async ready(token: string, dto: ReadyDto) {
    const page = await this.page(token);
    if (!page.ready) throw new ConflictException({ code: 'LEFT_ALREADY', message: 'It is on its way already. Call us if something changed.' });
    if (dto.answer === 'another_day' && (!dto.day || dto.day <= page.ready.today)) throw new BadRequestException({ code: 'DAY_NEEDED', message: 'Choose a day after today.' });
    if (dto.answer === 'wrong_address' && !dto.note) throw new BadRequestException({ code: 'ADDRESS_NEEDED', message: 'Write the right address.' });
    const { shipmentId } = await this.db.getRepository(TrackingLink).findOneByOrFail({ token });
    const day = dto.answer === 'another_day' ? dto.day! : null;
    const s = await this.db.transaction(async (m) => {
      const [rows]: [Shipment[]] = await m.query(
        `UPDATE shipments SET customer_answer = $2, customer_day = $3, customer_note = $4, customer_answered_at = now(), updated_at = now() WHERE id = $1 AND status = ANY($5::text[]::shipments_status_enum[])
         RETURNING id, tenant_id AS "tenantId", number, vehicle_id AS "vehicleId", driver_id AS "driverId", route_id AS "routeId"`, [shipmentId, dto.answer, day, dto.note || null, BEFORE]);
      if (!rows.length) throw new ConflictException({ code: 'LEFT_ALREADY', message: 'It is on its way already. Call us if something changed.' });
      if (dto.answer === 'yes') await m.query(`UPDATE road_events SET ended_at = now(), updated_at = now() WHERE shipment_id = $1 AND kind = 'not_ready' AND ended_at IS NULL`, [shipmentId]);
      else await roadNews(m, rows[0], 'not_ready', day ? `They ask for ${dayWords(day)}.${dto.note ? ` "${dto.note}"` : ''}` : `They gave another address: "${dto.note}"`);
      return rows[0];
    });
    await this.audit.record({ tenantId: s.tenantId, actorUserId: null, action: 'shipment.customer_answered', entityType: 'shipment', entityId: s.id, details: { answer: dto.answer, day } });
    return this.page(token);
  }

  // ================================================================ helpers

  private async find(tenantId: string, id: string, scope: BranchScope): Promise<Row> {
    const [x] = await this.db.query(`${SELECT} WHERE s.tenant_id = $1 AND s.id = $2`, [tenantId, id]);
    if (!x || (scope !== 'all' && !scope.includes(x.branchId))) throw new NotFoundException({ code: 'SHIPMENT_NOT_FOUND', message: 'Shipment not found.' });
    if (x.sourceType === 'transfer') throw new ConflictException({ code: 'NO_CUSTOMER', message: 'Stock transfers have no customer to follow them.' });
    return x;
  }

  private async urlFor(x: Pick<Row, 'id' | 'tenantId'>) {
    const links = this.db.getRepository(TrackingLink);
    await links.createQueryBuilder().insert().values({ tenantId: x.tenantId, shipmentId: x.id, token: randomBytes(18).toString('base64url') }).orIgnore().execute();
    const { token } = await links.findOneByOrFail({ shipmentId: x.id });
    return `${this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001'}/t/${token}`;
  }
}

/** Where things stand, for a message sent by hand. */
const NOW: Record<string, UpdateMoment> = { draft: 'ready', assigned: 'ready', ready: 'ready', dispatched: 'on_the_way', in_transit: 'on_the_way', delivered: 'delivered', delivery_failed: 'failed' };

/** The one thing to tell now, if any. Exported for its test. */
export function dueNow(x: Pick<Row, 'status' | 'dueBy' | 'answer' | 'today' | 'hour' | 'dispatchedAt' | 'arrivesAt' | 'seenAt' | 'otherStops' | 'settings'>, told: { moment: string; at: Date; toldArrivesAt: Date | null }[], now = new Date()): UpdateMoment | null {
  const { customerUpdatesWhen: when } = { ...DEFAULT_OPERATIONAL_SETTINGS, ...x.settings };
  const may = (m: UpdateMoment) => when.includes(m) && !told.some((t) => t.moment === m);
  const ago = (d: Date | null) => (d ? (now.getTime() - new Date(d).getTime()) / MINUTE : Infinity);
  // The day before, or on the day itself when it was planned late; never at night, and never when they have answered.
  if (BEFORE.includes(x.status)) return may('ready') && !x.answer && x.dueBy && x.dueBy >= x.today && x.hour >= ASK_FROM && x.hour < ASK_UNTIL ? 'ready' : null;
  if (x.status === 'delivered') return may('delivered') ? 'delivered' : null;
  if (x.status === 'delivery_failed') return may('failed') ? 'failed' : null;
  // Give the driver's position a few minutes to come in, so the first message can name a time.
  if (may('on_the_way') && ago(x.dispatchedAt) <= NEWS_HOURS * 60) return x.arrivesAt || ago(x.dispatchedAt) >= 5 ? 'on_the_way' : null;
  // From here on only what is really seen counts, and only when these goods come next for sure.
  if (!x.arrivesAt || ago(x.seenAt) > SILENT_MINUTES || x.otherStops > 0) return null;
  const last = told.filter((t) => t.moment !== 'ready').at(-1);
  if (last && ago(last.at) < 5) return null;
  const left = -ago(x.arrivesAt);
  const named = told.filter((t) => t.toldArrivesAt).at(-1);
  if (named && may('delayed') && (new Date(x.arrivesAt).getTime() - new Date(named.toldArrivesAt!).getTime()) / MINUTE >= DELAY_MINUTES) return 'delayed';
  return may('nearby') && left <= NEARBY_MINUTES ? 'nearby' : null;
}
