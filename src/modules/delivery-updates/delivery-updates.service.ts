/**
 * DeliveryUpdatesService: keeps customers told about their deliveries.
 *   link       the receiver's page for a shipment (made the first time it is asked for)
 *   toTell     today's receivers with the words to send them from somebody's own WhatsApp; told: that was done
 *   log        what the customer was told
 *   sendNow    a person sends where things stand now
 *   tellAll    run every minute: sends what is due, for businesses that turned it on (Settings, Deliveries)
 *   page       what the receiver's page shows, no sign-in
 *   regular    switches the messages about where it is (every so many minutes) off or on for one delivery
 * Which way: the receiver's own choice, else every way the business ticked. Only orders have customers; transfers don't.
 *   ready      the receiver's answer to "will somebody be there?", asked the day before
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { DataSource, IsNull } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { JobsService } from '../../common/jobs/jobs.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { MessagingService, SendResult } from '../integrations/senders.service';
import { DEFAULT_OPERATIONAL_SETTINGS, OperationalSettings, UpdateMoment, UpdateWay } from '../settings/entities/organisation-settings.entity';
import { TrafficService } from '../tracking/traffic.service';
import { kmBetween, SILENT_MINUTES } from '../tracking/tracking.service';
import { CustomerMessage, Told, TrackingLink } from './delivery-update.entity';
import { type CustomerAnswer, FailedVisit, type Shipment } from '../shipments/shipment.entity';
import { UNSURE } from '../tracking/crew';
import { asksCode, codeOf, proofOf } from '../pod/code';
import { roadNews } from '../road/road-news';
import { ReadyDto } from './ready.dto';
import { clock, dayWords, sentence, whereSentence, windowOf } from './wording';
import { mail, text } from '../templates/mail';
import { cash } from '../cash/collect';

const MINUTE = 60_000;
/** Older news than this isn't news: turning the messages on doesn't tell everyone about last week. */
const NEWS_HOURS = 12;
const NEARBY_MINUTES = 15;
const DELAY_MINUTES = 30;
/** The hours of the day customers are asked if somebody can receive it. */
const ASK_FROM = 8, ASK_UNTIL = 20;
/** Where it is: nothing new while it stands still (km) and arrives when we said (minutes); at night only when it comes within two hours. */
const MOVED_KM = 0.3, OTHER_TIME = 10, NIGHT_FROM = 22, NIGHT_UNTIL = 6, SOON_MINUTES = 120;
/** So many messages go out at the same time. */
const AT_ONCE = 10;
/** What the address of a shared page looks like. */
const SHARE = /^[\w-]{24}$/;
/** The customer's page closes this long after the delivery ended. */
const PAGE_HOURS = 48;
/** The job that sends a message again. */
export const RETRY = 'deliveries.message';
/** What a message says is only true while the shipment is at one of these. */
const BEFORE = ['draft', 'assigned', 'ready'];
const ROAD = ['dispatched', 'in_transit'];
const STILL_TRUE: Record<Told, string[]> = {
  ready: BEFORE, where_now: ROAD,
  on_the_way: ROAD, delayed: ROAD, nearby: ROAD, delivered: ['delivered'], failed: ['delivery_failed'],
};

interface Row {
  id: string; tenantId: string; branchId: string; number: string; status: string; dispatchedAt: Date | null; deliveredAt: Date | null; updatedAt: Date; dueBy: string | null; answer: Shipment['customerAnswer']; today: string; hour: number;
  currency: string; /** To pay at the door. */ pay: number;
  receiver: string | null; receiverPhone: string | null; receiverEmail: string | null;
  customer: string | null; customerPhone: string | null; customerEmail: string | null; updatesBy: UpdateWay | 'none' | null; regularOff: boolean;
  business: string; timezone: string; settings: Partial<OperationalSettings>;
  arrivesAt: Date | null; source: 'traffic' | 'guess' | null; seenAt: Date | null; lat: number | null; lng: number | null; kmLeft: number | null; /** Deliveries that come first. */ before: number | null; heard: boolean | null; /** On the same trip, and nobody knows in which order. */ unsure: number;
}

const SELECT = `SELECT s.id, s.tenant_id AS "tenantId", s.branch_id AS "branchId", s.number, s.status, s.dispatched_at AS "dispatchedAt", s.delivered_at AS "deliveredAt", s.updated_at AS "updatedAt", s.expected_delivery_to::text AS "dueBy", s.customer_answer AS answer,
    (now() AT TIME ZONE o.timezone)::date::text AS today, extract(hour FROM now() AT TIME ZONE o.timezone)::int AS hour, s.receiver_name AS receiver, s.receiver_phone AS "receiverPhone", s.receiver_email AS "receiverEmail",
    c.name AS customer, c.phone AS "customerPhone", c.email AS "customerEmail", c.updates_by AS "updatesBy",
    o.trading_name AS business, o.currency, (coalesce(s.collect_goods, 0) + CASE WHEN s.fee_from = 'receiver' THEN coalesce(s.charge, 0) ELSE 0 END)::float8 AS pay, o.timezone, o.settings, a.arrives_at AS "arrivesAt", a.source, a.stops_before AS before, a.heard, a.km_left::float AS "kmLeft", p.seen_at AS "seenAt", p.latitude::float AS lat, p.longitude::float AS lng, coalesce(k.regular_off, false) AS "regularOff",
    ${UNSURE} AS unsure
  FROM shipments s
  JOIN tenants t ON t.id = s.tenant_id
  JOIN organisation_settings o ON o.tenant_id = s.tenant_id
  LEFT JOIN partners c ON c.id = s.customer_partner_id AND c.tenant_id = s.tenant_id
  LEFT JOIN tracking_links k ON k.shipment_id = s.id
  LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.checked_at > now() - interval '20 minutes' AND s.status IN ('dispatched','in_transit')
  LEFT JOIN LATERAL (SELECT x.seen_at, x.latitude, x.longitude FROM vehicle_positions x WHERE x.tenant_id = s.tenant_id AND (x.shipment_id = s.id OR x.vehicle_id = s.vehicle_id) AND x.seen_at >= s.dispatched_at ORDER BY x.seen_at DESC LIMIT 1) p ON true`;

@Injectable()
export class DeliveryUpdatesService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly jobs: JobsService,
    private readonly traffic: TrafficService,
  ) {}

  /** Businesses that chose their one way before several could be ticked. */
  async severalWays() {
    await this.db.query(`UPDATE organisation_settings SET settings = jsonb_set(settings, '{customerUpdatesBy}', jsonb_build_array(settings->'customerUpdatesBy')) WHERE jsonb_typeof(settings->'customerUpdatesBy') = 'string'`);
  }

  // ================================================================== staff

  async link(user: AuthUser, shipmentId: string, scope: BranchScope) {
    const x = await this.find(user.tenantId, shipmentId, scope);
    return this.shareOf(x, user.hidden);
  }

  /** The page and the words to send with it. What is to be paid only for whoever may see prices. */
  private async shareOf(x: Row, hidden: string[] = []) {
    const url = await this.urlFor(x), asks = asksCode(proofOf({ ...DEFAULT_OPERATIONAL_SETTINGS, ...x.settings }));
    return {
      url, phone: x.receiverPhone,
      words: await text(this.db, x.tenantId, 'sms.tracking', {
        customer: x.receiver?.split(' ')[0] ?? 'there', number: x.number, client: x.customer !== x.receiver ? x.customer : null, link: url,
        pay: x.pay && !hidden.includes('prices') ? cash(x.pay, x.currency) : null, code: asks ? 'Your 4-digit code is on that page: say it to the rider only when you have your goods.' : null,
      }),
    };
  }

  /** Deliveries of today that have a rider, with the words for their receiver ready; who still has to hear first. A business may do all of it from its own WhatsApp. */
  async toTell(user: AuthUser, branchId: string | undefined, scope: BranchScope) {
    const rows: (Row & { toldAt: Date | null; toldBy: string | null; openedAt: Date | null; sent: boolean })[] = await this.db.query(
      `SELECT z.*, k.told_at AS "toldAt", k.opened_at AS "openedAt", coalesce(u.full_name, pa.full_name) AS "toldBy", EXISTS (SELECT 1 FROM customer_messages m WHERE m.shipment_id = z.id AND m.status = 'sent') AS sent
         FROM (${SELECT} WHERE s.tenant_id = $1 AND s.status IN ('assigned','ready','dispatched','in_transit') AND (s.dispatched_at IS NOT NULL OR s.expected_delivery_to IS NULL OR s.expected_delivery_to <= (now() AT TIME ZONE o.timezone)::date)
                  AND c.updates_by IS DISTINCT FROM 'none' AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND ($3::uuid IS NULL OR s.branch_id = $3)) z
         LEFT JOIN tracking_links k ON k.shipment_id = z.id LEFT JOIN users u ON u.id = k.told_by LEFT JOIN platform_admins pa ON pa.id = k.told_by
        ORDER BY z."dispatchedAt" NULLS LAST, z.number LIMIT 100`, [user.tenantId, scope === 'all' ? null : scope, branchId ?? null]);
    const data: object[] = [];
    // The page opened counts for nothing here: the office may have looked at it.
    for (const x of rows.sort((a, b) => Number(!!a.toldAt || a.sent) - Number(!!b.toldAt || b.sent))) data.push({ id: x.id, number: x.number, status: x.status, receiver: x.receiver, told: !!x.toldAt || x.sent, toldAt: x.toldAt, toldBy: x.toldBy, openedAt: x.openedAt, sentByAtlas: x.sent, ...(await this.shareOf(x, user.hidden)) });
    return { data };
  }

  /** They pressed the button that opens their own WhatsApp. */
  async told(user: AuthUser, shipmentId: string, scope: BranchScope) {
    const x = await this.find(user.tenantId, shipmentId, scope);
    await this.urlFor(x);
    await this.db.getRepository(TrackingLink).update({ shipmentId: x.id }, { toldAt: new Date(), toldBy: user.userId });
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'shipment.receiver_told', entityType: 'shipment', entityId: x.id, details: { name: x.number } });
    return { told: true };
  }

  async log(tenantId: string, shipmentId: string, scope: BranchScope) {
    const x = await this.find(tenantId, shipmentId, scope);
    const messages = await this.db.query(
      `SELECT m.id, m.moment, m.channel, m.sent_to AS "sentTo", m.text, m.status, m.problem, m.created_at AS "at", coalesce(u.full_name, p.full_name) AS "sentBy", m.times
         FROM (SELECT c.*, CASE WHEN c.moment = 'where_now' THEN count(*) OVER same END::int AS times, row_number() OVER (same ORDER BY c.created_at DESC) AS nth
                 FROM customer_messages c WHERE c.tenant_id = $1 AND c.shipment_id = $2 WINDOW same AS (PARTITION BY c.moment, c.channel)) m
         LEFT JOIN users u ON u.id = m.sent_by LEFT JOIN platform_admins p ON p.id = m.sent_by
        WHERE m.moment <> 'where_now' OR m.nth = 1
       UNION ALL
       SELECT m.id, 'written', m.channel, m.sent_to, m.text, m.status, m.problem, m.created_at, coalesce(u.full_name, p.full_name), NULL
         FROM sent_messages m LEFT JOIN users u ON u.id = m.sent_by LEFT JOIN platform_admins p ON p.id = m.sent_by
        WHERE m.tenant_id = $1 AND m.shipment_id = $2 AND m.audience = 'customer' ORDER BY "at" DESC LIMIT 50`,
      [tenantId, shipmentId],
    );
    const [shared = null] = await this.db.query(`SELECT k.told_at AS "toldAt", k.opened_at AS "openedAt", coalesce(u.full_name, p.full_name) AS "toldBy" FROM tracking_links k LEFT JOIN users u ON u.id = k.told_by LEFT JOIN platform_admins p ON p.id = k.told_by WHERE k.shipment_id = $1`, [shipmentId]);
    const ops = { ...DEFAULT_OPERATIONAL_SETTINGS, ...x.settings };
    const automatic = ops.customerUpdates && x.updatesBy !== 'none';
    return { automatic, channels: x.updatesBy === 'none' ? [] : waysOf(x).map((w) => w.channel), regular: automatic && ops.customerUpdatesEvery ? { every: ops.customerUpdatesEvery, on: !x.regularOff } : null, refused: x.updatesBy === 'none', shared, phone: x.receiverPhone ?? x.customerPhone, messages };
  }

  async sendNow(user: AuthUser, shipmentId: string, scope: BranchScope) {
    const x = await this.find(user.tenantId, shipmentId, scope);
    const moment = NOW[x.status];
    if (!moment) throw new ConflictException({ code: 'NOTHING_TO_TELL', message: "There is nothing to tell the receiver until the goods leave." });
    if (x.updatesBy === 'none') throw new ConflictException({ code: 'CUSTOMER_REFUSED', message: 'This person chose not to get messages. You can still share the tracking link yourself.' });
    const [last] = await this.db.query(`SELECT 1 FROM customer_messages WHERE shipment_id = $1 AND moment = 'by_hand' AND created_at > now() - interval '1 minute'`, [x.id]);
    if (last) throw new ConflictException({ code: 'JUST_SENT', message: 'A message was sent less than a minute ago.' });
    const sent = await this.send(x, moment, user.userId);
    const gone = sent.filter((r) => r.status === 'sent');
    if (!gone.length) throw new BadRequestException({ code: 'MESSAGE_NOT_SENT', message: `The message didn't go. ${sent[0]?.problem ?? ''}`.trim() });
    await this.audit.record({ tenantId: x.tenantId, actorUserId: user.userId, action: 'shipment.customer_told', entityType: 'shipment', entityId: x.id, details: { channel: gone.map((r) => r.channel).join(', ') } });
    return { sentTo: gone.map((r) => r.sentTo).join(' and ') };
  }

  /** The office switches the messages about where it is off or on for one delivery. */
  async regular(user: AuthUser, shipmentId: string, on: boolean, scope: BranchScope) {
    const x = await this.find(user.tenantId, shipmentId, scope);
    await this.urlFor(x);
    await this.db.getRepository(TrackingLink).update({ shipmentId: x.id }, { regularOff: !on });
    return this.log(user.tenantId, shipmentId, scope);
  }

  // ================================================================ by itself

  async tellAll() {
    const rows: Row[] = await this.db.query(
      `${SELECT} WHERE t.status <> 'suspended' AND (o.settings->>'customerUpdates')::boolean AND c.updates_by IS DISTINCT FROM 'none'
         AND (s.status IN ('dispatched','in_transit') OR (s.status IN ('draft','assigned','ready') AND s.expected_delivery_to BETWEEN (now() AT TIME ZONE o.timezone)::date AND (now() AT TIME ZONE o.timezone)::date + 1) OR (s.status = 'delivered' AND s.delivered_at > now() - $1 * interval '1 hour') OR (s.status = 'delivery_failed' AND s.updated_at > now() - $1 * interval '1 hour'))`,
      [NEWS_HOURS],
    );
    if (!rows.length) return 0;
    // The last of each kind is enough.
    const told: (Past & { shipmentId: string })[] = await this.db.query(
      `SELECT * FROM (SELECT DISTINCT ON (shipment_id, moment) shipment_id AS "shipmentId", moment, turn, latitude AS lat, longitude AS lng, created_at AS at, told_arrives_at AS "toldArrivesAt" FROM customer_messages
        WHERE shipment_id = ANY($1) ORDER BY shipment_id, moment, created_at DESC) x ORDER BY at`,
      [rows.map((r) => r.id)],
    );
    const due: { x: Row; moment: Told; turn: number }[] = [];
    for (const x of rows) {
      const past = told.filter((m) => m.shipmentId === x.id);
      const moment = dueNow(x, past);
      if (!moment) continue;
      due.push({ x, moment, turn: moment === 'where_now' ? (past.find((m) => m.moment === moment)?.turn ?? 0) + 1 : 0 });
    }
    let sent = 0;
    for (let i = 0; i < due.length; i += AT_ONCE) {
      const done = await Promise.all(due.slice(i, i + AT_ONCE).map((d) => this.send(d.x, d.moment, null, d.turn)));
      sent += done.flat().filter((r) => r.status === 'sent').length;
    }
    return sent;
  }

  /** One message by each way. Those another server already sent are left out. */
  private async send(x: Row, moment: Told, by: string | null, turn = 0) {
    const known = x.arrivesAt && !x.unsure ? windowOf(x.arrivesAt, x.source!, new Date(), x) : null;
    const when = known ? clock(known.from, known.to, x.timezone) : '';
    const text =
      moment === 'where_now' ? whereSentence({ place: await this.traffic.placeName(x.lat!, x.lng!), km: x.unsure || x.before ? null : x.kmLeft, when, before: x.unsure ? null : (x.before ?? 0) })
      : sentence(moment, moment === 'ready' ? (x.dueBy ? dayWords(x.dueBy) : '') : when);
    const about = { moment: by ? ('by_hand' as const) : moment, turn, text, toldArrivesAt: known && x.arrivesAt, latitude: x.lat, longitude: x.lng };
    const sent = await Promise.all(waysOf(x).map((w) => this.sendBy(x, moment, about, w, by)));
    return sent.filter((r) => r !== null);
  }

  /** Null when another server already sent it. */
  private async sendBy(x: Row, moment: Told, about: Pick<CustomerMessage, 'moment' | 'turn' | 'text' | 'toldArrivesAt' | 'latitude' | 'longitude'>, { channel, to }: Way, by: string | null) {
    // Taking the row first means a message can be missed after a crash, but never sent twice.
    const taken = await this.db.createQueryBuilder().insert().into(CustomerMessage).values({ ...about, tenantId: x.tenantId, shipmentId: x.id, channel, sentTo: to, status: 'sending', sentBy: by }).orIgnore().returning('id').execute();
    const id = taken.raw[0]?.id;
    if (!id) return null;
    const r = await this.post(x, { channel, to, text: about.text, moment });
    // A person is told at once that it didn't go; Atlas itself tries again in a moment. Where it is isn't tried again: the next one says more.
    if (r.again && !by && moment !== 'where_now') {
      await this.jobs.add(RETRY, { id }, { tenantId: x.tenantId, inSeconds: 60 });
      return { status: 'sending' as const, problem: r.problem, channel, sentTo: to };
    }
    const status = r.problem ? ('failed' as const) : ('sent' as const);
    await this.db.getRepository(CustomerMessage).update(id, { status, problem: r.problem?.slice(0, 400) ?? null });
    return { status, problem: r.problem, channel, sentTo: to };
  }

  /** One attempt. `again`: the service was only busy or away. */
  private async post(x: Row, m: Way & { text: string; moment: Told }): Promise<{ problem: string | null; again?: boolean }> {
    const { channel, to, text } = m;
    if (!to) return { problem: channel === 'email' ? 'There is no email address for this person.' : 'There is no phone number for this person.' };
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
    if (!x || x.updatesBy === 'none' || !(STILL_TRUE[m.moment as Told] ?? []).includes(x.status)) return this.notSent(id, 'The service was away, and the news was old by the time it came back.');
    const r = await this.post(x, { channel: m.channel, to: m.sentTo, text: m.text, moment: m.moment as Told });
    if (r.again) throw new Error(r.problem!);
    if (r.problem) return this.notSent(id, r.problem);
    await this.db.getRepository(CustomerMessage).update(id, { status: 'sent', problem: null });
  }

  async notSent(id: string, reason: string) {
    await this.db.getRepository(CustomerMessage).update({ id, status: 'sending' }, { status: 'failed', problem: reason.slice(0, 400) });
  }

  // ========================================================= the receiver's page

  async page(token: string) {
    const link = await this.db.getRepository(TrackingLink).findOneBy({ token });
    // The page somebody shared: it only shows, and never the code.
    const shared = !link && SHARE.test(token) && (await this.db.getRepository(TrackingLink).findOneBy({ shareToken: token }));
    if (shared) return { ...(await this.pageForSender(shared.shipmentId)), code: null, visit: null };
    const page = await this.pageOf(link?.shipmentId ?? null);
    if (!link!.openedAt) await this.db.getRepository(TrackingLink).update({ id: link!.id, openedAt: IsNull() }, { openedAt: new Date() });
    const { shipmentId } = link!, [o] = await this.db.query(`SELECT o.settings FROM organisation_settings o JOIN shipments s ON s.tenant_id = o.tenant_id WHERE s.id = $1`, [shipmentId]);
    const asks = asksCode(proofOf({ ...DEFAULT_OPERATIONAL_SETTINGS, ...o.settings })) && !['delivered', 'returned', 'cancelled'].includes(page.status);
    const visit = page.status === 'delivery_failed' ? await this.lastVisit(shipmentId) : null;
    return {
      ...page,
      /** Only here, never for the rider, the office or the client: what the receiver says to the rider once the goods are there. */
      code: asks ? codeOf(this.config.get<string>('INTEGRATIONS_KEY') || this.config.get<string>('JWT_ACCESS_SECRET') || 'dev', shipmentId) : null,
      visit: visit && { reason: visit.reason, at: visit.at, came: visit.came },
    };
  }

  private lastVisit(shipmentId: string) {
    return this.db.getRepository(FailedVisit).findOne({ where: { shipmentId }, order: { at: 'DESC' } });
  }

  /** The receiver's word against the rider's: a no goes to the office and the owners at once. Asked once per visit. */
  async came(token: string, came: boolean) {
    const link = await this.db.getRepository(TrackingLink).findOneBy({ token });
    const page = await this.pageOf(link?.shipmentId ?? null);
    const visit = page.status === 'delivery_failed' ? await this.lastVisit(link!.shipmentId) : null;
    if (!visit) throw new ConflictException({ code: 'NOTHING_TO_ANSWER', message: 'There is nothing to answer any more.' });
    await this.db.transaction(async (m) => {
      const { affected } = await m.update(FailedVisit, { id: visit.id, came: IsNull() }, { came, answeredAt: new Date() });
      if (!affected || came) return;
      const [s] = await m.query(`SELECT s.id, s.tenant_id AS "tenantId", s.vehicle_id AS "vehicleId", s.driver_id AS "driverId", split_part(coalesce(d.full_name, s.truck_driver, 'The rider'), ' ', 1) AS rider FROM shipments s LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = s.tenant_id WHERE s.id = $1`, [visit.shipmentId]);
      const far = visit.metres === null ? 'without sharing the place' : visit.metres < 1000 ? `${visit.metres} m from the address` : `${Math.round(visit.metres / 100) / 10} km from the address`;
      await roadNews(m, s, 'never_came', `${s.rider} said "${visit.reason}" at ${new Intl.DateTimeFormat('en-GB', { timeStyle: 'short', timeZone: page.business.timezone }).format(visit.at)}, ${far}.`);
    });
    await this.audit.record({ tenantId: visit.tenantId, actorUserId: null, action: 'shipment.receiver_said_came', entityType: 'shipment', entityId: visit.shipmentId, details: { came } });
    return this.page(token);
  }

  /** The same for whoever sent it, from their own page (modules/client-links): nothing there to answer or switch off. */
  async pageForSender(shipmentId: string) {
    return { ...(await this.pageOf(shipmentId)), ready: null, regular: null };
  }

  /** An address for whoever the sender wants to show it to. Never the receiver's own: that one has the code on it. */
  async shareLink(shipmentId: string, tenantId: string) {
    await this.urlFor({ id: shipmentId, tenantId });
    const links = this.db.getRepository(TrackingLink);
    await links.update({ shipmentId, shareToken: IsNull() }, { shareToken: randomBytes(18).toString('base64url') });
    return { url: this.address((await links.findOneByOrFail({ shipmentId })).shareToken!) };
  }

  private async pageOf(shipmentId: string | null) {
    const [x] = shipmentId
      ? await this.db.query(
          `SELECT s.number, s.status, s.expected_delivery_to::text AS "dueBy", s.customer_answer AS answer, s.customer_day::text AS "answerDay", (now() AT TIME ZONE o.timezone)::date::text AS today, s.delivered_at AS "deliveredAt", s.updated_at AS "updatedAt", s.vehicle_id AS "vehicleId",
                  split_part(coalesce(d.full_name, s.truck_driver), ' ', 1) AS driver, coalesce(v.type::text, s.truck_type) AS "vehicleType", coalesce(v.registration_number, s.truck_plate) AS registration,
                  coalesce(o.trading_name, '') AS business, o.logo_url AS "logoUrl", o.brand_color AS "brandColor", o.contact_phone AS phone, o.contact_email AS email, o.timezone, o.country,
                  (s.destination_address->>'latitude')::float AS "toLat", (s.destination_address->>'longitude')::float AS "toLng",
                  p.latitude::float AS lat, p.longitude::float AS lng, p.heading, p.seen_at AS "seenAt",
                  a.arrives_at AS "arrivesAt", a.source, a.traffic_minutes AS "trafficMinutes", a.route, o.settings, k.regular_off AS "regularOff",
                  c.updates_by AS "updatesBy",
                  a.stops_before AS before, a.heard, ${UNSURE} AS unsure, s.customer_note AS "answerNote", s.customer_person AS person, s.customer_before AS "answerBefore"
             FROM shipments s JOIN organisation_settings o ON o.tenant_id = s.tenant_id
             JOIN tenants t ON t.id = s.tenant_id AND t.status <> 'suspended'
             LEFT JOIN tracking_links k ON k.shipment_id = s.id
             LEFT JOIN partners c ON c.id = s.customer_partner_id AND c.tenant_id = s.tenant_id
             LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = s.tenant_id
             LEFT JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = s.tenant_id
             LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.checked_at > now() - interval '20 minutes'
             LEFT JOIN LATERAL (SELECT * FROM vehicle_positions q WHERE q.tenant_id = s.tenant_id AND (q.shipment_id = s.id OR q.vehicle_id = s.vehicle_id) AND q.seen_at >= s.dispatched_at AND q.seen_at > now() - $2 * interval '1 minute' ORDER BY q.seen_at DESC LIMIT 1) p ON true
            WHERE s.id = $1`,
          [shipmentId, SILENT_MINUTES],
        )
      : [];
    const ended = x && ['delivered', 'returned', 'cancelled'].includes(x.status);
    if (!x || (ended && Date.now() - new Date(x.deliveredAt ?? x.updatedAt).getTime() > PAGE_HOURS * 60 * MINUTE)) {
      throw new NotFoundException({ code: 'TRACKING_CLOSED', message: 'This tracking page is closed. Contact the sender if you need help.' });
    }
    // The vehicle is shown only while these goods are on it.
    const onRoad = ROAD.includes(x.status);
    const ops: OperationalSettings = { ...DEFAULT_OPERATIONAL_SETTINGS, ...x.settings };
    const window = onRoad && x.arrivesAt ? windowOf(new Date(x.arrivesAt), x.source, new Date(), x) : null;
    return {
      business: { name: x.business, logoUrl: x.logoUrl, brandColor: x.brandColor, phone: x.phone, email: x.email, timezone: x.timezone, country: x.country },
      number: x.number,
      status: x.status,
      dueBy: x.dueBy,
      /** Can somebody receive it? They may change their answer until it is there. */
      ready: BEFORE.includes(x.status) || onRoad ? { answer: x.answer as CustomerAnswer | null, day: x.answerDay as string | null, note: x.answerNote as string | null, person: x.person as string | null, before: x.answerBefore as Date | null, today: x.today as string, left: onRoad } : null,
      deliveredAt: x.deliveredAt,
      carrier: onRoad ? { driver: x.driver, vehicleType: x.vehicleType, registrationNumber: x.registration } : null,
      /** `before`: how many deliveries come first. Not `sure`: others on this trip are not on the map, so it may be later. Not `heard`: the rider's phone is silent. */
      arrival: window ? { ...window, traffic: x.source === 'traffic', trafficMinutes: x.trafficMinutes, before: x.before as number, sure: !x.unsure, heard: x.heard as boolean } : null,
      position: onRoad && x.lat != null ? { latitude: x.lat, longitude: x.lng, heading: x.heading, seenAt: x.seenAt } : null,
      destination: x.toLat != null && x.toLng != null ? { latitude: x.toLat, longitude: x.toLng } : null,
      route: onRoad && x.lat != null && !x.unsure && !x.before ? x.route : null,
      /** They hear every so many minutes where it is, and may stop that here. */
      regular: onRoad && ops.customerUpdates && ops.customerUpdatesEvery && x.updatesBy !== 'none' ? { every: ops.customerUpdatesEvery, on: !x.regularOff } : null,
    };
  }

  /** The customer stops the messages about where it is, or wants them again. */
  async regularByCustomer(token: string, on: boolean) {
    await this.page(token); // open, and known
    await this.db.getRepository(TrackingLink).update({ token }, { regularOff: !on });
    return this.page(token);
  }

  /**
   * The receiver says who will be there, also while it is on the way. A person who receives it for them, or the gate, needs nobody's yes: the rider reads it.
   * Another day, another address, or a time that can't be made goes on the list of what needs attention.
   */
  async ready(token: string, dto: ReadyDto) {
    const page = await this.page(token), link = await this.db.getRepository(TrackingLink).findOneBy({ token });
    if (!link || !page.ready) throw new ConflictException({ code: 'NOTHING_TO_ANSWER', message: 'This can not be changed any more. Call us if something is wrong.' });
    const no = (code: string, message: string) => new BadRequestException({ code, message });
    if (dto.answer === 'another_day' && (!dto.day || dto.day <= page.ready.today)) throw no('DAY_NEEDED', 'Choose a day after today.');
    if (dto.answer === 'wrong_address' && !dto.note) throw no('ADDRESS_NEEDED', 'Write the right address.');
    if (dto.answer === 'someone_else' && (!dto.person || !dto.personPhone)) throw no('PERSON_NEEDED', 'Write who receives it and their phone number.');
    if (dto.answer === 'leave_with' && !dto.note) throw no('PLACE_NEEDED', 'Write who we can leave it with.');
    if (dto.answer === 'before' && !dto.time) throw no('TIME_NEEDED', 'Choose the time you leave.');
    const day = dto.answer === 'another_day' ? dto.day! : null, other = dto.answer === 'someone_else';
    const s = await this.db.transaction(async (m) => {
      const [rows]: [(Shipment & { until: Date | null })[]] = await m.query(
        `UPDATE shipments s SET customer_answer = $2, customer_day = $3, customer_note = $4, customer_person = $5, customer_person_phone = $6, customer_answered_at = now(), updated_at = now(),
                customer_before = ((CASE WHEN s.status IN ('dispatched','in_transit') THEN (now() AT TIME ZONE o.timezone)::date ELSE coalesce(s.expected_delivery_to, (now() AT TIME ZONE o.timezone)::date) END) + $7::time) AT TIME ZONE o.timezone
           FROM organisation_settings o WHERE o.tenant_id = s.tenant_id AND s.id = $1 AND s.status = ANY($8::text[]::shipments_status_enum[])
         RETURNING s.id, s.tenant_id AS "tenantId", s.number, s.vehicle_id AS "vehicleId", s.driver_id AS "driverId", s.customer_before AS until`,
        [link.shipmentId, dto.answer, day, dto.note || null, other ? dto.person : null, other ? dto.personPhone : null, dto.answer === 'before' ? dto.time : null, [...BEFORE, ...ROAD]]);
      if (!rows.length) throw new ConflictException({ code: 'NOTHING_TO_ANSWER', message: 'This can not be changed any more. Call us if something is wrong.' });
      const until = rows[0].until && new Date(rows[0].until);
      if (until && until.getTime() < Date.now()) throw no('TIME_PASSED', 'That time has passed already. Choose a later one, or somebody else who receives it.');
      const says = day ? `They ask for ${dayWords(day)}.` : dto.answer === 'wrong_address' ? 'They gave another address:' : until ? `They leave at ${new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: page.business.timezone }).format(until)}.` : null;
      if (says) await roadNews(m, rows[0], 'not_ready', `${says}${dto.note ? ` "${dto.note}"` : ''}`);
      else await m.query(`UPDATE road_events SET ended_at = now(), updated_at = now() WHERE shipment_id = $1 AND kind = 'not_ready' AND ended_at IS NULL`, [link.shipmentId]);
      return rows[0];
    });
    await this.audit.record({ tenantId: s.tenantId, actorUserId: null, action: 'shipment.customer_answered', entityType: 'shipment', entityId: s.id, details: { answer: dto.answer, day } });
    return this.page(token);
  }

  // ================================================================ helpers

  private async find(tenantId: string, id: string, scope: BranchScope): Promise<Row> {
    const [x] = await this.db.query(`${SELECT} WHERE s.tenant_id = $1 AND s.id = $2`, [tenantId, id]);
    if (!x || (scope !== 'all' && !scope.includes(x.branchId))) throw new NotFoundException({ code: 'SHIPMENT_NOT_FOUND', message: 'Delivery not found.' });
    return x;
  }

  private async urlFor(x: Pick<Row, 'id' | 'tenantId'>) {
    const links = this.db.getRepository(TrackingLink);
    await links.createQueryBuilder().insert().values({ tenantId: x.tenantId, shipmentId: x.id, token: randomBytes(18).toString('base64url') }).orIgnore().execute();
    const { token } = await links.findOneByOrFail({ shipmentId: x.id });
    return this.address(token);
  }
  private address(token: string) {
    return `${this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001'}/t/${token}`;
  }
}

/** Where things stand, for a message sent by hand. */
const NOW: Record<string, UpdateMoment> = { draft: 'ready', assigned: 'ready', ready: 'ready', dispatched: 'on_the_way', in_transit: 'on_the_way', delivered: 'delivered', delivery_failed: 'failed' };

type Way = { channel: UpdateWay; to: string | null };
/** The customer's own way, else every way the business ticked. A way without an address is skipped while another has one. */
function waysOf(x: Row): Way[] {
  const mine = (x.updatesBy as UpdateWay | null) ? [x.updatesBy as UpdateWay] : { ...DEFAULT_OPERATIONAL_SETTINGS, ...x.settings }.customerUpdatesBy;
  const ways = mine.map((channel) => ({ channel, to: channel === 'email' ? (x.receiverEmail ?? x.customerEmail) : (x.receiverPhone ?? x.customerPhone) }));
  const known = ways.filter((w) => w.to);
  return known.length ? known : ways.slice(0, 1);
}

interface Past { moment: string; at: Date; toldArrivesAt: Date | null; turn?: number; lat?: number | null; lng?: number | null }
type Now = Pick<Row, 'status' | 'dueBy' | 'answer' | 'today' | 'hour' | 'dispatchedAt' | 'arrivesAt' | 'seenAt' | 'lat' | 'lng' | 'regularOff' | 'unsure' | 'before' | 'settings'>;

/** The one thing to tell now, if any. Exported for its test. */
export function dueNow(x: Now, told: Past[], now = new Date()): Told | null {
  const { customerUpdatesWhen: when, customerUpdatesEvery: every } = { ...DEFAULT_OPERATIONAL_SETTINGS, ...x.settings };
  const may = (m: UpdateMoment) => when.includes(m) && !told.some((t) => t.moment === m);
  const ago = (d: Date | null) => (d ? (now.getTime() - new Date(d).getTime()) / MINUTE : Infinity);
  // The day before, or on the day itself when it was planned late; never at night, and never when they have answered.
  if (BEFORE.includes(x.status)) return may('ready') && !x.answer && x.dueBy && x.dueBy >= x.today && x.hour >= ASK_FROM && x.hour < ASK_UNTIL ? 'ready' : null;
  if (x.status === 'delivered') return may('delivered') ? 'delivered' : null;
  if (x.status === 'delivery_failed') return may('failed') ? 'failed' : null;
  // Give the driver's position a few minutes to come in, so the first message can name a time.
  if (may('on_the_way') && ago(x.dispatchedAt) <= NEWS_HOURS * 60) return x.arrivesAt || ago(x.dispatchedAt) >= 5 ? 'on_the_way' : null;
  // From here on only what is really seen counts.
  if (ago(x.seenAt) > SILENT_MINUTES) return null;
  const last = told.filter((t) => t.moment !== 'ready').at(-1);
  // The timer looks once a minute, so half a minute early is on time.
  if (last && ago(last.at) < 4.5) return null;
  // A time is named only when it is known which delivery comes when.
  const arrivesAt = x.unsure ? null : x.arrivesAt;
  if (arrivesAt) {
    const named = told.filter((t) => t.toldArrivesAt).at(-1);
    if (named && may('delayed') && (new Date(arrivesAt).getTime() - new Date(named.toldArrivesAt!).getTime()) / MINUTE >= DELAY_MINUTES) return 'delayed';
    if (may('nearby') && !x.before && -ago(arrivesAt) <= NEARBY_MINUTES) return 'nearby';
  }
  if (!every || x.regularOff || x.lat === null || x.lng === null || ago(last?.at ?? x.dispatchedAt) < every - 0.5) return null;
  const night = x.hour >= NIGHT_FROM || x.hour < NIGHT_UNTIL;
  if (night && !(x.arrivesAt && -ago(x.arrivesAt) <= SOON_MINUTES)) return null;
  if (last?.lat != null && last.lng != null) {
    const moved = kmBetween(last.lat, last.lng, x.lat, x.lng) >= MOVED_KM;
    const otherTime = !!arrivesAt && (!last.toldArrivesAt || Math.abs(new Date(arrivesAt).getTime() - new Date(last.toldArrivesAt).getTime()) / MINUTE >= OTHER_TIME);
    if (!moved && !otherTime) return null;
  }
  return 'where_now';
}
