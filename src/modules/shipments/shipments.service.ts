/**
 * ShipmentsService: one delivery, from the request to the door.
 *
 *   createDirect  who asked for it, where it is picked up, where it goes, and who pays
 *   createMany    a pasted list for one client: all of it, or nothing
 *   createIn      one of them inside somebody else's transaction (a client's own request, modules/client-links)
 *   usual         how this client did it last time, so nobody types it again
 *   assign        our own rider and vehicle, or somebody from outside
 *   dispatch      the rider has the goods; rider and vehicle go "on trip"
 *   fail          needs a reason. retry -> on the road again (the rider still has the goods)
 *   deliver       quantities per line, and the money at the door
 *   return        after a failed delivery: back to the sender
 *   cancel        only before it left
 *
 * The rider and vehicle are free after their last delivery. Every status change writes a shipment_events row and an audit entry.
 */
import { assertInvoiceFits } from '../invoices/deliveries';
import { claimUnchanged } from '../../common/unchanged';
import { statusCounts } from '../../common/summary/status-counts';
import { HttpException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, DataSource, EntityManager, FindOptionsWhere, ILike, In, Not, Raw, Repository } from 'typeorm';
import { AddressCopy, today } from '../../common/numbers';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { DriversService } from '../drivers/drivers.service';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import { VehiclesService } from '../vehicles/vehicles.service';
import {
  AssignShipmentDto, ChangeTruckDto, TruckDto,
  CreateDeliveryDto,
  CreateManyDto,
  CreateShipmentReasonDto,
  DeliverShipmentDto,
  ListShipmentsQuery,
  PlaceDto,
  UpdateDeliveryDto,
  UpdateShipmentDto,
} from './dto/shipment.dto';
import { kmBetween } from '../../common/numbers';
import { FailedVisit, Provision, ReasonKind, Shipment, ShipmentEvent, ShipmentLine, ShipmentReason, ShipmentStatus } from './shipment.entity';
import { earn } from '../rider-pay/earn';
import { CashErrors } from '../cash/cash.errors';
import { checkTerms, collectAtDoor, Paid } from '../cash/collect';
import type { FeeFrom } from '../cash/cash.entity';
import { findPlaces, PlaceAsked, rememberPlace } from './places';
import { dueAt, isLate, joined, ofBusiness } from './late';
import { ShipmentErrors } from './shipments.errors';

const S = ShipmentStatus;
/** Before dispatch: still being planned. */
const PLANNING = [S.DRAFT, S.ASSIGNED, S.READY];
/** Holds a driver / vehicle. */
const BUSY = [S.ASSIGNED, S.READY, S.DISPATCHED, S.IN_TRANSIT, S.DELIVERY_FAILED];
/** The goods are on the vehicle. */
const ON_ROAD = [S.DISPATCHED, S.IN_TRANSIT, S.DELIVERY_FAILED];
const SHIPMENT_ORDER = {
  newest: { createdAt: 'DESC' },
  oldest: { createdAt: 'ASC' },
  delivery: { expectedDeliveryTo: { direction: 'ASC', nulls: 'LAST' } },
  number: { createdAt: 'DESC' }, // numbers go up one by one, whatever stands in front of them
} as const;

/** Given to somebody and not finished. */
const OPEN = [S.ASSIGNED, S.READY, S.DISPATCHED, S.IN_TRANSIT, S.DELIVERY_FAILED];

/** The ones easiest to make up, so the rider adds a photo of the place. Reasons can't be renamed. */
export const NEEDS_PHOTO = ['Nobody was there', 'Phone switched off', 'Address not found'];

export const DEFAULT_REASONS: Record<ReasonKind, string[]> = {
  [ReasonKind.DELAY]: ['Traffic', 'Vehicle fault', 'Bad road', 'Late loading', 'Weather', 'Checkpoint delay'],
  [ReasonKind.FAILURE]: [...NEEDS_PHOTO, 'They refused it', 'They could not pay', 'Goods damaged', 'Vehicle broke down'],
};
const truckWords = (s: Pick<Shipment, 'truckPlate' | 'truckDriver'>) => [s.truckPlate, s.truckDriver].filter(Boolean).join(', ');

/** What a phone without network says later: so many seconds ago, but never before the goods left. The phone's own clock is not trusted. */
export function whenItWas(s: Pick<Shipment, 'dispatchedAt'>, ago?: number): Date | undefined {
  if (!ago) return undefined;
  return new Date(Math.max(Date.now() - ago * 1000, s.dispatchedAt?.getTime() ?? 0));
}

@Injectable()
export class ShipmentsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Shipment) private readonly shipments: Repository<Shipment>,
    @InjectRepository(ShipmentLine) private readonly lines: Repository<ShipmentLine>,
    @InjectRepository(ShipmentEvent) private readonly events: Repository<ShipmentEvent>,
    @InjectRepository(ShipmentReason) private readonly reasons: Repository<ShipmentReason>,
    private readonly drivers: DriversService,
    private readonly vehicles: VehiclesService,
    private readonly settings: SettingsService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
    private readonly notices: NoticesService,
  ) {}

  // ================================================================== reads

  async list(tenantId: string, q: ListShipmentsQuery, scope: BranchScope = 'all') {
    const statuses = (q.statuses ?? '').split(',').filter((x) => (Object.values(S) as string[]).includes(x)) as ShipmentStatus[];
    const where: FindOptionsWhere<Shipment> = {
      tenantId,
      ...(scope !== 'all' ? { branchId: In(q.branchId ? scope.filter((b) => b === q.branchId) : scope) } : q.branchId ? { branchId: q.branchId } : {}),
      ...(statuses.length ? { status: In(statuses) } : q.status ? { status: q.status } : {}),
      ...(q.driverId && { driverId: q.driverId }),
      ...(q.vehicleId && { vehicleId: q.vehicleId }),
      ...(q.customerId && { customerPartnerId: q.customerId }),
      ...(q.carrier && { provision: q.carrier as Provision }),
      ...(q.late && { id: Raw((id) => `${id} IN (SELECT l.id FROM shipments l WHERE l.tenant_id = :lateTenant AND ${isLate('l', ofBusiness(':lateTenant'))})`, { lateTenant: tenantId }) }),
      ...(q.from || q.to ? { createdAt: Between(new Date(`${q.from ?? '2000-01-01'}T00:00:00Z`), new Date(`${q.to ?? '2999-12-31'}T23:59:59.999Z`)) } : {}),
    };
    const term = q.q && ILike(`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const [data, total] = await this.shipments.findAndCount({ where: term ? [{ ...where, number: term }, { ...where, receiverName: term }] : where, order: SHIPMENT_ORDER[q.sort ?? 'newest'], skip: (q.page - 1) * q.limit, take: q.limit });
    const late = await this.lateOf(this.shipments.manager, data.map((s) => s.id));
    return { data: data.map((s) => ({ ...s, late: late.has(s.id) })), total, page: q.page, limit: q.limit };
  }

  private async lateOf(manager: EntityManager, ids: string[]): Promise<Set<string>> {
    const rows: { id: string }[] = ids.length ? await manager.query(`SELECT s.id FROM shipments s LEFT JOIN organisation_settings o ON o.tenant_id = s.tenant_id WHERE s.id = ANY($1) AND ${isLate('s', joined('o'))}`, [ids]) : [];
    return new Set(rows.map((r) => r.id));
  }

  /** Counts per status, and how many open shipments are late, for the cards and chips. */
  async summary(tenantId: string, branchId: string | undefined, scope: BranchScope = 'all') {
    const [counts, late] = await Promise.all([
      statusCounts(this.shipments, tenantId, { scope, branchId }),
      statusCounts(this.shipments, tenantId, { scope, branchId, where: isLate('x', ofBusiness(':tenantId')) }),
    ]);
    return { ...counts, late: late.total };
  }

  /** The shipment with its lines and events; `late` is worked out for open shipments. */
  async get(tenantId: string, id: string, scope: BranchScope = 'all') {
    const shipment = await this.find(this.shipments.manager, tenantId, id, scope);
    const [late, lines, events] = await Promise.all([
      this.lateOf(this.shipments.manager, [id]),
      this.lines.find({ where: { tenantId, shipmentId: id }, order: { lineNumber: 'ASC' } }),
      this.events.find({ where: { tenantId, shipmentId: id }, order: { occurredAt: 'ASC' } }),
    ]);
    return { ...shipment, late: late.has(id), lines, events };
  }

  // ================================================================ reasons

  async listReasons(tenantId: string, kind?: ReasonKind) {
    let rows = await this.reasons.find({ where: { tenantId }, order: { kind: 'ASC', name: 'ASC' } });
    if (rows.length === 0) {
      const defaults = Object.entries(DEFAULT_REASONS).flatMap(([k, names]) => names.map((name) => ({ tenantId, kind: k as ReasonKind, name })));
      await this.reasons.createQueryBuilder().insert().values(defaults).orIgnore().execute();
      rows = await this.reasons.find({ where: { tenantId }, order: { kind: 'ASC', name: 'ASC' } });
    }
    return kind ? rows.filter((r) => r.kind === kind) : rows;
  }

  async createReason(user: AuthUser, dto: CreateShipmentReasonDto) {
    await this.listReasons(user.tenantId); // defaults first
    await this.reasons.createQueryBuilder().insert().values({ tenantId: user.tenantId, kind: dto.kind, name: dto.name }).orIgnore().execute();
    return this.reasons.findOneByOrFail({ tenantId: user.tenantId, kind: dto.kind, name: dto.name });
  }

  // ================================================================= writes

  /** With a rider and vehicle, or a rider from outside, it is given to them at once; all or nothing. */
  async createDirect(user: AuthUser, dto: CreateDeliveryDto, scope: BranchScope = 'all') {
    const t = user.tenantId;
    if (!!dto.driverId !== !!dto.vehicleId || (dto.rider && dto.driverId)) throw ShipmentErrors.assignmentIncomplete();
    await this.assertBranch(t, dto.branchId, scope);
    await this.settings.assertFields(t, 'delivery', dto);
    const id = await this.dataSource.transaction(async (manager) => {
      const s = await this.createIn(manager, user, dto);
      if (dto.rider) await this.assignIn(manager, user, s, { provision: Provision.EXTERNAL, ...dto.rider });
      else if (dto.driverId) await this.assignIn(manager, user, s, { provision: Provision.INTERNAL, driverId: dto.driverId, vehicleId: dto.vehicleId });
      return s.id;
    });
    const result = await this.get(t, id);
    await this.record(user, 'shipment.created', id, { number: result.number, driverId: result.driverId, vehicleId: result.vehicleId });
    return result;
  }

  /** The branch is checked by whoever calls. */
  async createIn(manager: EntityManager, user: AuthUser, dto: CreateDeliveryDto): Promise<Shipment> {
    const t = user.tenantId;
    // Waits while the business switches whose goods it delivers (settings.service.ts), and reads the settings only after: never half of each.
    await manager.query('SELECT 1 FROM organisation_settings WHERE tenant_id = $1 FOR SHARE', [t]);
    const facts = await this.directFacts(user, dto);
    const s = await manager.save(manager.create(Shipment, { tenantId: t, number: await this.sequences.next(t, 'DEL', manager), branchId: dto.branchId, createdBy: user.userId, ...facts }));
    await manager.save(dto.items.map((x, i) => manager.create(ShipmentLine, { tenantId: t, shipmentId: s.id, lineNumber: i + 1, description: x.description, quantityPlanned: x.quantity })));
    await this.addEvent(manager, user, s.id, null, S.DRAFT);
    await this.keepPlace(manager, s);
    return s;
  }

  async assertBranch(tenantId: string, branchId: string, scope: BranchScope) {
    const [branch] = await this.dataSource.query(`SELECT 1 FROM branches WHERE id = $1 AND tenant_id = $2 AND status = 'active'`, [branchId, tenantId]);
    if (!branch || (scope !== 'all' && !scope.includes(branchId))) throw ShipmentErrors.branchNotAllowed();
  }

  /** A mistake names its row, and nothing is saved until every row is right. */
  async createMany(user: AuthUser, { deliveries, ...shared }: CreateManyDto, scope: BranchScope = 'all') {
    // Each one as if made alone: nothing the business must fill in is skipped by making several at once.
    for (const row of deliveries) await this.settings.assertFields(user.tenantId, 'delivery', { ...shared, ...row });
    await this.assertBranch(user.tenantId, shared.branchId, scope);
    const made = await this.dataSource.transaction(async (manager) => {
      const rows: Shipment[] = [];
      for (const [i, row] of deliveries.entries()) {
        try {
          rows.push(await this.createIn(manager, user, { ...shared, ...row }));
        } catch (e) {
          if (!(e instanceof HttpException)) throw e;
          const r = e.getResponse() as { code?: string; message?: string };
          throw ShipmentErrors.rowWrong(i + 1, row.receiverName, r.message ?? e.message);
        }
      }
      return rows;
    });
    await Promise.all(made.map((s) => this.record(user, 'shipment.created', s.id, { number: s.number })));
    return { count: made.length, numbers: made.map((s) => s.number) };
  }

  /** Who paid last time and where it was picked up: what most sellers do again. */
  async usual(tenantId: string, customerId: string): Promise<{ feeFrom: FeeFrom | null; pickup: AddressCopy | null }> {
    const last = (what: string) => `(SELECT ${what} FROM shipments WHERE tenant_id = $1 AND customer_partner_id = $2 AND ${what} IS NOT NULL AND status <> 'cancelled' ORDER BY created_at DESC LIMIT 1)`;
    const [x] = await this.dataSource.query(`SELECT ${last('fee_from')} AS "feeFrom", ${last('pickup_address')} AS pickup`, [tenantId, customerId]);
    return x;
  }

  /** Somebody put a pin on it: the next delivery there starts with it. */
  private async keepPlace(manager: EntityManager, { tenantId, destinationAddress: a }: Shipment) {
    if (a?.latitude != null && a.longitude != null) await rememberPlace(manager, tenantId, a, { latitude: Number(a.latitude), longitude: Number(a.longitude) }, 'office');
  }

  /** The person at a phone number, from their last delivery, so nobody has to register them. Only in the branches of whoever asks, and not for people who see no phones. */
  async before({ tenantId, hidden }: AuthUser, asked: string, scope: BranchScope): Promise<{ name: string | null; email: string | null; address: AddressCopy | null; times: number; lastOn: string } | null> {
    if (hidden?.includes('customers')) return null;
    const { country, timezone } = await this.settings.getOrganisation(tenantId);
    let phone: string | null;
    try { phone = this.settings.normalisePhone(asked, country); } catch { return null; }
    const [x] = await this.dataSource.query(
      `SELECT receiver_name AS name, max(receiver_email) OVER () AS email, destination_address AS address, count(*) OVER ()::int AS times, (created_at AT TIME ZONE $4)::date::text AS "lastOn" FROM shipments
        WHERE tenant_id = $1 AND receiver_phone = $2 AND status <> 'cancelled' AND ($3::uuid[] IS NULL OR branch_id = ANY($3)) ORDER BY created_at DESC LIMIT 1`, [tenantId, phone, scope === 'all' ? null : scope, timezone ?? 'Africa/Lagos']);
    return x ?? null;
  }

  /** Places known from earlier deliveries. Whoever sees no phones can't ask by phone either. */
  async places({ tenantId, hidden }: AuthUser, asked: PlaceAsked[], scope: BranchScope) {
    const { country } = await this.settings.getOrganisation(tenantId);
    const phone = (p: string) => { try { return this.settings.normalisePhone(p, country) ?? undefined; } catch { return undefined; } };
    return findPlaces(this.dataSource, tenantId, asked.map((a) => ({ ...a, phone: a.phone && !hidden?.includes('customers') ? phone(a.phone) : undefined })), scope);
  }

  /** What the form says, as the delivery keeps it. */
  private async directFacts({ tenantId, hidden }: AuthUser, dto: UpdateDeliveryDto, before?: Shipment | null) {
    const [customer] = dto.customerId ? await this.dataSource.query(`SELECT phone, email FROM partners WHERE id = $1 AND tenant_id = $2`, [dto.customerId, tenantId]) : [];
    if (dto.customerId && !customer) throw ShipmentErrors.customerNotFound();
    const { country } = await this.settings.getOrganisation(tenantId);
    const money = await this.doorMoney(tenantId, dto, hidden?.includes('prices') ? before : null);
    // Someone who only saw dots couldn't type these: the customer's own are used.
    const blind = hidden?.includes('customers');
    const place = (p: PlaceDto): AddressCopy => ({ label: null, line1: p.line1, line2: null, city: p.city || null, state: p.state || null, country, postalCode: null, latitude: p.latitude ?? null, longitude: p.longitude ?? null });
    return {
      customerPartnerId: dto.customerId ?? null, pickupAddress: dto.pickup ? place(dto.pickup) : null, destinationAddress: place(dto.address),
      receiverName: dto.receiverName, receiverPhone: dto.receiverPhone ? this.settings.normalisePhone(dto.receiverPhone, country) : (blind && customer?.phone) || null, receiverEmail: dto.receiverEmail?.toLowerCase() ?? ((blind && customer?.email) || null),
      expectedDeliveryFrom: dto.deliverOn ?? null, expectedDeliveryTo: dto.deliverOn ?? null, note: dto.note || null, ...money,
    };
  }

  /** The price of the delivery, who pays it, and what is collected for the goods. Whoever doesn't see prices leaves them as they are. */
  private async doorMoney(tenantId: string, dto: UpdateDeliveryDto, keep?: Shipment | null) {
    if (keep) return { charge: keep.charge, collectGoods: keep.collectGoods, feeFrom: keep.feeFrom };
    const money = { charge: dto.charge || null, collectGoods: dto.collectGoods || null, feeFrom: dto.feeFrom ?? null };
    const { cashAtDoor, delivers } = await this.settings.getOperational(tenantId);
    if ((money.collectGoods || money.feeFrom === 'receiver' || money.feeFrom === 'goods') && !(cashAtDoor ?? true)) throw CashErrors.off();
    checkTerms({ ...money, customerPartnerId: dto.customerId ?? null }, delivers);
    return money;
  }

  /** Until it leaves, everything can still be put right. */
  async updateDirect(user: AuthUser, id: string, { updatedAt, ...dto }: UpdateDeliveryDto, scope: BranchScope = 'all') {
    // The whole form comes again, so what the business must fill in can't be emptied on a change either.
    await this.settings.assertFields(user.tenantId, 'delivery', dto);
    const facts = await this.directFacts(user, dto, await this.find(this.shipments.manager, user.tenantId, id, scope));
    await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      await claimUnchanged(manager, 'shipments', { id, tenantId: user.tenantId }, updatedAt, s);
      if (user.hidden?.includes('customers') && s.customerPartnerId === facts.customerPartnerId) Object.assign(facts, { receiverPhone: dto.receiverPhone ? facts.receiverPhone : s.receiverPhone, receiverEmail: dto.receiverEmail ? facts.receiverEmail : s.receiverEmail });
      if (!PLANNING.includes(s.status)) throw ShipmentErrors.notDraft(s.number, s.status);
      // The same line stays the same row, so a count already made of it still fits.
      const old = await manager.find(ShipmentLine, { where: { shipmentId: id }, order: { lineNumber: 'ASC' } });
      if (old.length > dto.items.length) await manager.delete(ShipmentLine, old.slice(dto.items.length).map((l) => l.id));
      await manager.save(dto.items.map((x, i) => manager.create(ShipmentLine, { ...(old[i] ?? { tenantId: user.tenantId, shipmentId: id, lineNumber: i + 1 }), description: x.description, quantityPlanned: x.quantity })));
      const { expectedDeliveryTo: due, destinationAddress: address } = s, spot = (a: AddressCopy | null) => `${a?.line1} ${a?.city} ${a?.latitude} ${a?.longitude}`;
      await assertInvoiceFits(manager, user.tenantId, s, { ...facts, waitingCharge: s.waitingCharge }, s.customerPartnerId !== facts.customerPartnerId);
      Object.assign(s, facts);
      if (s.expectedDeliveryTo !== due || (s.destinationAddress?.line1 ?? null) !== (address?.line1 ?? null)) await this.askAgain(manager, s);
      await manager.save(s);
      if (spot(address) !== spot(s.destinationAddress)) await this.keepPlace(manager, s);
    });
    await this.record(user, 'shipment.updated', id, { fields: Object.keys(dto) });
    return this.get(user.tenantId, id);
  }

  async update(user: AuthUser, id: string, { updatedAt, ...dto }: UpdateShipmentDto, scope: BranchScope = 'all') {
    await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      await claimUnchanged(manager, 'shipments', { id, tenantId: user.tenantId }, updatedAt, s);
      const due = s.expectedDeliveryTo;
      // The day may still change until it leaves; on a route, the route has the day.
      const onlyDay = Object.entries(dto).every(([k, v]) => v === undefined || k === 'expectedDeliveryFrom' || k === 'expectedDeliveryTo') && PLANNING.includes(s.status) && !s.routeId;
      if (s.status !== S.DRAFT && !onlyDay) throw ShipmentErrors.notDraft(s.number, s.status);
      if (dto.receiverName !== undefined) s.receiverName = dto.receiverName || null;
      if (dto.receiverPhone !== undefined) {
        const country = (await this.settings.getOrganisation(user.tenantId)).country;
        s.receiverPhone = dto.receiverPhone ? this.settings.normalisePhone(dto.receiverPhone, country) : null;
      }
      if (dto.receiverEmail !== undefined) s.receiverEmail = dto.receiverEmail?.toLowerCase() || null;
      if (dto.plannedDispatchAt !== undefined) s.plannedDispatchAt = dto.plannedDispatchAt ? new Date(dto.plannedDispatchAt) : null;
      if (dto.expectedDeliveryFrom !== undefined) s.expectedDeliveryFrom = dto.expectedDeliveryFrom;
      if (dto.expectedDeliveryTo !== undefined) s.expectedDeliveryTo = dto.expectedDeliveryTo;
      if (dto.note !== undefined) s.note = dto.note || null;
      if (s.expectedDeliveryTo !== due) await this.askAgain(manager, s);
      await manager.save(s);
    });
    await this.record(user, 'shipment.updated', id, { fields: Object.keys(dto) });
    return this.get(user.tenantId, id);
  }

  /** Another day or another address: what the customer said about the old one doesn't count any more. */
  private askAgain(manager: EntityManager, s: Shipment) {
    // The day they asked for themselves needs no second question.
    if (s.customerAnswer === 'another_day' && s.customerDay === s.expectedDeliveryTo) Object.assign(s, { customerAnswer: 'yes', customerDay: null });
    else Object.assign(s, { customerAnswer: null, customerDay: null, customerNote: null, customerPerson: null, customerPersonPhone: null, customerBefore: null, customerAnsweredAt: null });
    return manager.query(`UPDATE road_events SET ended_at = now(), updated_at = now() WHERE shipment_id = $1 AND kind = 'not_ready' AND ended_at IS NULL`, [s.id]);
  }

  /** Internal: driver + vehicle (assignable, not on another open shipment). External: a provider. */
  async assign(user: AuthUser, id: string, dto: AssignShipmentDto, scope: BranchScope = 'all') {
    const before = await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      const { followedBy } = s;
      await this.assignIn(manager, user, s, dto);
      return { followedBy };
    });
    await this.record(user, 'shipment.assigned', id, { ...dto, truckDriverPhone: undefined, truckDriverEmail: undefined });
    const now = await this.get(user.tenantId, id);
    await this.tellFollower(user, now, before.followedBy);
    return now;
  }

  /** `day`: the day it goes, when that is known (a route). The crew may still be out on another day's trip then. */
  async assignIn(manager: EntityManager, user: AuthUser, s: Shipment, dto: AssignShipmentDto, day?: string) {
    if (!PLANNING.includes(s.status)) throw ShipmentErrors.invalidStatus(s.number, s.status, 'assigned');
    // Somebody else carries it now, so it leaves the route it was on.
    if (s.routeId && !day && (s.driverId !== dto.driverId || s.vehicleId !== dto.vehicleId)) Object.assign(s, { routeId: null, routeStop: null });
    if (dto.provision === Provision.INTERNAL) {
      if (!dto.driverId || !dto.vehicleId) throw ShipmentErrors.assignmentIncomplete();
      await this.assertFree(manager, s, dto.driverId, dto.vehicleId);
      const from = day ?? (s.expectedDeliveryFrom && s.expectedDeliveryFrom > today() ? s.expectedDeliveryFrom : today());
      if (!(await this.outTogether(manager, s, dto.driverId, dto.vehicleId))) {
        const later = !!day && day > today();
        await this.drivers.assertAssignable(user.tenantId, dto.driverId, from, later);
        await this.vehicles.assertAssignable(user.tenantId, dto.vehicleId, from, later);
      }
      Object.assign(s, { provision: Provision.INTERNAL, driverId: dto.driverId, vehicleId: dto.vehicleId, providerName: null, providerContact: null, providerReference: null, truckPlate: null, truckType: null, truckDriver: null, truckDriverPhone: null, truckDriverEmail: null });
    } else {
      await this.setTruck(manager, s, dto);
      const providerName = dto.providerName || s.truckDriver; // hired from the driver himself
      if (!providerName) throw ShipmentErrors.providerRequired();
      Object.assign(s, { provision: Provision.EXTERNAL, driverId: null, vehicleId: null, providerName, providerContact: dto.providerContact || null, providerReference: dto.providerReference || null });
    }
    await this.setFollower(manager, s, dto.followedBy);
    const from = s.status;
    s.status = from === S.DRAFT ? S.ASSIGNED : from;
    await manager.save(s);
    await this.addEvent(manager, user, s.id, from, s.status, s.provision === Provision.INTERNAL ? 'Rider and vehicle assigned' : `Provider: ${[s.providerName !== s.truckDriver && s.providerName, truckWords(s)].filter(Boolean).join(', ')}`);
  }

  /** The truck broke down, or somebody else goes along: also while the goods are on the road. */
  async changeTruck(user: AuthUser, id: string, { note, ...dto }: ChangeTruckDto, scope: BranchScope = 'all') {
    const before = await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      if (!OPEN.includes(s.status)) throw ShipmentErrors.invalidStatus(s.number, s.status, 'given another vehicle');
      const { followedBy, truckPlate, truckDriver } = s;
      if (s.provision === Provision.EXTERNAL) await this.setTruck(manager, s, dto);
      // Hired without a company: the driver stood in for it, so the next driver does too.
      if (s.truckDriver && s.providerName === truckDriver) s.providerName = s.truckDriver;
      await this.setFollower(manager, s, dto.followedBy);
      await manager.save(s);
      const other = s.truckPlate !== truckPlate || s.truckDriver !== truckDriver;
      const said = [other && `Truck changed: ${truckWords(s) || 'no details'}`, s.followedBy !== followedBy && (s.followedBy ? 'Somebody else goes along' : 'Nobody goes along any more'), note].filter(Boolean).join('. ');
      if (said) await this.addEvent(manager, user, s.id, s.status, s.status, said);
      return { followedBy };
    });
    const now = await this.get(user.tenantId, id);
    await this.record(user, 'shipment.truck_changed', id, { ...dto, truckDriverPhone: undefined, note });
    await this.tellFollower(user, now, before.followedBy);
    return now;
  }

  private async setTruck(manager: EntityManager, s: Shipment, dto: TruckDto) {
    const was = { driver: s.truckDriver, phone: s.truckDriverPhone };
    if (dto.truckPlate !== undefined) s.truckPlate = dto.truckPlate || null;
    if (dto.truckType !== undefined) s.truckType = dto.truckType || null;
    if (dto.truckDriver !== undefined) s.truckDriver = dto.truckDriver || null;
    if (dto.truckDriverPhone !== undefined) s.truckDriverPhone = dto.truckDriverPhone ? this.settings.normalisePhone(dto.truckDriverPhone, (await this.settings.getOrganisation(s.tenantId)).country) : null;
    // Whoever may not see the number can't send it back: another driver never keeps the first one's number.
    else if (s.truckDriver !== was.driver) s.truckDriverPhone = null;
    if (dto.truckDriverEmail !== undefined) s.truckDriverEmail = dto.truckDriverEmail || null;
    else if (s.truckDriver !== was.driver) s.truckDriverEmail = null;
    if (s.truckDriver !== was.driver || s.truckDriverPhone !== was.phone) s.goingThereAt = null; // somebody else has to say it again
    // The link of the first driver is no use to them any more.
    if ((was.driver || was.phone) && (s.truckDriver !== was.driver || s.truckDriverPhone !== was.phone)) await manager.query(`UPDATE delivery_links SET used_at = now() WHERE tenant_id = $1 AND shipment_id = $2 AND role = 'driver' AND used_at IS NULL`, [s.tenantId, s.id]);
  }

  private async setFollower(manager: EntityManager, s: Shipment, followedBy?: string | null) {
    if (followedBy === undefined || followedBy === s.followedBy) return;
    if (followedBy && !(await manager.query(`SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2 AND status = 'active'`, [followedBy, s.tenantId])).length) throw ShipmentErrors.followerNotFound();
    s.followedBy = followedBy;
  }

  private async tellFollower(user: AuthUser, s: Shipment, before: string | null) {
    if (!s.followedBy || s.followedBy === before || s.followedBy === user.userId) return;
    await this.notices.tell(user.tenantId, [s.followedBy], { title: `You go along with ${s.number}`, detail: `${truckWords(s) || s.providerName || 'Our own vehicle'}. Open this on your phone when it leaves, so the office sees where the goods are.`, href: '/following', email: true });
  }

  ready(user: AuthUser, id: string, note: string | undefined, scope: BranchScope = 'all') {
    return this.move(user, id, [S.ASSIGNED], S.READY, 'marked ready', scope, note);
  }

  inTransit(user: AuthUser, id: string, note: string | undefined, scope: BranchScope = 'all') {
    return this.move(user, id, [S.DISPATCHED], S.IN_TRANSIT, 'marked in transit', scope, note);
  }

  /** After a failed attempt the goods are still on the truck: back on the road. */
  retry(user: AuthUser, id: string, note: string | undefined, scope: BranchScope = 'all') {
    return this.move(user, id, [S.DELIVERY_FAILED], S.IN_TRANSIT, 'retried', scope, note);
  }

  /** The rider has the goods. */
  async dispatch(user: AuthUser, id: string, loadedGiven: { lineId: string; quantity: number }[] | undefined, scope: BranchScope = 'all') {
    await this.dataSource.transaction((manager) => this.dispatchIn(manager, user, id, loadedGiven, scope));
    await this.record(user, 'shipment.dispatched', id);
    return this.get(user.tenantId, id);
  }

  /** The dispatch itself, inside the caller's transaction (routes call this). */
  async dispatchIn(manager: EntityManager, user: AuthUser, id: string, loadedGiven: { lineId: string; quantity: number }[] | undefined, scope: BranchScope = 'all') {
    {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      if (s.status !== S.ASSIGNED && s.status !== S.READY) throw ShipmentErrors.invalidStatus(s.number, s.status, 'dispatched');
      if (s.provision === Provision.INTERNAL && !(await this.outTogether(manager, s, s.driverId!, s.vehicleId!))) {
        await this.drivers.assertAssignable(user.tenantId, s.driverId!);
        await this.vehicles.assertAssignable(user.tenantId, s.vehicleId!);
      }
      const lines = await this.linesOf(manager, user.tenantId, id);
      const loaded = quantities(lines, loadedGiven, (l) => l.quantityPlanned);
      for (const line of lines) {
        if (loaded.get(line.id)! > line.quantityPlanned) throw ShipmentErrors.loadedExceedsPlanned(line.lineNumber, loaded.get(line.id)!, line.quantityPlanned);
      }

      for (const line of lines) line.quantityLoaded = loaded.get(line.id)!;
      await manager.save(lines);

      if (s.provision === Provision.INTERNAL) {
        await this.drivers.markOnTrip(manager, user.tenantId, s.driverId!);
        await this.vehicles.markOnTrip(manager, user.tenantId, s.vehicleId!);
      }
      const from = s.status;
      Object.assign(s, { status: S.DISPATCHED, dispatchedAt: new Date() });
      await manager.save(s);
      await this.addEvent(manager, user, s.id, from, S.DISPATCHED);
    }
  }

  async fail(user: AuthUser, id: string, reasonId: string | undefined, note: string | undefined, scope: BranchScope = 'all', seen?: { via: string; photo?: string; latitude?: number; longitude?: number; ref?: string; ago?: number }) {
    if (!reasonId) throw ShipmentErrors.failureReasonRequired();
    const reason = await this.reasonOf(user.tenantId, reasonId, ReasonKind.FAILURE);
    await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      if (s.status !== S.DISPATCHED && s.status !== S.IN_TRANSIT) throw ShipmentErrors.invalidStatus(s.number, s.status, 'marked failed');
      const from = s.status, at = whenItWas(s, seen?.ago);
      Object.assign(s, { status: S.DELIVERY_FAILED, failureReasonId: reason.id, failureNote: note ?? null });
      await manager.save(s);
      await this.addEvent(manager, user, s.id, from, S.DELIVERY_FAILED, `${reason.name}${note ? `: ${note}` : ''}`, seen?.via, at);
      const to = s.destinationAddress, known = seen?.latitude != null && seen.longitude != null && to?.latitude != null && to.longitude != null;
      await manager.save(manager.create(FailedVisit, {
        tenantId: user.tenantId, shipmentId: s.id, driverId: s.driverId, reason: reason.name, note: note ?? null, byRider: !!seen, latitude: seen?.latitude ?? null, longitude: seen?.longitude ?? null, photo: seen?.photo ?? null, ref: seen?.ref ?? null, ...(at && { at }),
        metres: known ? Math.round(kmBetween(seen.latitude!, seen.longitude!, Number(to.latitude), Number(to.longitude)) * 1000) : null,
      }));
    });
    await this.record(user, 'shipment.failed', id, { reason: reason.name, note });
    return this.get(user.tenantId, id);
  }

  /** Delivered: quantities per line (default: all loaded); late deliveries need a delay reason. */
  async deliver(user: AuthUser, id: string, dto: DeliverShipmentDto, scope: BranchScope = 'all', withoutCode?: string) {
    const ops = await this.settings.getOperational(user.tenantId);
    if (!withoutCode && ops.proofOfDeliveryRequired) throw ShipmentErrors.proofRequired();
    const delay = dto.delayReasonId ? await this.reasonOf(user.tenantId, dto.delayReasonId, ReasonKind.DELAY) : null;
    await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      if (!withoutCode && ops.deliveryCode) throw ShipmentErrors.proofRequired();
      await this.deliverIn(manager, user, s, dto.lines, { delay, delayNote: dto.delayNote, requireDelayReason: true, note: withoutCode && `Without the code: ${withoutCode}`, paid: dto.paid });
    });
    await this.record(user, withoutCode ? 'shipment.delivered_without_code' : 'shipment.delivered', id, withoutCode ? { reason: withoutCode } : undefined);
    return this.get(user.tenantId, id);
  }

  /**
   * The delivery itself, inside the caller's transaction (the shipment row already locked).
   * Proof of delivery calls it from a delivery link with `via` = the link id; a late delivery
   * through a link is recorded as late and the dispatcher adds the delay reason afterwards.
   */
  async deliverIn(
    manager: EntityManager,
    user: AuthUser,
    s: Shipment,
    given: { lineId: string; quantity: number }[] | undefined,
    opts: { delay?: ShipmentReason | null; delayNote?: string; requireDelayReason: boolean; via?: string; note?: string; paid?: Paid; /** Said later, without network: when it really happened. */ at?: Date },
  ) {
    const delay = opts.delay ?? null;
    {
      if (s.status !== S.DISPATCHED && s.status !== S.IN_TRANSIT) throw ShipmentErrors.invalidStatus(s.number, s.status, 'delivered');
      const [{ due }]: { due: Date | null }[] = await manager.query(`SELECT ${dueAt('s', joined('o'))} AS due FROM shipments s LEFT JOIN organisation_settings o ON o.tenant_id = s.tenant_id WHERE s.id = $1`, [s.id]);
      const onTime = due ? (opts.at ?? new Date()) <= due : null;
      if (opts.requireDelayReason && onTime === false && !delay && !s.delayReasonId) throw ShipmentErrors.delayReasonRequired();

      const lines = await this.linesOf(manager, user.tenantId, s.id);
      const got = quantities(lines, given, (l) => l.quantityLoaded ?? 0);
      for (const line of lines) {
        if (got.get(line.id)! > (line.quantityLoaded ?? 0)) throw ShipmentErrors.deliveredExceedsLoaded(line.lineNumber, got.get(line.id)!, line.quantityLoaded ?? 0);
        line.quantityDelivered = got.get(line.id)!;
      }
      await manager.save(lines);
      await collectAtDoor(manager, s, opts.paid, opts.via ? null : user.userId);
      await earn(manager, s);

      await this.freeCrew(manager, user.tenantId, s);
      const from = s.status;
      Object.assign(s, { status: S.DELIVERED, deliveredAt: opts.at ?? new Date(), onTime, ...(delay && { delayReasonId: delay.id, delayNote: opts.delayNote ?? null }) });
      await manager.save(s);
      const lateNote = onTime === false ? `Late: ${delay?.name ?? (s.delayReasonId ? 'reason recorded earlier' : 'reason still needed')}` : undefined;
      await this.addEvent(manager, user, s.id, from, S.DELIVERED, [opts.note, lateNote].filter(Boolean).join('. ') || undefined, opts.via, opts.at);
    }
  }

  /** After a failed delivery the goods go back to the sender. */
  async returnGoods(user: AuthUser, id: string, note: string | undefined, scope: BranchScope = 'all') {
    await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      if (s.status !== S.DELIVERY_FAILED) throw ShipmentErrors.invalidStatus(s.number, s.status, 'returned');
      await this.freeCrew(manager, user.tenantId, s);
      const from = s.status;
      s.status = S.RETURNED;
      await manager.save(s);
      await this.addEvent(manager, user, s.id, from, S.RETURNED, `Back to the sender${note ? `: ${note}` : ''}`);
    });
    await this.record(user, 'shipment.returned', id, { note });
    return this.get(user.tenantId, id);
  }

  /** Only before it left. */
  async cancel(user: AuthUser, id: string, note: string | undefined, scope: BranchScope = 'all') {
    await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      if (!PLANNING.includes(s.status)) throw ShipmentErrors.invalidStatus(s.number, s.status, 'cancelled');
      const from = s.status;
      Object.assign(s, { status: S.CANCELLED, routeId: null, routeStop: null });
      await manager.save(s);
      await this.addEvent(manager, user, s.id, from, S.CANCELLED, note);
    });
    await this.record(user, 'shipment.cancelled', id, { note });
    return this.get(user.tenantId, id);
  }

  /** A late shipment (open past its window, or delivered late) gets its delay reason. */
  async setDelayReason(user: AuthUser, id: string, reasonId: string, note: string | undefined, scope: BranchScope = 'all') {
    const reason = await this.reasonOf(user.tenantId, reasonId, ReasonKind.DELAY);
    const s = await this.find(this.shipments.manager, user.tenantId, id, scope);
    if (s.onTime !== false && !(await this.lateOf(this.shipments.manager, [s.id])).has(s.id)) throw ShipmentErrors.notLate(s.number);
    await this.shipments.update({ id, tenantId: user.tenantId }, { delayReasonId: reason.id, delayNote: note ?? null });
    await this.record(user, 'shipment.delay_reason', id, { reason: reason.name, note });
    return this.get(user.tenantId, id);
  }

  // ================================================================ helpers

  /** Before it leaves: off its route, and nobody carries it any more. */
  async takeOffRoute(manager: EntityManager, user: AuthUser, s: Shipment, note: string) {
    const from = s.status;
    Object.assign(s, { routeId: null, routeStop: null, driverId: null, vehicleId: null, provision: null, status: S.DRAFT });
    await manager.save(s);
    await this.addEvent(manager, user, s.id, from, S.DRAFT, note);
  }

  /** A rider takes many deliveries on the same vehicle; a second vehicle, or a second rider on it, only on another day or another route. */
  private async assertFree(manager: EntityManager, s: Shipment, driverId: string, vehicleId: string) {
    const { tenantId } = s;
    const open = await manager.find(Shipment, { where: [
      { tenantId, driverId, status: In(BUSY), id: Not(s.id) },
      { tenantId, vehicleId, status: In(BUSY), id: Not(s.id) },
    ] });
    const together = (b: Shipment) => b.driverId === driverId && b.vehicleId === vehicleId;
    const routes: { id: string; day: string }[] = s.routeId || open.some((b) => b.routeId) ? await manager.query('SELECT id, day::text AS day FROM routes WHERE tenant_id = $1 AND id = ANY($2::uuid[])', [tenantId, [s.routeId, ...open.map((b) => b.routeId)].filter(Boolean)]) : [];
    const dayOf = (x: Shipment) => routes.find((r) => r.id === x.routeId)?.day ?? (!ON_ROAD.includes(x.status) && x.expectedDeliveryFrom && x.expectedDeliveryFrom > today() ? x.expectedDeliveryFrom : today());
    const apart = (b: Shipment) => (!!s.routeId || !!b.routeId) && (dayOf(b) !== dayOf(s) || b.routeId === s.routeId);
    const busy = open.filter((b) => !together(b) && !apart(b));
    const onDriver = busy.find((b) => b.driverId === driverId);
    if (onDriver) throw ShipmentErrors.driverBusy((await this.drivers.get(tenantId, driverId)).fullName, onDriver.number);
    const onVehicle = busy.find((b) => b.vehicleId === vehicleId);
    if (onVehicle) throw ShipmentErrors.vehicleBusy((await this.vehicles.get(tenantId, vehicleId)).registrationNumber, onVehicle.number);
  }

  /** Is this rider already on the road with this vehicle, on another delivery? Then both are "on a trip", and that is fine. */
  private outTogether(manager: EntityManager, s: Shipment, driverId: string, vehicleId: string) {
    return manager.exists(Shipment, { where: { tenantId: s.tenantId, driverId, vehicleId, status: In(ON_ROAD), id: Not(s.id) } });
  }

  private async freeCrew(manager: EntityManager, tenantId: string, s: Shipment) {
    if (s.provision !== Provision.INTERNAL) return;
    // One at a time per driver: two last deliveries ending together must not each think the other is still out.
    await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [s.driverId]);
    if (await this.outTogether(manager, s, s.driverId!, s.vehicleId!)) return;
    await this.drivers.markAvailable(manager, tenantId, s.driverId!);
    await this.vehicles.markAvailable(manager, tenantId, s.vehicleId!);
  }

  /** A plain status step with no side effects. */
  private async move(user: AuthUser, id: string, from: ShipmentStatus[], to: ShipmentStatus, action: string, scope: BranchScope, note?: string) {
    await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      if (!from.includes(s.status)) throw ShipmentErrors.invalidStatus(s.number, s.status, action);
      const was = s.status;
      s.status = to;
      await manager.save(s);
      await this.addEvent(manager, user, s.id, was, to, note);
    });
    await this.record(user, `shipment.${to}`, id, { note });
    return this.get(user.tenantId, id);
  }

  private async find(manager: EntityManager, tenantId: string, id: string, scope: BranchScope, lock = false) {
    const s = await manager.findOne(Shipment, { where: { id, tenantId }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!s || (scope !== 'all' && !scope.includes(s.branchId))) throw ShipmentErrors.notFound();
    return s;
  }

  private linesOf(manager: EntityManager, tenantId: string, shipmentId: string) {
    return manager.find(ShipmentLine, { where: { tenantId, shipmentId }, order: { lineNumber: 'ASC' } });
  }

  private async reasonOf(tenantId: string, id: string, kind: ReasonKind) {
    const reason = (await this.listReasons(tenantId, kind)).find((r) => r.id === id && r.isActive);
    if (!reason) throw ShipmentErrors.reasonNotFound();
    return reason;
  }

  /** `via` = a delivery link id when the step came from a link rather than a signed-in user. */
  private addEvent(manager: EntityManager, user: AuthUser, shipmentId: string, from: string | null, to: string, note?: string, via?: string, at?: Date) {
    return manager.save(
      manager.create(ShipmentEvent, { tenantId: user.tenantId, shipmentId, fromStatus: from, toStatus: to, actorType: via ? 'delivery_link' : 'user', actorId: via ?? user.userId, note: note ?? null, ...(at && { occurredAt: at }) }),
    );
  }

  private record(user: AuthUser, action: string, id: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'shipment', entityId: id, details });
  }
}

/** Open and past the end of its delivery window. */

/** Quantity per line from the body; lines not mentioned get the default. Unknown line ids are refused. */
function quantities(lines: ShipmentLine[], given: { lineId: string; quantity: number }[] | undefined, fallback: (l: ShipmentLine) => number) {
  const result = new Map(lines.map((l) => [l.id, fallback(l)]));
  for (const g of given ?? []) {
    if (!result.has(g.lineId)) throw ShipmentErrors.unknownLine(g.lineId);
    result.set(g.lineId, g.quantity);
  }
  return result;
}
