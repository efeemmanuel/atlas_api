/**
 * PodService: delivery links, the receiver's one-time code, custody records and proof.
 *
 * Staff (signed in):
 *   issueLink      a link for the driver or the receiver of one shipment; any earlier open link
 *                  of the same role is closed. The token is returned once, only its hash is kept.
 *                  One of the business's own riders gets the address of their page (rider-page.service.ts), always the same one.
 *   proof          custody records, proof and loaded-vs-received differences
 *   correct        a correction is a new custody record linked to the one it corrects
 *
 * Link holders (no login):
 *   open           what the shipment carries and what's expected
 *   confirmLoading driver confirms loaded quantities (custody record)
 *   agree          the driver ticks that sharing their position is fine; without it none is taken
 *   position       where the driver's phone is, while the goods are on the road
 *   sendCode       the 4-digit code again, to the client (who passes it on) or, when they are told directly, to the receiver (5 wrong tries per delivery, whatever link; logged in dev when no SMS provider)
 *   failed         the driver was there but couldn't deliver: the reason, where they stood and a photo; the receiver is asked if they came
 *   receive        quantities per line (shortages need a reason) + proof as the business requires;
 *                  delivers the shipment and closes the link
 * confirmLoading, failed and receive may come later, from a phone that had no network (`ref`, `ago`): sent twice they count once, and a code
 * that turns out wrong then doesn't undo a delivery that happened. It counts as one without the code, which needs a photo and is told.
 */
import { linkColumns, linkHash } from '../../common/link-key';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes, timingSafeEqual } from 'crypto';
import { DataSource, EntityManager, IsNull, MoreThan, Repository } from 'typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { AuditService } from '../../common/audit/audit.service';
import { AlertsService } from '../alerts/alerts.service';
import { ChainService } from '../custody/chain.service';
import { MessagingService } from '../integrations/senders.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { kmBetween, round3 } from '../../common/numbers';
import { ownersOf } from '../access/holders';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import { FailedVisit, ReasonKind, Shipment, ShipmentLine, ShipmentStatus } from '../shipments/shipment.entity';
import { ShipmentErrors } from '../shipments/shipments.errors';
import { learnFromDoor } from '../shipments/places';
import { NEEDS_PHOTO, ShipmentsService, whenItWas } from '../shipments/shipments.service';
import { AnswerDto, ReportDto } from '../road/road.dto';
import { roadNews } from '../road/road-news';
import { RoadService } from '../road/road.service';
import { crewOf } from '../tracking/crew';
import { ON_ROAD, TrackingService } from '../tracking/tracking.service';
import { ConfirmLoadingDto, CorrectionDto, CouldNotDeliverDto, PodLineDto, PositionDto, ReceiveDto } from './dto/pod.dto';
import { CustodyKind, CustodyLine, CustodyRecord, DeliveryLink, LinkRole, RiderPage } from './pod.entity';
import { toCollect } from '../cash/collect';
import { asksCode, codeOf, proofOf } from './code';
import { toldTo } from '../delivery-updates/told-to';
import { PodErrors } from './pod.errors';
import { agree, assertAgreed, toAgree } from '../consent/consent';
import { mail, text } from '../templates/mail';

const S = ShipmentStatus;
const CODE_TRIES = 5;
const LOADING_OPEN = [S.ASSIGNED, S.READY, S.DISPATCHED];
const ENDED = [S.DELIVERED, S.RETURNED, S.CANCELLED];
const RECEIVING_OPEN = [S.DISPATCHED, S.IN_TRANSIT];

const sha256 = linkHash;

const WRONG_LATER = 'the code was typed without network and is wrong';
/** On their own page a rider agrees once, not for every delivery. */
const whoAgrees = (link: DeliveryLink) => ({ tenantId: link.tenantId, linkId: link.riderPageId ?? link.id });

/** A rider's page: always the same address, until somebody renews it. */
export async function riderPage(db: DataSource, tenantId: string, driverId: string): Promise<RiderPage> {
  const pages = db.getRepository(RiderPage);
  await pages.createQueryBuilder().insert().values({ tenantId, driverId, ...linkColumns() }).orIgnore().execute();
  const page = await pages.findOneByOrFail({ tenantId, driverId });
  return page.token ? page : newRiderPage(db, tenantId, driverId);
}
/** Another address. It forgets the phone, so the next one can say it is theirs. */
export async function newRiderPage(db: DataSource, tenantId: string, driverId: string): Promise<RiderPage> {
  const pages = db.getRepository(RiderPage);
  await pages.update({ tenantId, driverId }, { ...linkColumns(), phoneHash: null, phoneName: null, phoneSince: null, askHash: null, askName: null, askedAt: null });
  return pages.findOneByOrFail({ tenantId, driverId });
}

@Injectable()
export class PodService {
  private readonly logger = new Logger(PodService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(DeliveryLink) private readonly links: Repository<DeliveryLink>,
    @InjectRepository(CustodyRecord) private readonly custody: Repository<CustodyRecord>,
    private readonly shipments: ShipmentsService,
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly alerts: AlertsService,
    private readonly chain: ChainService,
    private readonly messaging: MessagingService,
    private readonly tracking: TrackingService,
    private readonly notices: NoticesService,
    private readonly road: RoadService,
    private readonly jobs: JobsService,
  ) {}

  // ================================================================== staff

  /** Returns the token once. Earlier open links of the same role for this shipment are closed. */
  async issueLink(user: AuthUser, shipmentId: string, role: LinkRole, scope: BranchScope = 'all', send?: 'email' | 'sms') {
    const shipment = await this.shipments.get(user.tenantId, shipmentId, scope);
    const open = role === LinkRole.DRIVER ? [...LOADING_OPEN, S.IN_TRANSIT] : RECEIVING_OPEN;
    if (!open.includes(shipment.status)) throw ShipmentErrors.invalidStatus(shipment.number, shipment.status, `given a ${role} link`);
    const ops = await this.settings.getOperational(user.tenantId), hours = ops.deliveryLinkHours;
    if (role === LinkRole.RECEIVER && toldTo(ops) === 'client') throw PodErrors.receiversNotTold();
    const page = role === LinkRole.DRIVER && shipment.driverId ? await riderPage(this.dataSource, user.tenantId, shipment.driverId) : null;
    const token = page ? `${page.token}.${shipmentId}` : randomBytes(32).toString('base64url');
    const link = await this.dataSource.transaction(async (manager) => {
      await manager.update(DeliveryLink, { tenantId: user.tenantId, shipmentId, role, usedAt: IsNull() }, { usedAt: new Date() });
      const old = page && (await manager.findOneBy(DeliveryLink, { tokenHash: sha256(token) }));
      return manager.save(
        manager.create(DeliveryLink, { ...old, tenantId: user.tenantId, shipmentId, role, tokenHash: sha256(token), riderPageId: page?.id ?? null, usedAt: null, expiresAt: new Date(Date.now() + hours * 3600_000), createdBy: user.userId }),
      );
    });
    await this.record(user.tenantId, user.userId, 'delivery_link.issued', shipmentId, { role, linkId: link.id });
    const base = this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001';
    const url = page ? `${base}/r/${page.token}` : `${base}/d/${token}`;
    return { linkId: link.id, role, token, url, expiresAt: link.expiresAt, sent: send && role === LinkRole.DRIVER ? await this.sendLink(shipment, url, send) : null };
  }

  /** To whoever carries it. A message that can't go out doesn't undo the link: the office can still copy it. */
  private async sendLink(s: Shipment, url: string, by: 'email' | 'sms'): Promise<boolean> {
    const [own] = s.driverId ? await this.dataSource.query('SELECT full_name AS name, phone, email FROM drivers WHERE id = $1 AND tenant_id = $2', [s.driverId, s.tenantId]) : [];
    const who = own ?? { name: s.truckDriver, phone: s.truckDriverPhone, email: s.truckDriverEmail };
    if (!who[by === 'email' ? 'email' : 'phone']) return false;
    const values = { driver: who.name, number: s.number, link: url };
    if (by === 'sms') return (await this.messaging.sms(s.tenantId, who.phone, await text(this.dataSource, s.tenantId, 'sms.driver_link', values))).sent;
    const m = await mail(this.dataSource, s.tenantId, 'driver.link', values);
    return (await this.messaging.email(s.tenantId, who.email, m.subject, m.html)).sent;
  }

  /** Custody records, proof and the loaded-vs-received difference per line. */
  async proof(tenantId: string, shipmentId: string, scope: BranchScope = 'all') {
    const shipment = await this.shipments.get(tenantId, shipmentId, scope);
    const records = await this.custody
      .createQueryBuilder('c')
      .addSelect(['c.signature', 'c.photo'])
      .where('c.tenant_id = :tenantId AND c.shipment_id = :shipmentId', { tenantId, shipmentId })
      .orderBy('c.recorded_at', 'ASC')
      .getMany();
    const visits = await this.dataSource.getRepository(FailedVisit).createQueryBuilder('v').addSelect('v.photo').where('v.tenant_id = :tenantId AND v.shipment_id = :shipmentId', { tenantId, shipmentId }).orderBy('v.at', 'ASC').getMany();
    const lines = shipment.lines.map((l) => {
      const difference = l.quantityLoaded != null && l.quantityDelivered != null ? round3(l.quantityDelivered - l.quantityLoaded) : null;
      return { lineId: l.id, lineNumber: l.lineNumber, description: l.description, loaded: l.quantityLoaded, received: l.quantityDelivered, difference };
    });
    return {
      shipmentId,
      number: shipment.number,
      status: shipment.status,
      hasShortage: lines.some((l) => (l.difference ?? 0) < 0),
      lines,
      custody: records,
      /** Times the goods came to the door and went away again. */
      visits,
    };
  }

  /** Corrections never change a record: they add a new one pointing at it. */
  async correct(user: AuthUser, shipmentId: string, recordId: string, dto: CorrectionDto, scope: BranchScope = 'all') {
    const shipment = await this.shipments.get(user.tenantId, shipmentId, scope);
    const original = await this.custody.findOne({ where: { id: recordId, tenantId: user.tenantId, shipmentId } });
    if (!original) throw PodErrors.recordNotFound();
    const lines = checkLineIds(shipment.lines, dto.lines);
    const saved = await this.dataSource.transaction(async (manager) => {
      const row = await manager.save(
        manager.create(CustodyRecord, { tenantId: user.tenantId, shipmentId, kind: CustodyKind.CORRECTION, actorType: 'user', actorId: user.userId, lines, correctsId: original.id, note: dto.note }),
      );
      await this.chain.append(manager, user.tenantId, 'custody_record', row);
      return row;
    });
    await this.record(user.tenantId, user.userId, 'custody.corrected', shipmentId, { recordId, correctionId: saved.id, note: dto.note });
    return saved;
  }

  // ============================================================ link holders

  /** What the link holder sees: the shipment, where it goes, what's on it. Nothing else. */
  async open(token: string) {
    return this.view(await this.findLink(this.links.manager, token));
  }

  async view(link: DeliveryLink) {
    const shipment = await this.shipments.get(link.tenantId, link.shipmentId);
    const ops = await this.settings.getOperational(link.tenantId);
    const organisation = await this.settings.getOrganisation(link.tenantId);
    return {
      role: link.role,
      expiresAt: link.expiresAt,
      shipment: {
        number: shipment.number,
        status: shipment.status,
        destinationAddress: shipment.destinationAddress,
        receiverName: shipment.receiverName,
        /** To call them from the road; gone once it is done. */
        receiverPhone: link.role === LinkRole.DRIVER && !ENDED.includes(shipment.status) ? shipment.receiverPhone : null,
        note: link.role === LinkRole.DRIVER ? shipment.note : null,
        expectedDeliveryFrom: shipment.expectedDeliveryFrom,
        expectedDeliveryTo: shipment.expectedDeliveryTo,
      },
      /** What the receiver said about being there. Only the rider needs it. */
      answer: link.role === LinkRole.DRIVER && !ENDED.includes(shipment.status) && shipment.customerAnswer
        ? { is: shipment.customerAnswer, person: shipment.customerPerson, phone: shipment.customerPersonPhone, note: shipment.customerNote, day: shipment.customerDay, before: shipment.customerBefore } : null,
      lines: shipment.lines.map((l) => ({ lineId: l.id, lineNumber: l.lineNumber, product: l.description, planned: l.quantityPlanned, loaded: l.quantityLoaded })),
      /** Whoever has this link said already that they took the goods: at the door nobody asks them again. */
      checked: link.role === LinkRole.DRIVER && await this.custody.existsBy({ ...this.base(link, shipment), kind: CustodyKind.LOADING_CONFIRMED }),
      proof: { required: proofOf(ops) !== 'none', method: proofOf(ops), photo: link.role === LinkRole.DRIVER && !!ops.photoAlways },
      /** Only for a rider from outside, on the road: did they say that this one is next? */
      going: link.role === LinkRole.DRIVER && !shipment.driverId && !shipment.followedBy && ON_ROAD.includes(shipment.status) ? !!shipment.goingThereAt && shipment.goingThereAt >= shipment.dispatchedAt! : null,
      /** Who has the code and can be sent it again: the client, or the receiver. */
      codeWith: toldTo(ops),
      /** Too many wrong codes: only a photo and the place finish it now. */
      codeLocked: asksCode(proofOf(ops)) && (await this.wrongTries(this.links.manager, link)) >= CODE_TRIES,
      /** What to choose from when it can't be delivered. */
      failures: link.role === LinkRole.DRIVER ? (await this.shipments.listReasons(link.tenantId, ReasonKind.FAILURE)).filter((r) => r.isActive).map((r) => ({ id: r.id, name: r.name, photo: NEEDS_PHOTO.includes(r.name) })) : [],
      /** What the receiver still has to pay here. */
      timezone: organisation.timezone,
      collect: toCollect(shipment) ? { amount: toCollect(shipment), currency: organisation.currency } : null,
      business: organisation.tradingName,
      logoUrl: organisation.logoUrl,
      brandColor: organisation.brandColor,
      /** Whom to call, and the country for its emergency number. */
      office: { phone: organisation.contactPhone, country: organisation.country },
      /** Atlas wants to know why the vehicle stopped, or left the planned road. */
      ask: link.role === LinkRole.DRIVER ? await this.road.ask(link.tenantId, shipment.id) : null,
      /** What the driver still has to agree to before sharing a position. */
      consent: link.role === LinkRole.DRIVER ? await toAgree(this.dataSource, whoAgrees(link), 'location') : null,
    };
  }

  /** Sent before, and only the answer got lost on the way? Then say it again instead of doing it twice. */
  private async once<R>(token: string, ref: string | undefined, before: (link: DeliveryLink) => Promise<R | null>, go: () => Promise<R>): Promise<R> {
    const seen = async () => {
      const link = ref ? await this.links.findOneBy({ tokenHash: sha256(token) }) : null;
      return link && before(link);
    };
    const was = await seen();
    if (was) return was;
    try {
      return await go();
    } catch (e) {
      const now = await seen(); // the two arrived together
      if (now) return now;
      throw e;
    }
  }
  private recordOf = (link: DeliveryLink, ref: string, kind: CustodyKind) => this.custody.findOneBy({ tenantId: link.tenantId, shipmentId: link.shipmentId, ref, kind });

  confirmLoading(token: string, dto: ConfirmLoadingDto): Promise<{ confirmed: true; lines: CustodyLine[] }> {
    return this.once(token, dto.ref, async (link) => {
      const r = await this.recordOf(link, dto.ref!, CustodyKind.LOADING_CONFIRMED);
      return r && { confirmed: true as const, lines: r.lines };
    }, () => this.loadingNow(token, dto));
  }
  private async loadingNow(token: string, dto: ConfirmLoadingDto) {
    const { link, shipment, lines } = await this.dataSource.transaction(async (manager) => {
      const link = await this.findLink(manager, token, true);
      if (link.role !== LinkRole.DRIVER) throw PodErrors.receiverLinkOnly();
      const shipment = await this.lockShipment(manager, link);
      if (!LOADING_OPEN.includes(shipment.status)) throw PodErrors.wrongStage(shipment.status);
      const rows = await manager.find(ShipmentLine, { where: { tenantId: link.tenantId, shipmentId: shipment.id }, order: { lineNumber: 'ASC' } });
      const given = new Map((dto.lines ?? []).map((l) => [l.lineId, l]));
      for (const id of given.keys()) if (!rows.some((r) => r.id === id)) throw PodErrors.unknownLine(id);
      const lines: CustodyLine[] = rows.map((r) => ({
        shipmentLineId: r.id,
        quantity: given.get(r.id)?.quantity ?? r.quantityLoaded ?? r.quantityPlanned,
        reason: given.get(r.id)?.reason ?? null,
      }));
      const record = await manager.save(manager.create(CustodyRecord, { ...this.base(link, shipment), kind: CustodyKind.LOADING_CONFIRMED, lines, ref: dto.ref ?? null, happenedAt: dto.ago ? new Date(Date.now() - dto.ago * 1000) : null, note: dto.note ?? null, latitude: dto.latitude ?? null, longitude: dto.longitude ?? null }));
      await this.chain.append(manager, link.tenantId, 'custody_record', record);
      return { link, shipment, lines };
    });
    await this.record(link.tenantId, null, 'custody.loading_confirmed', shipment.id, { linkId: link.id, lines });
    return { confirmed: true as const, lines };
  }

  async agree(token: string, version: number) {
    const link = await this.findLink(this.links.manager, token);
    if (link.role !== LinkRole.DRIVER) throw PodErrors.driverOnly();
    const [who] = await this.dataSource.query(`SELECT coalesce(d.full_name, s.truck_driver) AS name FROM shipments s LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = s.tenant_id WHERE s.id = $1 AND s.tenant_id = $2`, [link.shipmentId, link.tenantId]);
    await agree(this.dataSource, { ...whoAgrees(link), name: who?.name ?? 'The rider' }, 'location', version);
    return { agreed: true };
  }

  async position(token: string, dto: PositionDto) {
    const manager = this.links.manager;
    const link = await this.findLink(manager, token);
    if (link.role !== LinkRole.DRIVER) throw PodErrors.driverOnly();
    const shipment = await manager.findOneBy(Shipment, { id: link.shipmentId, tenantId: link.tenantId });
    if (!shipment) throw PodErrors.linkInvalid();
    if (!ON_ROAD.includes(shipment.status)) throw PodErrors.wrongStage(shipment.status);
    await assertAgreed(manager, whoAgrees(link), 'location');
    await this.tracking.record(manager, shipment, dto);
    // A long trip mustn't outlive its link: while the driver uses it on the road, it stays open.
    const hours = (await this.settings.getOperational(link.tenantId)).deliveryLinkHours;
    if (link.expiresAt.getTime() - Date.now() < (hours * 3600_000) / 2) await manager.update(DeliveryLink, { id: link.id }, { expiresAt: new Date(Date.now() + hours * 3600_000) });
    return { saved: true, ask: await this.road.ask(link.tenantId, shipment.id) };
  }

  /** A rider from outside carries goods of others too: only they know when this one is next. One at a time. */
  async goingThere(token: string, going: boolean) {
    const link = await this.findLink(this.links.manager, token);
    if (link.role !== LinkRole.DRIVER) throw PodErrors.driverOnly();
    await this.dataSource.transaction(async (m) => {
      const s = await this.lockShipment(m, link);
      if (s.driverId || s.followedBy || !ON_ROAD.includes(s.status)) throw PodErrors.wrongStage(s.status);
      const trip = `tenant_id = $1 AND driver_id IS NULL AND status IN ('dispatched','in_transit') AND (id = $2 OR ${crewOf('shipments')} = $3)`;
      const crew = s.vehicleId ?? (s.truckDriverPhone || s.id);
      await m.query(`UPDATE shipments SET going_there_at = CASE WHEN id = $2 AND $4 THEN now() END WHERE ${trip}`, [s.tenantId, s.id, crew, going]);
      // The order changed: what was worked out before doesn't count any more.
      await m.query(`DELETE FROM shipment_arrivals WHERE shipment_id IN (SELECT id FROM shipments WHERE ${trip})`, [s.tenantId, s.id, crew]);
    });
    return { going };
  }

  /** The driver says why they stopped or took another road. */
  async answer(token: string, id: string, dto: AnswerDto) {
    const link = await this.findLink(this.links.manager, token);
    if (link.role !== LinkRole.DRIVER) throw PodErrors.driverOnly();
    return this.road.answer(link.tenantId, link.shipmentId, id, dto);
  }

  /** SOS, or something about the road. Needs no consent to share a position: whoever presses it sends this one place on purpose. */
  async report(token: string, dto: ReportDto) {
    const link = await this.findLink(this.links.manager, token);
    if (link.role !== LinkRole.DRIVER) throw PodErrors.driverOnly();
    return this.road.report(await this.shipments.get(link.tenantId, link.shipmentId), dto);
  }

  /** The code again, the same one their page shows: to the client, or by SMS to the receiver when the business tells receivers itself. In dev, when it couldn't be sent, it is logged. */
  async sendCode(token: string) {
    const link = await this.findLink(this.links.manager, token);
    const shipment = await this.shipments.get(link.tenantId, link.shipmentId);
    if (!RECEIVING_OPEN.includes(shipment.status)) throw PodErrors.wrongStage(shipment.status);
    if ((await this.wrongTries(this.links.manager, link)) >= CODE_TRIES) throw PodErrors.codeAttemptsExceeded();
    const code = codeOf(this.config, shipment.id);
    if (toldTo(await this.settings.getOperational(link.tenantId)) === 'client') {
      const sent = await this.toClient(shipment, 'code', { number: shipment.number, code });
      if (!sent && this.config.get('NODE_ENV') !== 'production') this.logger.warn(`[DEV ONLY] Delivery code for ${shipment.number}, to the client: ${code}`);
      return { sent, to: 'the client', who: 'client' as const };
    }
    const to = shipment.receiverPhone;
    if (!to) throw PodErrors.noReceiverPhone();
    const r = await this.messaging.sms(link.tenantId, to, await text(this.dataSource, link.tenantId, 'sms.code', { number: shipment.number, code }));
    if (!r.sent && this.config.get('NODE_ENV') !== 'production') this.logger.warn(`[DEV ONLY] Delivery code for ${shipment.number} to ${to}: ${code}`);
    return { sent: r.sent, to: maskPhone(to), who: 'receiver' as const };
  }

  /** By email and by SMS, whatever they have: somebody stands at the door. False when neither went. */
  private async toClient(s: Shipment, what: 'code' | 'no_code', values: Record<string, string>) {
    const [c] = s.customerPartnerId ? await this.dataSource.query('SELECT name, phone, email FROM partners WHERE id = $1 AND tenant_id = $2', [s.customerPartnerId, s.tenantId]) : [];
    if (!c) throw PodErrors.noClient();
    const all = { ...values, customer: c.name }, quiet = () => ({ sent: false });
    const sent = await Promise.all([
      c.email && mail(this.dataSource, s.tenantId, `client.${what}`, all).then((m) => this.messaging.email(s.tenantId, c.email, m.subject, m.html)).catch(quiet),
      c.phone && text(this.dataSource, s.tenantId, `sms.client_${what}`, all).then((t) => this.messaging.sms(s.tenantId, c.phone, t)).catch(quiet),
    ]);
    return sent.some((r) => r?.sent);
  }

  /** Wrong codes for this delivery through all its links, old ones too: a new link gives no new tries. */
  private async wrongTries(manager: EntityManager, link: DeliveryLink): Promise<number> {
    return (await manager.sum(DeliveryLink, 'codeAttempts', { tenantId: link.tenantId, shipmentId: link.shipmentId })) ?? 0;
  }

  /** Five wrong codes: the owners hear it now, not only when it is delivered. */
  async codeLocked(tenantId: string, shipmentId: string): Promise<void> {
    const { number } = await this.shipments.get(tenantId, shipmentId);
    await this.notices.tell(tenantId, await ownersOf(this.dataSource, tenantId), { title: `${number}: ${CODE_TRIES} wrong codes`, detail: 'The code no longer works for this delivery. The rider can finish it only with a photo and the place, or the office can. Call the client to hear if the goods really arrived.', href: `/shipments/${shipmentId}`, email: true });
  }

  /** Nobody there, refused, a wrong address. The place is sent on purpose by this press, like an SOS, so it needs no consent to share a position. */
  failed(token: string, dto: CouldNotDeliverDto): Promise<{ failed: true; number: string }> {
    return this.once(token, dto.ref, async (link) => {
      const seen = await this.dataSource.getRepository(FailedVisit).existsBy({ tenantId: link.tenantId, shipmentId: link.shipmentId, ref: dto.ref! });
      return seen ? { failed: true as const, number: (await this.shipments.get(link.tenantId, link.shipmentId)).number } : null;
    }, () => this.failedNow(token, dto));
  }
  private async failedNow(token: string, dto: CouldNotDeliverDto) {
    const link = await this.findLink(this.links.manager, token);
    if (link.role !== LinkRole.DRIVER) throw PodErrors.driverOnly();
    if (!dto.photo && (await this.shipments.listReasons(link.tenantId, ReasonKind.FAILURE)).some((r) => r.id === dto.reasonId && NEEDS_PHOTO.includes(r.name))) throw PodErrors.photoOfPlace();
    const s = await this.shipments.fail({ tenantId: link.tenantId, userId: null as unknown as string, email: '' }, link.shipmentId, dto.reasonId, dto.note || undefined, 'all', { via: link.id, photo: dto.photo, latitude: dto.latitude, longitude: dto.longitude, ref: dto.ref, ago: dto.ago });
    return { failed: true as const, number: s.number };
  }

  /** A delivery was closed without the code: the client (or the receiver) and the owners hear it, so a wrong one comes out. */
  async deliveredWithoutCode(tenantId: string, shipmentId: string, by: string | null, reason: string): Promise<void> {
    const shipment = await this.shipments.get(tenantId, shipmentId);
    const [who] = await this.dataSource.query(`SELECT o.contact_phone AS phone, (SELECT full_name FROM users WHERE id = $2::uuid) AS by FROM organisation_settings o WHERE o.tenant_id = $1`, [tenantId, by]);
    await this.notices.tell(tenantId, (await ownersOf(this.dataSource, tenantId)).filter((x) => x !== by), { title: `${shipment.number} was delivered without the code`, detail: by ? `By ${who?.by ?? 'somebody from Atlas'}: ${reason}` : `The rider took a photo. ${reason}`, href: `/shipments/${shipmentId}`, email: true });
    const values = { number: shipment.number, call: who?.phone ?? 'us' };
    if (toldTo(await this.settings.getOperational(tenantId)) === 'client') return void (shipment.customerPartnerId && (await this.toClient(shipment, 'no_code', values)));
    if (shipment.receiverPhone) await this.messaging.sms(tenantId, shipment.receiverPhone, await text(this.dataSource, tenantId, 'sms.no_code', values));
  }

  /** The receiver's confirmation: quantities, proof, and the shipment is delivered. */
  receive(token: string, dto: ReceiveDto): Promise<{ delivered: true; number: string; proof: string; shortages: number }> {
    return this.once(token, dto.ref, async (link) => {
      const r = await this.recordOf(link, dto.ref!, CustodyKind.DELIVERED);
      return r && { delivered: true as const, number: (await this.shipments.get(link.tenantId, link.shipmentId)).number, proof: r.proofMethod ?? 'none', shortages: r.lines.filter((l) => l.reason).length };
    }, () => this.receiveNow(token, dto));
  }
  private async receiveNow(token: string, dto: ReceiveDto) {
    const ops0 = await this.linkSettings(token);
    let wrongCode: Error | null = null, locked = null as Shipment | null;
    const result = await this.dataSource.transaction(async (manager) => {
      const link = await this.findLink(manager, token, true);
      const shipment = await this.lockShipment(manager, link);
      if (!RECEIVING_OPEN.includes(shipment.status)) throw PodErrors.wrongStage(shipment.status);
      const rows = await manager.find(ShipmentLine, { where: { tenantId: link.tenantId, shipmentId: shipment.id }, order: { lineNumber: 'ASC' } });

      // Quantities: default is everything loaded; less than loaded needs a reason.
      const given = new Map((dto.lines ?? []).map((l) => [l.lineId, l]));
      for (const id of given.keys()) if (!rows.some((r) => r.id === id)) throw PodErrors.unknownLine(id);
      const lines: CustodyLine[] = rows.map((r) => {
        const loaded = r.quantityLoaded ?? 0;
        const g = given.get(r.id);
        const quantity = g?.quantity ?? loaded;
        if (quantity > loaded) throw PodErrors.receivedExceedsLoaded(r.lineNumber, quantity, loaded);
        if (quantity < loaded && !g?.reason) throw PodErrors.shortageReasonRequired(r.lineNumber, quantity, loaded);
        return { shipmentLineId: r.id, quantity, reason: g?.reason ?? null };
      });

      // Proof, as the business requires.
      const asked = proofOf(ops0), photo = asksCode(asked) && !!dto.noCode;
      let method: string = photo ? 'photo' : asked;
      if (photo && !dto.photo) throw PodErrors.photoRequired();
      // What waited on a phone without network was done before anybody could ask for it.
      if (ops0.photoAlways && link.role === LinkRole.DRIVER && !dto.photo && !dto.ago) throw PodErrors.photoAlways();
      const tries = asksCode(asked) ? await this.wrongTries(manager, link) : 0; // the delivery is locked, so two guesses at once are counted one after the other
      // An answer that waited without network can't go back for its place any more.
      if (photo && tries >= CODE_TRIES && dto.latitude == null && !dto.ago) throw PodErrors.positionRequired();
      if (asked === 'signature' || asked === 'both') {
        if (!dto.receiverName || !dto.signature) throw PodErrors.signatureRequired();
      }
      if (asksCode(asked) && !photo) {
        const problem = checkCode(tries, codeOf(this.config, shipment.id), dto.code);
        if (problem && dto.ago && dto.code && dto.photo) {
          // Said without network, so nobody could check it then. The goods are gone: it is written down as it is, and told.
          method = 'wrong_code';
        } else if (problem) {
          if (problem.countsAsTry) {
            // Nothing is delivered, but the try counts: this transaction is kept, with only this in it.
            await manager.increment(DeliveryLink, { id: link.id }, 'codeAttempts', 1);
            if (tries + 1 >= CODE_TRIES) locked = shipment;
            if (locked) await this.jobs.add('pod.code_locked', { tenantId: link.tenantId, shipmentId: shipment.id }, { tenantId: link.tenantId, manager });
            wrongCode = problem.error;
            return null;
          }
          throw problem.error;
        }
      }

      const at = whenItWas(shipment, dto.ago);
      const without = method === 'wrong_code' ? WRONG_LATER : photo ? dto.noCode : undefined;
      const actor: AuthUser = { tenantId: link.tenantId, userId: null as unknown as string, email: '' };
      await this.shipments.deliverIn(manager, actor, shipment, lines.map((l) => ({ lineId: l.shipmentLineId, quantity: l.quantity })), { requireDelayReason: false, via: link.id, paid: dto.paid, at, ...(without && { note: `Without the code: ${without}` }) });
      // Where the rider stood. Not said: where the phone was a moment ago, when it shares its position (never for an answer that waited without network).
      const [seen] = dto.latitude != null || dto.ago || link.role !== LinkRole.DRIVER ? [] : await manager.query(`SELECT latitude::float8 AS latitude, longitude::float8 AS longitude FROM vehicle_positions WHERE shipment_id = $1 AND tenant_id = $2 AND source = 'driver' AND seen_at > now() - interval '3 minutes' AND coalesce(accuracy_m, 0) <= 100`, [shipment.id, link.tenantId]);
      const place = { latitude: dto.latitude ?? (seen?.latitude as number | undefined), longitude: dto.longitude ?? (seen?.longitude as number | undefined) };
      const delivered = await manager.save(
        manager.create(CustodyRecord, {
          ...this.base(link, shipment),
          kind: CustodyKind.DELIVERED,
          lines,
          receiverName: dto.receiverName ?? null,
          proofMethod: method,
          signature: dto.signature ?? null,
          photo: dto.photo ?? null,
          ref: dto.ref ?? null,
          happenedAt: at ?? null,
          note: [without && `No code: ${without}`, dto.note].filter(Boolean).join('. ') || null,
          latitude: (without ? place.latitude : dto.latitude) ?? null,
          longitude: (without ? place.longitude : dto.longitude) ?? null,
        }),
      );
      await this.chain.append(manager, link.tenantId, 'custody_record', delivered);
      if (without && link.role === LinkRole.DRIVER) await roadNews(manager, shipment, 'no_code', `${shipment.number}: ${without}. ${farFrom(place, shipment.destinationAddress)}`, place);
      // The rider's phone was at the door, so this is the place. Not without the code, and not from the receiver's own phone, which can be anywhere.
      if (!without && link.role === LinkRole.DRIVER) {
        await learnFromDoor(manager, link.tenantId, shipment.destinationAddress, place.latitude, place.longitude);
      }
      // The delivery is done: close every open link for this shipment.
      await manager.update(DeliveryLink, { tenantId: link.tenantId, shipmentId: shipment.id, usedAt: IsNull() }, { usedAt: new Date() });
      const shortLines = rows.map((r, i) => ({ lineNumber: r.lineNumber, loaded: r.quantityLoaded ?? 0, received: lines[i].quantity, reason: lines[i].reason }));
      return { link, shipment, lines, method, without, shortLines };
    });

    if (!result) {
      if (locked) await this.record(locked.tenantId, null, 'delivery_code.locked', locked.id);
      throw wrongCode!;
    }
    if (result.without) await this.jobs.add('pod.no_code', { tenantId: result.link.tenantId, shipmentId: result.shipment.id, by: null, reason: result.without }, { tenantId: result.link.tenantId });
    const shortages = result.lines.filter((l) => l.reason);
    await this.alerts.raiseShortage(result.link.tenantId, { shipmentId: result.shipment.id, number: result.shipment.number, branchId: result.shipment.branchId }, result.shortLines);
    await this.record(result.link.tenantId, null, 'shipment.delivered_with_proof', result.shipment.id, { linkId: result.link.id, method: result.method, shortages: shortages.length });
    return { delivered: true as const, number: result.shipment.number, proof: result.method, shortages: shortages.length };
  }

  // ================================================================ helpers

  /** Wrong, expired and used links all get the same answer. */
  private async findLink(manager: EntityManager, token: string, lock = false) {
    const [page, shipmentId] = (token ?? '').split('.');
    if (shipmentId) await this.fromPage(manager, page, shipmentId, token);
    const link = await manager.findOne(DeliveryLink, {
      where: { tokenHash: sha256(token ?? ''), usedAt: IsNull(), expiresAt: MoreThan(new Date()) },
      ...(lock && { lock: { mode: 'pessimistic_write' as const } }),
    });
    if (!link) throw PodErrors.linkInvalid();
    return link;
  }

  /** A delivery on a rider's page has a link of its own from the first time it is used, for as long as it is theirs and not finished. */
  private async fromPage(manager: EntityManager, page: string, shipmentId: string, token: string) {
    const [x] = await manager.query(
      `SELECT p.id, p.tenant_id AS "tenantId", s.status FROM rider_pages p JOIN shipments s ON s.tenant_id = p.tenant_id AND s.driver_id = p.driver_id AND s.id::text = $2 WHERE p.token_hash = $1`, [linkHash(page), shipmentId]);
    if (!x) throw PodErrors.linkInvalid();
    if (ENDED.includes(x.status)) return;
    const hours = (await this.settings.getOperational(x.tenantId)).deliveryLinkHours;
    // Closed by the office making another link, and opened again. The wrong codes typed before still count.
    // The delivery is locked and looked at again: when the same answer comes twice at once, the second must not open what the first just closed.
    await manager.query(
      `INSERT INTO delivery_links (tenant_id, shipment_id, role, token_hash, rider_page_id, expires_at)
       SELECT $1::uuid, id, 'driver', $3, $4::uuid, now() + $5 * interval '1 hour' FROM shipments WHERE id = $2 AND tenant_id = $1 AND NOT status::text = ANY($6) FOR UPDATE
       ON CONFLICT (token_hash) DO UPDATE SET expires_at = excluded.expires_at, used_at = NULL
        WHERE delivery_links.used_at IS NOT NULL OR delivery_links.expires_at < now() + $5 * interval '30 minutes'`, [x.tenantId, shipmentId, sha256(token), x.id, hours, ENDED]);
  }

  private async linkSettings(token: string) {
    const link = await this.findLink(this.links.manager, token);
    return this.settings.getOperational(link.tenantId);
  }

  private async lockShipment(manager: EntityManager, link: DeliveryLink) {
    const s = await manager.findOne(Shipment, { where: { id: link.shipmentId, tenantId: link.tenantId }, lock: { mode: 'pessimistic_write' } });
    if (!s) throw PodErrors.linkInvalid();
    return s;
  }

  private base(link: DeliveryLink, shipment: Shipment) {
    return { tenantId: link.tenantId, shipmentId: shipment.id, actorType: 'delivery_link', actorId: link.id };
  }

  private record(tenantId: string, actorUserId: string | null, action: string, shipmentId: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId, actorUserId, action, entityType: 'shipment', entityId: shipmentId, details });
  }
}

/** null = the code is right. countsAsTry = a wrong guess that uses up one of the 5 tries. */
function checkCode(tries: number, right: string, code?: string): { error: Error; countsAsTry: boolean } | null {
  if (!code) return { error: PodErrors.codeRequired(), countsAsTry: false };
  if (tries >= CODE_TRIES) return { error: PodErrors.codeAttemptsExceeded(), countsAsTry: false };
  if (code.length === right.length && timingSafeEqual(Buffer.from(code), Buffer.from(right))) return null;
  const left = CODE_TRIES - tries - 1;
  return { error: left > 0 ? PodErrors.codeInvalid(left) : PodErrors.codeAttemptsExceeded(), countsAsTry: true };
}

function checkLineIds(lines: { id: string }[], given: PodLineDto[]): CustodyLine[] {
  return given.map((g) => {
    if (!lines.some((l) => l.id === g.lineId)) throw PodErrors.unknownLine(g.lineId);
    return { shipmentLineId: g.lineId, quantity: g.quantity, reason: g.reason ?? null };
  });
}

function maskPhone(phone: string) {
  return phone.length > 6 ? `${phone.slice(0, 4)}****${phone.slice(-3)}` : '****';
}

/** Said to the office about a delivery without its code. A distance, never an accusation. */
function farFrom(at: { latitude?: number; longitude?: number }, to: Shipment['destinationAddress']): string {
  if (at.latitude == null || at.longitude == null) return "The phone didn't say where it was.";
  if (to?.latitude == null || to.longitude == null) return 'The place is kept; the address is not on the map to compare.';
  const m = Math.round(kmBetween(at.latitude, at.longitude, Number(to.latitude), Number(to.longitude)) * 1000);
  return `The rider was ${m < 1000 ? `${m} m` : `${Math.round(m / 100) / 10} km`} from the address.`;
}
