/**
 * PodService: delivery links, the receiver's one-time code, custody records and proof.
 *
 * Staff (signed in):
 *   issueLink      a link for the driver or the receiver of one shipment; any earlier open link
 *                  of the same role is closed. The token is returned once, only its hash is kept.
 *   proof          custody records, proof and loaded-vs-received differences
 *   correct        a correction is a new custody record linked to the one it corrects
 *
 * Link holders (no login):
 *   open           what the shipment carries and what's expected
 *   confirmLoading driver confirms loaded quantities (custody record)
 *   agree          the driver ticks that sharing their position is fine; without it none is taken
 *   position       where the driver's phone is, while the goods are on the road
 *   sendCode       a 6-digit code for the receiver by SMS (15 minutes, 5 tries; logged in dev when no SMS provider)
 *   receive        quantities per line (shortages need a reason) + proof as the business requires;
 *                  delivers the shipment and closes the link
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import { DataSource, EntityManager, In, IsNull, MoreThan, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AlertsService } from '../alerts/alerts.service';
import { ChainService } from '../custody/chain.service';
import { MessagingService } from '../integrations/senders.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { round3 } from '../inventory/stock.service';
import { Product } from '../products/entities/product.entity';
import { ownersOf } from '../access/holders';
import { NoticesService } from '../notices/notices.service';
import { PhonesService } from '../partners/phones.service';
import { OperationalSettings } from '../settings/entities/organisation-settings.entity';
import { SettingsService } from '../settings/settings.service';
import { Shipment, ShipmentLine, ShipmentSource, ShipmentStatus } from '../shipments/shipment.entity';
import { ShipmentErrors } from '../shipments/shipments.errors';
import { ShipmentsService } from '../shipments/shipments.service';
import { AnswerDto, ReportDto } from '../road/road.dto';
import { RoadService } from '../road/road.service';
import { openSeal, openTheSeal } from '../trips/leave';
import { ON_ROAD, TrackingService } from '../tracking/tracking.service';
import { ConfirmLoadingDto, CorrectionDto, PodLineDto, PositionDto, ReceiveDto } from './dto/pod.dto';
import { CustodyKind, CustodyLine, CustodyRecord, DeliveryLink, LinkRole } from './pod.entity';
import { toCollect } from '../cash/collect';
import { PodErrors } from './pod.errors';
import { agree, assertAgreed, toAgree } from '../consent/consent';
import { mail, text } from '../templates/mail';

const S = ShipmentStatus;
const CODE_MINUTES = 15;
const CODE_TRIES = 5;
const LOADING_OPEN = [S.ASSIGNED, S.READY, S.DISPATCHED];
const RECEIVING_OPEN = [S.DISPATCHED, S.IN_TRANSIT];

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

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
    private readonly phones: PhonesService,
    private readonly notices: NoticesService,
    private readonly road: RoadService,
  ) {}

  // ================================================================== staff

  /** Returns the token once. Earlier open links of the same role for this shipment are closed. */
  async issueLink(user: AuthUser, shipmentId: string, role: LinkRole, scope: BranchScope = 'all', send?: 'email' | 'sms') {
    const shipment = await this.shipments.get(user.tenantId, shipmentId, scope);
    const open = role === LinkRole.DRIVER ? [...LOADING_OPEN, S.IN_TRANSIT] : RECEIVING_OPEN;
    if (!open.includes(shipment.status)) throw ShipmentErrors.invalidStatus(shipment.number, shipment.status, `given a ${role} link`);
    const hours = (await this.settings.getOperational(user.tenantId)).deliveryLinkHours;
    const token = randomBytes(32).toString('base64url');
    const link = await this.dataSource.transaction(async (manager) => {
      await manager.update(DeliveryLink, { tenantId: user.tenantId, shipmentId, role, usedAt: IsNull() }, { usedAt: new Date() });
      return manager.save(
        manager.create(DeliveryLink, { tenantId: user.tenantId, shipmentId, role, tokenHash: sha256(token), expiresAt: new Date(Date.now() + hours * 3600_000), createdBy: user.userId }),
      );
    });
    await this.record(user.tenantId, user.userId, 'delivery_link.issued', shipmentId, { role, linkId: link.id });
    const base = this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001';
    const url = `${base}/d/${token}`;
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
      .addSelect('c.signature')
      .where('c.tenant_id = :tenantId AND c.shipment_id = :shipmentId', { tenantId, shipmentId })
      .orderBy('c.recorded_at', 'ASC')
      .getMany();
    const lines = shipment.lines.map((l) => {
      const difference = l.quantityLoaded != null && l.quantityDelivered != null ? round3(l.quantityDelivered - l.quantityLoaded) : null;
      return { lineId: l.id, lineNumber: l.lineNumber, productId: l.productId, description: l.description, loaded: l.quantityLoaded, received: l.quantityDelivered, difference };
    });
    return {
      shipmentId,
      number: shipment.number,
      status: shipment.status,
      hasShortage: lines.some((l) => (l.difference ?? 0) < 0),
      lines,
      custody: records,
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
    const link = await this.findLink(this.links.manager, token);
    const shipment = await this.shipments.get(link.tenantId, link.shipmentId);
    const products = await this.dataSource.getRepository(Product).find({ where: { tenantId: link.tenantId, id: In(shipment.lines.flatMap((l) => l.productId ?? [])) } });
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
        expectedDeliveryFrom: shipment.expectedDeliveryFrom,
        expectedDeliveryTo: shipment.expectedDeliveryTo,
      },
      lines: shipment.lines.map((l) => {
        const p = products.find((x) => x.id === l.productId);
        return { lineId: l.id, lineNumber: l.lineNumber, product: p?.name ?? l.description, sku: p?.sku, unit: p?.unitCode, planned: l.quantityPlanned, loaded: l.quantityLoaded };
      }),
      proof: { required: proofOf(ops, shipment) !== 'none', method: proofOf(ops, shipment) },
      /** There is a seal on the doors: whoever receives the goods reads its number, without being told what it should be. */
      sealed: !!(await openSeal(this.links.manager, shipment)),
      /** What the receiver still has to pay here. */
      collect: toCollect(shipment) && (await this.settings.isModuleEnabled(link.tenantId, 'cash')) ? { amount: toCollect(shipment), currency: organisation.currency } : null,
      business: organisation.tradingName,
      /** Whom to call, and the country for its emergency number. */
      office: { phone: organisation.contactPhone, country: organisation.country },
      /** Atlas wants to know why the vehicle stopped, or left the planned road. */
      ask: link.role === LinkRole.DRIVER ? await this.road.ask(link.tenantId, shipment.id) : null,
      /** What the driver still has to agree to before sharing a position. */
      consent: link.role === LinkRole.DRIVER ? await toAgree(this.dataSource, { tenantId: link.tenantId, linkId: link.id }, 'location') : null,
    };
  }

  async confirmLoading(token: string, dto: ConfirmLoadingDto) {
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
      const record = await manager.save(manager.create(CustodyRecord, { ...this.base(link, shipment), kind: CustodyKind.LOADING_CONFIRMED, lines, note: dto.note ?? null, latitude: dto.latitude ?? null, longitude: dto.longitude ?? null }));
      await this.chain.append(manager, link.tenantId, 'custody_record', record);
      return { link, shipment, lines };
    });
    await this.record(link.tenantId, null, 'custody.loading_confirmed', shipment.id, { linkId: link.id, lines });
    return { confirmed: true, lines };
  }

  async agree(token: string, version: number) {
    const link = await this.findLink(this.links.manager, token);
    if (link.role !== LinkRole.DRIVER) throw PodErrors.driverOnly();
    const [who] = await this.dataSource.query(`SELECT coalesce(d.full_name, s.truck_driver) AS name FROM shipments s LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = s.tenant_id WHERE s.id = $1 AND s.tenant_id = $2`, [link.shipmentId, link.tenantId]);
    await agree(this.dataSource, { tenantId: link.tenantId, linkId: link.id, name: who?.name ?? 'The driver' }, 'location', version);
    return { agreed: true };
  }

  async position(token: string, dto: PositionDto) {
    const manager = this.links.manager;
    const link = await this.findLink(manager, token);
    if (link.role !== LinkRole.DRIVER) throw PodErrors.driverOnly();
    const shipment = await manager.findOneBy(Shipment, { id: link.shipmentId, tenantId: link.tenantId });
    if (!shipment) throw PodErrors.linkInvalid();
    if (!ON_ROAD.includes(shipment.status)) throw PodErrors.wrongStage(shipment.status);
    await assertAgreed(manager, { tenantId: link.tenantId, linkId: link.id }, 'location');
    await this.tracking.record(manager, shipment, dto);
    // A long trip mustn't outlive its link: while the driver uses it on the road, it stays open.
    const hours = (await this.settings.getOperational(link.tenantId)).deliveryLinkHours;
    if (link.expiresAt.getTime() - Date.now() < (hours * 3600_000) / 2) await manager.update(DeliveryLink, { id: link.id }, { expiresAt: new Date(Date.now() + hours * 3600_000) });
    return { saved: true, ask: await this.road.ask(link.tenantId, shipment.id) };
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

  /** A fresh 6-digit code, sent to the receiver by SMS. In dev, when it couldn't be sent, it is logged. */
  async sendCode(token: string) {
    const link = await this.findLink(this.links.manager, token);
    const shipment = await this.shipments.get(link.tenantId, link.shipmentId);
    if (!RECEIVING_OPEN.includes(shipment.status)) throw PodErrors.wrongStage(shipment.status);
    const to = await this.codeNumber(shipment);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.links.update({ id: link.id }, { codeHash: sha256(`${link.id}:${code}`), codeExpiresAt: new Date(Date.now() + CODE_MINUTES * 60_000), codeAttempts: 0 });
    const r = await this.messaging.sms(link.tenantId, to, await text(this.dataSource, link.tenantId, 'sms.code', { number: shipment.number, code, minutes: CODE_MINUTES }));
    if (!r.sent && this.config.get('NODE_ENV') !== 'production') this.logger.warn(`[DEV ONLY] Delivery code for ${shipment.number} to ${to}: ${code}`);
    return { sent: r.sent, to: maskPhone(to), saved: to !== shipment.receiverPhone, expiresInMinutes: CODE_MINUTES };
  }

  /** Where a code may go. With "Codes go to the customer" on, an order's code goes only to a number saved for that customer. */
  private async codeNumber(shipment: Shipment): Promise<string> {
    let to = shipment.receiverPhone;
    if (shipment.orderId && (await this.settings.getOperational(shipment.tenantId)).codeToCustomer) {
      const [order] = await this.dataSource.query('SELECT customer_partner_id AS customer FROM orders WHERE id = $1 AND tenant_id = $2', [shipment.orderId, shipment.tenantId]);
      to = await this.phones.codeNumber(shipment.tenantId, order.customer, to);
      if (!to) throw PodErrors.noCustomerPhone();
    }
    if (!to) throw PodErrors.noReceiverPhone();
    return to;
  }

  /** A delivery was closed without the code: the customer and the owners hear it, so a wrong one comes out. */
  async deliveredWithoutCode(tenantId: string, shipmentId: string, by: string, reason: string): Promise<void> {
    const shipment = await this.shipments.get(tenantId, shipmentId);
    const [who] = await this.dataSource.query(`SELECT o.contact_phone AS phone, (SELECT full_name FROM users WHERE id = $2) AS by FROM organisation_settings o WHERE o.tenant_id = $1`, [tenantId, by]);
    await this.notices.tell(tenantId, (await ownersOf(this.dataSource, tenantId)).filter((x) => x !== by), { title: `${shipment.number} was delivered without the code`, detail: `By ${who?.by ?? 'somebody from Atlas'}: ${reason}`, href: `/shipments/${shipmentId}`, email: true });
    const to = await this.codeNumber(shipment).catch(() => null);
    if (to) await this.messaging.sms(tenantId, to, await text(this.dataSource, tenantId, 'sms.no_code', { number: shipment.number, call: who?.phone ?? 'us' }));
  }

  /** The receiver's confirmation: quantities, proof, and the shipment is delivered. */
  async receive(token: string, dto: ReceiveDto) {
    const ops0 = await this.linkSettings(token);
    let wrongCode: Error | null = null;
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
      const method = proofOf(ops0, shipment);
      if (method === 'signature' || method === 'both') {
        if (!dto.receiverName || !dto.signature) throw PodErrors.signatureRequired();
      }
      if (method === 'code' || method === 'both') {
        const problem = checkCode(link, dto.code);
        if (problem) {
          if (problem.countsAsTry) {
            // Save the failed try outside this transaction (which is about to roll back).
            wrongCode = problem.error;
            return null;
          }
          throw problem.error;
        }
      }

      await openTheSeal(manager, shipment, dto);
      const actor: AuthUser = { tenantId: link.tenantId, userId: null as unknown as string, email: '' };
      await this.shipments.deliverIn(manager, actor, shipment, lines.map((l) => ({ lineId: l.shipmentLineId, quantity: l.quantity })), { requireDelayReason: false, via: link.id, paid: dto.paid });
      const delivered = await manager.save(
        manager.create(CustodyRecord, {
          ...this.base(link, shipment),
          kind: CustodyKind.DELIVERED,
          lines,
          receiverName: dto.receiverName ?? null,
          proofMethod: method,
          signature: dto.signature ?? null,
          note: dto.note ?? null,
          latitude: dto.latitude ?? null,
          longitude: dto.longitude ?? null,
        }),
      );
      await this.chain.append(manager, link.tenantId, 'custody_record', delivered);
      // The delivery is done: close every open link for this shipment.
      await manager.update(DeliveryLink, { tenantId: link.tenantId, shipmentId: shipment.id, usedAt: IsNull() }, { usedAt: new Date(), codeHash: null });
      const shortLines = rows.map((r, i) => ({ lineNumber: r.lineNumber, loaded: r.quantityLoaded ?? 0, received: lines[i].quantity, reason: lines[i].reason }));
      return { link, shipment, lines, method, shortLines };
    });

    if (!result) {
      await this.links.increment({ tokenHash: sha256(token) }, 'codeAttempts', 1);
      throw wrongCode!;
    }
    const shortages = result.lines.filter((l) => l.reason);
    await this.alerts.raiseShortage(result.link.tenantId, { shipmentId: result.shipment.id, number: result.shipment.number, branchId: result.shipment.branchId }, result.shortLines);
    await this.record(result.link.tenantId, null, 'shipment.delivered_with_proof', result.shipment.id, { linkId: result.link.id, method: result.method, shortages: shortages.length });
    return { delivered: true, number: result.shipment.number, proof: result.method, shortages: shortages.length };
  }

  // ================================================================ helpers

  /** Wrong, expired and used links all get the same answer. */
  /**
   * For offline sync: which business and link a token belongs to, even if it has since been used
   * or has expired, so a repeated action can be answered from its stored outcome.
   */
  async linkForSync(token: string): Promise<{ id: string; tenantId: string }> {
    const link = await this.links.findOne({ where: { tokenHash: sha256(token ?? '') }, select: { id: true, tenantId: true } });
    if (!link) throw PodErrors.linkInvalid();
    return link;
  }

  private async findLink(manager: EntityManager, token: string, lock = false) {
    const link = await manager.findOne(DeliveryLink, {
      where: { tokenHash: sha256(token ?? ''), usedAt: IsNull(), expiresAt: MoreThan(new Date()) },
      ...(lock && { lock: { mode: 'pessimistic_write' as const } }),
    });
    if (!link) throw PodErrors.linkInvalid();
    return link;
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

/** How this delivery is proved. With "Codes go to the customer" on, a signature alone is not enough: the driver could sign. */
function proofOf(ops: Pick<OperationalSettings, 'proofOfDeliveryRequired' | 'proofMethod' | 'codeToCustomer'>, shipment: Pick<Shipment, 'sourceType'>): 'none' | OperationalSettings['proofMethod'] {
  const asked = ops.proofOfDeliveryRequired ? ops.proofMethod : 'none';
  if (!ops.codeToCustomer || shipment.sourceType === ShipmentSource.TRANSFER) return asked;
  return asked === 'signature' || asked === 'both' ? 'both' : 'code';
}

/** null = the code is right. countsAsTry = a wrong guess that uses up one of the 5 tries. */
function checkCode(link: DeliveryLink, code?: string): { error: Error; countsAsTry: boolean } | null {
  if (!code) return { error: PodErrors.codeRequired(), countsAsTry: false };
  if (!link.codeHash || !link.codeExpiresAt) return { error: PodErrors.codeExpired(), countsAsTry: false };
  if (link.codeAttempts >= CODE_TRIES) return { error: PodErrors.codeAttemptsExceeded(), countsAsTry: false };
  if (link.codeExpiresAt < new Date()) return { error: PodErrors.codeExpired(), countsAsTry: false };
  const ok = timingSafeEqual(Buffer.from(sha256(`${link.id}:${code}`)), Buffer.from(link.codeHash));
  if (ok) return null;
  const left = CODE_TRIES - link.codeAttempts - 1;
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
