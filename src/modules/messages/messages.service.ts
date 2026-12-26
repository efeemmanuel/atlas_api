/**
 * MessagesService: a person writes to a client (WhatsApp, email or SMS) or to colleagues (behind their bell), mostly from the command center.
 *   compose     what the form needs: the ways that work for this customer, their deliveries, and the ready messages with everything filled in
 *   send        one customer, or up to twenty colleagues. A person is told at once when it didn't go.
 *   open        what a colleague was sent, with the trip as it was then. Needs no permission: it was sent to them.
 *   ready...    the ready messages: Atlas's, the team's words over them, the business's words over those, and its own
 */
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { TELLS_RECEIVERS } from '../delivery-updates/told-to';
import { DeliveryUpdatesService } from '../delivery-updates/delivery-updates.service';
import { IntegrationKind } from '../integrations/integration.entity';
import { IntegrationsService } from '../integrations/integrations.service';
import { MessagingService, SendResult } from '../integrations/senders.service';
import { ATLAS } from '../notices/notice.entity';
import { NoticesService } from '../notices/notices.service';
import type { UpdatesBy } from '../partners/entities/partner.entity';
import { fill, mail, used } from '../templates/mail';
import { MessageTo, ReadyMessage, SentMessage, TripCard } from './message.entity';
import { ReadyDto, SendMessageDto } from './messages.dto';
import { MessageErrors } from './messages.errors';
import { READY, READY_FIELDS } from './ready';

interface Trip extends TripCard { id: string; branchId: string; customerId: string | null; receiver: string | null; receiverPhone: string | null; receiverEmail: string | null; tellsReceivers: boolean; business: string; businessPhone: string | null; timezone: string }
interface Customer { id: string; name: string; phone: string | null; email: string | null; updatesBy: UpdatesBy | 'none' | null }
const KIND: Record<UpdatesBy, IntegrationKind> = { whatsapp: IntegrationKind.WHATSAPP, email: IntegrationKind.EMAIL, sms: IntegrationKind.SMS };
const like = (q = '') => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const inScope = (scope: BranchScope, id: string | null) => scope === 'all' || (!!id && scope.includes(id));

@Injectable()
export class MessagesService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly messaging: MessagingService,
    private readonly integrations: IntegrationsService,
    private readonly notices: NoticesService,
    private readonly updates: DeliveryUpdatesService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================ choosing

  /** Names only. */
  people(user: AuthUser, q = '', limit = 30) {
    return this.db.query(`SELECT id, full_name AS name FROM users WHERE tenant_id = $1 AND status = 'active' AND id <> $4 AND full_name ILIKE $2 ORDER BY full_name LIMIT $3`, [user.tenantId, like(q), limit, user.userId]);
  }

  /** Customers of these branches, and those of no branch. */
  customers(tenantId: string, scope: BranchScope, q = '', limit = 30) {
    return this.db.query(
      `SELECT id, name, updates_by = 'none' IS TRUE AS refused FROM partners WHERE tenant_id = $1 AND status = 'active' AND ($4::uuid[] IS NULL OR branch_id IS NULL OR branch_id = ANY($4)) AND (name ILIKE $2 OR phone ILIKE $2) ORDER BY name LIMIT $3`,
      [tenantId, like(q), limit, scope === 'all' ? null : scope],
    );
  }

  async compose(user: AuthUser, to: MessageTo, scope: BranchScope, shipmentId?: string, customerId?: string) {
    const trip = shipmentId ? await this.trip(user.tenantId, shipmentId, scope) : null;
    const ready = (await this.ready(user.tenantId)).filter((r) => r.audience === to && !r.hidden);
    const words = await this.values(user.tenantId, trip);
    const filled = ready.map((r) => ({ id: r.id ?? r.key!, name: r.name, text: this.fillIn(r.text, words) }));
    if (to === 'team') return { trip: trip && this.card(trip), ready: filled };
    const id = customerId ?? trip?.customerId ?? null;
    const customer = id ? await this.customer(user.tenantId, id, scope, trip) : null;
    const refused = customer?.updatesBy === 'none';
    const reach = this.reach(customer, trip);
    // No client on it: the receiver, but only when this business tells receivers itself.
    const nobody = !customer && !trip?.tellsReceivers;
    const ways = await Promise.all((['whatsapp', 'email', 'sms'] as const).map(async (channel) => {
      const sentTo = channel === 'email' ? reach.email : reach.phone;
      const connected = !!(await this.integrations.resolve(user.tenantId, KIND[channel]));
      const why = nobody ? 'No client on this delivery' : !connected ? 'Not connected yet' : !sentTo ? (channel === 'email' ? 'No email address' : 'No phone number') : channel === 'whatsapp' && !trip ? 'Only for a delivery' : null;
      return { channel, sentTo, why };
    }));
    return {
      customer: customer ? { id: customer.id, name: customer.name, refused } : trip?.tellsReceivers ? { id: null, name: trip.receiver ?? 'The receiver', refused: false } : null,
      preferred: customer && !refused ? customer.updatesBy : null, ways, ready: filled, trip: trip && this.card(trip),
      deliveries: id ? await this.db.query(
        `SELECT s.id, s.number, s.status FROM shipments s
          WHERE s.tenant_id = $1 AND s.customer_partner_id = $2 AND s.status NOT IN ('delivered','returned','cancelled') AND ($3::uuid[] IS NULL OR s.branch_id = ANY($3)) ORDER BY s.dispatched_at DESC NULLS LAST, s.created_at DESC LIMIT 30`,
        [user.tenantId, id, scope === 'all' ? null : scope]) : [],
    };
  }

  // ================================================================= sending

  async send(user: AuthUser, dto: SendMessageDto, scope: BranchScope) {
    const trip = dto.shipmentId ? await this.trip(user.tenantId, dto.shipmentId, scope) : null;
    // WhatsApp refuses line breaks, and an SMS is one line anyway.
    const text = dto.text.replace(/[ \t]+/g, ' ');
    const sent = dto.to === 'team' ? await this.toTeam(user, dto, trip, text) : await this.toCustomer(user, dto, trip, text, scope);
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'message.sent', entityType: trip ? 'shipment' : 'message', entityId: trip?.id ?? sent.id, details: { to: dto.to, names: sent.names.join(', ').slice(0, 300), channel: sent.channel } });
    return { sent: sent.names.length, names: sent.names, channel: sent.channel };
  }

  private async toTeam(user: AuthUser, dto: SendMessageDto, trip: Trip | null, text: string) {
    if (!dto.userIds?.length) throw MessageErrors.noOne();
    const people: { id: string; name: string }[] = await this.db.query(`SELECT id, full_name AS name FROM users WHERE tenant_id = $1 AND status = 'active' AND id = ANY($2::uuid[]) ORDER BY full_name`, [user.tenantId, dto.userIds]);
    if (people.length !== dto.userIds.length) throw MessageErrors.noColleague();
    for (const p of people) await this.notTwice(user.tenantId, p.id, text);
    return { ...(await this.put(user, people, text, trip && this.card(trip), trip?.id ?? null, dto.email)), names: people.map((p) => p.name), channel: 'app' as const };
  }

  private async put(user: AuthUser, people: { id: string; name: string }[], text: string, trip: TripCard | null, shipmentId: string | null, email?: boolean) {
    const [me] = await this.db.query(`SELECT full_name AS name FROM users WHERE id = $1 UNION ALL SELECT full_name FROM platform_admins WHERE id = $1`, [user.userId]);
    const rows = await this.db.getRepository(SentMessage).save(people.map((p) => ({ tenantId: user.tenantId, shipmentId, audience: 'team' as const, personId: p.id, name: p.name, channel: 'app' as const, sentTo: null, text, trip, status: 'sent' as const, problem: null, sentBy: user.userId })));
    for (const m of rows) await this.notices.tell(user.tenantId, [m.personId], { title: `${me?.name ?? 'A colleague'} wrote to you${trip ? ` about ${trip.vehicle ?? trip.number}` : ''}`, detail: text, href: `/messages/${m.id}`, email });
    return { id: rows[0].id };
  }

  private async toCustomer(user: AuthUser, dto: SendMessageDto, trip: Trip | null, text: string, scope: BranchScope) {
    const id = dto.customerId ?? trip?.customerId ?? null;
    if (!id && !trip) throw MessageErrors.noOne();
    const customer = id ? await this.customer(user.tenantId, id, scope, trip) : null;
    if (!customer && !trip!.tellsReceivers) throw MessageErrors.noClient();
    if (trip && customer && trip.customerId !== customer.id) throw MessageErrors.notTheirs();
    const name = customer?.name ?? trip!.receiver ?? 'there';
    if (customer?.updatesBy === 'none') throw MessageErrors.refused(name);
    if (!dto.channel) throw MessageErrors.noOne();
    const channel = dto.channel;
    if (channel === 'whatsapp' && !trip) throw MessageErrors.whatsappNeedsDelivery();
    const { phone, email } = this.reach(customer, trip);
    const to = channel === 'email' ? email : phone;
    if (!to) throw MessageErrors.notSent(channel === 'email' ? 'There is no email address for this person.' : 'There is no phone number for this person.');
    // Without a customer record the delivery stands in for the person.
    const personId = customer?.id ?? trip!.id;
    await this.notTwice(user.tenantId, personId, text);
    const link = trip ? await this.updates.address(user.tenantId, trip.id, customer ? 'client' : 'receiver') : null;
    const repo = this.db.getRepository(SentMessage);
    // Written down first: after a crash it says "sending", and nobody gets it twice.
    const row = await repo.save({ tenantId: user.tenantId, shipmentId: trip?.id ?? null, audience: 'customer' as const, personId, name, channel, sentTo: to, text, trip: null, status: 'sending' as const, problem: null, sentBy: user.userId });
    const r = await this.post(user.tenantId, channel, to, { customer: name, number: trip?.number, business: trip?.business ?? (await this.values(user.tenantId, null)).business, message: text, link }).catch((e: Error): SendResult => ({ sent: false, error: e.message }));
    const problem = r.sent ? null : (r.error ?? 'The service refused it.');
    await repo.update(row.id, { status: r.sent ? 'sent' : 'failed', problem: problem?.slice(0, 400) ?? null });
    if (problem) throw MessageErrors.notSent(problem);
    return { id: row.id, names: [name], channel };
  }

  private async post(tenantId: string, channel: UpdatesBy, to: string, v: { customer: string; number?: string; business?: string | null; message: string; link: string | null }): Promise<SendResult> {
    if (channel === 'whatsapp') return this.messaging.whatsapp(tenantId, to, [v.customer, v.number!, v.business ?? '', v.message.replace(/\s+/g, ' '), v.link!]);
    const words = await mail(this.db, tenantId, channel === 'email' ? 'message.customer' : 'sms.message', v);
    return channel === 'email' ? this.messaging.email(tenantId, to, words.subject, words.html) : this.messaging.sms(tenantId, to, words.html);
  }

  private async notTwice(tenantId: string, personId: string, text: string) {
    const [last] = await this.db.query(`SELECT 1 FROM sent_messages WHERE tenant_id = $1 AND person_id = $2 AND text = $3 AND status <> 'failed' AND created_at > now() - interval '1 minute'`, [tenantId, personId, text]);
    if (last) throw MessageErrors.justSent();
  }

  /** Whoever was written to may answer, whatever their rights: only to whoever wrote, about the same trip. */
  async reply(user: AuthUser, id: string, text: string) {
    const [m] = await this.db.query(`SELECT m.shipment_id AS "shipmentId", m.trip, u.id, u.full_name AS name FROM sent_messages m LEFT JOIN users u ON u.id = m.sent_by AND u.tenant_id = $1 AND u.status = 'active' WHERE m.tenant_id = $1 AND m.id = $2 AND m.audience = 'team' AND m.person_id = $3`, [user.tenantId, id, user.userId]);
    if (!m) throw MessageErrors.notFound();
    if (!m.id) throw MessageErrors.noColleague();
    await this.notTwice(user.tenantId, m.id, text);
    const sent = await this.put(user, [{ id: m.id, name: m.name }], text, m.trip, m.shipmentId);
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'message.sent', entityType: m.shipmentId ? 'shipment' : 'message', entityId: m.shipmentId ?? sent.id, details: { to: 'team', names: m.name, channel: 'app' } });
    return { sent: 1, names: [m.name] };
  }

  // ================================================================= reading

  /** For the colleague it was sent to, or whoever wrote it. Opening it notes that it was seen. */
  async open(user: AuthUser, id: string) {
    const [m] = await this.db.query(
      `SELECT m.id, m.text, m.trip, m.shipment_id AS "shipmentId", m.person_id AS "personId", m.name, m.created_at AS "at", m.seen_at AS "seenAt", coalesce(u.full_name, p.full_name, 'Somebody from Atlas') AS "sentBy"
         FROM sent_messages m LEFT JOIN users u ON u.id = m.sent_by AND u.tenant_id = $1 LEFT JOIN platform_admins p ON p.id = m.sent_by WHERE m.tenant_id = $1 AND m.id = $2 AND m.audience = 'team' AND $3 IN (m.person_id, m.sent_by)`,
      [user.tenantId, id, user.userId],
    );
    if (!m) throw MessageErrors.notFound();
    const mine = m.personId === user.userId;
    if (mine && !m.seenAt) await this.db.query(`UPDATE sent_messages SET seen_at = now() WHERE id = $1 AND seen_at IS NULL`, [id]);
    return { id: m.id, text: m.text, trip: m.trip, shipmentId: m.shipmentId, at: m.at, sentBy: m.sentBy, to: m.name, seenAt: m.seenAt, mine };
  }

  // ========================================================= ready messages

  /** Atlas's own, in the newest words, then what was added. `own`: this business (or the team) wrote it. */
  async ready(tenantId: string) {
    const rows = await this.db.getRepository(ReadyMessage).find({ where: [{ tenantId }, { tenantId: ATLAS }], order: { createdAt: 'ASC' } });
    const [mine, team] = [rows.filter((r) => r.tenantId === tenantId), rows.filter((r) => r.tenantId === ATLAS && tenantId !== ATLAS)];
    const row = (r: ReadyMessage) => ({ id: r.id as string | null, key: r.key, audience: r.audience, name: r.name, text: r.text, hidden: r.hidden });
    const atlas = [...READY.map((d) => { const t = team.find((r) => r.key === d.key); return t ? { ...row(t), id: null } : { ...d, id: null, hidden: false }; }), ...team.filter((r) => !r.key).map((r) => ({ ...row(r), id: null, key: `t:${r.id}`.slice(0, 30) }))];
    return [
      ...atlas.map((d) => { const r = mine.find((x) => x.key === d.key); return r ? { ...row(r), own: true, standard: { name: d.name, text: d.text } } : { ...d, own: false, standard: { name: d.name, text: d.text } }; }),
      ...mine.filter((r) => !r.key).map((r) => ({ ...row(r), own: true, standard: null })),
    ];
  }

  async readyScreen(tenantId: string) {
    const values = Object.fromEntries(READY_FIELDS.map((x) => [x.key, x.sample]));
    return { data: (await this.ready(tenantId)).map((r) => ({ ...r, sample: this.fillIn(r.text, values) })), fields: READY_FIELDS };
  }

  /** `which`: the id of one's own, or the key of one Atlas comes with (then these are the words over it). Null = a new one. */
  async saveReady(user: AuthUser, tenantId: string, which: string | null, dto: ReadyDto) {
    for (const f of used(dto.text)) if (!READY_FIELDS.some((x) => x.key === f)) throw MessageErrors.unknownField(f);
    const repo = this.db.getRepository(ReadyMessage);
    const now = which ? (await this.ready(tenantId)).find((r) => r.id === which || r.key === which) : null;
    if (which && !now) throw MessageErrors.notFound();
    const saved = await repo.save({ ...(now?.id && { id: now.id }), tenantId, key: now?.key ?? null, audience: now?.audience ?? dto.audience, name: dto.name, text: dto.text, hidden: dto.hidden ?? false, updatedBy: user.userId });
    await this.audit.record({ tenantId, actorUserId: user.userId, action: 'message.ready_saved', entityType: 'ready_message', entityId: saved.id, details: { name: dto.name } });
    return { id: saved.id };
  }

  /** One's own goes; one Atlas comes with gets its first words back. */
  async removeReady(user: AuthUser, tenantId: string, id: string) {
    const repo = this.db.getRepository(ReadyMessage);
    const row = await repo.findOneBy({ id, tenantId });
    if (!row) throw MessageErrors.notFound();
    await repo.delete({ id, tenantId });
    await this.audit.record({ tenantId, actorUserId: user.userId, action: 'message.ready_removed', entityType: 'ready_message', entityId: id, details: { name: row.name } });
    return { removed: true };
  }

  // ================================================================= helpers

  private fillIn = (text: string, values: Record<string, string | null | undefined>) => fill(text, values, (_, v) => v).replace(/ {2,}/g, ' ').trim();

  private async values(tenantId: string, t: Trip | null): Promise<Record<string, string | null | undefined>> {
    if (!t) {
      const [o] = await this.db.query(`SELECT trading_name AS business, contact_phone AS "businessPhone" FROM organisation_settings WHERE tenant_id = $1`, [tenantId]);
      // Without a delivery a sentence about "the vehicle" still has to read well.
      return { ...o, vehicle: 'the vehicle', number: 'the delivery' };
    }
    const arrives = t.arrivesAt && `about ${new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: t.timezone }).format(new Date(t.arrivesAt))}`;
    return { customer: t.customer ?? t.receiver, number: t.number, arrives, vehicle: t.vehicle ?? 'the vehicle', driver: t.driver?.split(' ')[0], destination: t.destination, business: t.business, businessPhone: t.businessPhone };
  }

  private card = ({ number, status, vehicle, driver, customer, destination, goods, arrivesAt, dueBy, position }: Trip): TripCard => ({ number, status, vehicle, driver, customer, destination, goods, arrivesAt, dueBy, position });

  /** The client's own number and email, never their customer's. */
  private reach = (c: Customer | null, t: Trip | null) => (c ? { phone: c.phone, email: c.email } : { phone: t?.receiverPhone ?? null, email: t?.receiverEmail ?? null });

  private async customer(tenantId: string, id: string, scope: BranchScope, trip: Trip | null): Promise<Customer> {
    const [c] = await this.db.query(`SELECT id, name, phone, email, updates_by AS "updatesBy", branch_id AS "branchId" FROM partners WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
    // Whoever may see the delivery may write to its customer, whichever branch looks after them.
    if (!c || (c.branchId && !inScope(scope, c.branchId) && trip?.customerId !== c.id)) throw MessageErrors.customer();
    return c;
  }

  private async trip(tenantId: string, id: string, scope: BranchScope): Promise<Trip> {
    const [t] = await this.db.query(
      `SELECT s.id, s.branch_id AS "branchId", s.number, s.status, coalesce(v.registration_number, s.truck_plate) AS vehicle, coalesce(d.full_name, s.truck_driver) AS driver, s.customer_partner_id AS "customerId", c.name AS customer,
              s.receiver_name AS receiver, s.receiver_phone AS "receiverPhone", s.receiver_email AS "receiverEmail", s.expected_delivery_to::text AS "dueBy",
              nullif(concat_ws(', ', s.destination_address->>'line1', s.destination_address->>'city'), '') AS destination, a.arrives_at AS "arrivesAt",
              coalesce((SELECT json_agg(x.description ORDER BY x.line_number) FROM shipment_lines x WHERE x.shipment_id = s.id AND x.tenant_id = $1), '[]') AS goods,
              (SELECT json_build_object('latitude', q.latitude::float, 'longitude', q.longitude::float, 'seenAt', q.seen_at) FROM vehicle_positions q WHERE q.tenant_id = $1 AND (q.shipment_id = s.id OR q.vehicle_id = s.vehicle_id) AND q.seen_at >= s.dispatched_at ORDER BY q.seen_at DESC LIMIT 1) AS position,
              o.trading_name AS business, o.contact_phone AS "businessPhone", o.timezone, ${TELLS_RECEIVERS} AS "tellsReceivers"
         FROM shipments s JOIN organisation_settings o ON o.tenant_id = s.tenant_id
         LEFT JOIN partners c ON c.id = s.customer_partner_id AND c.tenant_id = $1
         LEFT JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = $1 LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = $1
         LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.checked_at > now() - interval '20 minutes' AND s.status IN ('dispatched','in_transit')
        WHERE s.tenant_id = $1 AND s.id = $2`,
      [tenantId, id],
    );
    if (!t || !inScope(scope, t.branchId)) throw MessageErrors.shipment();
    return t;
  }
}
