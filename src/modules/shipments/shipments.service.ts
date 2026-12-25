/**
 * ShipmentsService: moving an order's goods to the customer, or a transfer's goods between locations.
 *
 *   create      from a confirmed order (lines up to what's left to ship) or a confirmed transfer (all its lines)
 *   assign      internal (driver + vehicle, both assignable and not on another open shipment) or external (provider)
 *   ready       loaded and waiting
 *   dispatch    orders: `issue` at the origin, using up the batches reserved at order confirm;
 *               transfers: the transfer is dispatched. Driver and vehicle go "on trip". One transaction.
 *   in-transit  on the road
 *   fail        needs a reason; no stock change. retry -> in transit again (the goods are still on the truck)
 *   deliver     quantities per line; on_time from the delivery window; orders move to (partially) fulfilled
 *   return      after a failed delivery: back into stock at a chosen location, or written off
 *   cancel      before dispatch only; the order keeps its reservation
 *
 * Driver and vehicle are freed when the shipment ends (delivered, returned). Every status change
 * writes a shipment_events row and an audit entry. Branch scope comes from the origin location.
 */
import { statusCounts } from '../../common/summary/status-counts';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, DataSource, EntityManager, FindOptionsWhere, ILike, In, LessThan, Not, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { DriversService } from '../drivers/drivers.service';
import { MovementType } from '../inventory/entities/stock.entity';
import { StockChange, StockService, round3, today } from '../inventory/stock.service';
import { LocationsService } from '../locations/locations.service';
import { AddressCopy, OrderLine, OrderStatus } from '../orders/order.entity';
import { NoticesService } from '../notices/notices.service';
import { OrdersService } from '../orders/orders.service';
import { Product } from '../products/entities/product.entity';
import { SettingsErrors } from '../settings/settings.errors';
import { assertMayLeave } from '../trips/leave';
import { SettingsService } from '../settings/settings.service';
import { TransferStatus } from '../transfers/transfer.entity';
import { TransfersService } from '../transfers/transfers.service';
import { VehiclesService } from '../vehicles/vehicles.service';
import {
  AssignShipmentDto, ChangeTruckDto, TruckDto,
  SendOrderDto, CreateDeliveryDto,
  CreateShipmentDto,
  CreateShipmentReasonDto,
  DeliverShipmentDto,
  ListShipmentsQuery,
  PlaceDto,
  ShipmentLineDto,
  UpdateDeliveryDto,
  UpdateShipmentDto,
} from './dto/shipment.dto';
import { Provision, ReasonKind, Shipment, ShipmentEvent, ShipmentLine, ShipmentReason, ShipmentSource, ShipmentStatus } from './shipment.entity';
import { CashErrors } from '../cash/cash.errors';
import { checkTerms, collectAtDoor, Paid, toCollect } from '../cash/collect';
import { ShipmentErrors } from './shipments.errors';

const S = ShipmentStatus;
/** Before dispatch: still being planned. */
const PLANNING = [S.DRAFT, S.ASSIGNED, S.READY];
/** Holds a driver / vehicle. */
const BUSY = [S.ASSIGNED, S.READY, S.DISPATCHED, S.IN_TRANSIT, S.DELIVERY_FAILED];
/** The goods are on the vehicle. */
const ON_ROAD = [S.DISPATCHED, S.IN_TRANSIT, S.DELIVERY_FAILED];
/** Open: can still be late. */
const SHIPMENT_ORDER = {
  newest: { createdAt: 'DESC' },
  oldest: { createdAt: 'ASC' },
  delivery: { expectedDeliveryTo: { direction: 'ASC', nulls: 'LAST' } },
  number: { number: 'DESC' },
} as const;

const OPEN = [S.ASSIGNED, S.READY, S.DISPATCHED, S.IN_TRANSIT, S.DELIVERY_FAILED];

export const DEFAULT_REASONS: Record<ReasonKind, string[]> = {
  [ReasonKind.DELAY]: ['Traffic', 'Vehicle fault', 'Bad road', 'Late loading', 'Weather', 'Checkpoint delay'],
  [ReasonKind.FAILURE]: ['Customer unavailable', 'Address not found', 'Goods refused', 'Goods damaged', 'Vehicle breakdown'],
};
const SOURCE = 'shipment';
const truckWords = (s: Pick<Shipment, 'truckPlate' | 'truckDriver'>) => [s.truckPlate, s.truckDriver].filter(Boolean).join(', ');

@Injectable()
export class ShipmentsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Shipment) private readonly shipments: Repository<Shipment>,
    @InjectRepository(ShipmentLine) private readonly lines: Repository<ShipmentLine>,
    @InjectRepository(ShipmentEvent) private readonly events: Repository<ShipmentEvent>,
    @InjectRepository(ShipmentReason) private readonly reasons: Repository<ShipmentReason>,
    private readonly orders: OrdersService,
    private readonly transfers: TransfersService,
    private readonly drivers: DriversService,
    private readonly vehicles: VehiclesService,
    private readonly stock: StockService,
    private readonly locations: LocationsService,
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
      ...(q.carrier && { provision: q.carrier as Provision }),
      ...(q.orderId && { orderId: q.orderId }),
      ...(q.transferId && { transferId: q.transferId }),
      ...(q.late && { status: In(OPEN), expectedDeliveryTo: LessThan(today()) }),
      ...(q.from || q.to ? { createdAt: Between(new Date(`${q.from ?? '2000-01-01'}T00:00:00Z`), new Date(`${q.to ?? '2999-12-31'}T23:59:59.999Z`)) } : {}),
    };
    const term = q.q && ILike(`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const [data, total] = await this.shipments.findAndCount({ where: term ? [{ ...where, number: term }, { ...where, receiverName: term }] : where, order: SHIPMENT_ORDER[q.sort ?? 'newest'], skip: (q.page - 1) * q.limit, take: q.limit });
    return { data, total, page: q.page, limit: q.limit };
  }

  /** Counts per status, and how many open shipments are late, for the cards and chips. */
  async summary(tenantId: string, branchId: string | undefined, scope: BranchScope = 'all') {
    const [counts, late] = await Promise.all([
      statusCounts(this.shipments, tenantId, { scope, branchId }),
      statusCounts(this.shipments, tenantId, { scope, branchId, where: 'x.status IN (:...open) AND x.expected_delivery_to < :today', params: { open: OPEN, today: today() } }),
    ]);
    return { ...counts, late: late.total };
  }

  /** The shipment with its lines and events; `late` is worked out for open shipments. */
  async get(tenantId: string, id: string, scope: BranchScope = 'all') {
    const shipment = await this.find(this.shipments.manager, tenantId, id, scope);
    const [lines, events] = await Promise.all([
      this.lines.find({ where: { tenantId, shipmentId: id }, order: { lineNumber: 'ASC' } }),
      this.events.find({ where: { tenantId, shipmentId: id }, order: { occurredAt: 'ASC' } }),
    ]);
    return { ...shipment, late: isLate(shipment), lines, events };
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

  async create(user: AuthUser, dto: CreateShipmentDto, scope: BranchScope = 'all') {
    const { id } = await this.dataSource.transaction((manager) => this.createIn(manager, user, dto, scope));
    const result = await this.get(user.tenantId, id);
    await this.record(user, 'shipment.created', id, { number: result.number, orderId: result.orderId, transferId: result.transferId });
    return result;
  }

  private async createIn(manager: EntityManager, user: AuthUser, dto: CreateShipmentDto, scope: BranchScope) {
    if (!!dto.orderId === !!dto.transferId) throw ShipmentErrors.sourceRequired();
    const country = (await this.settings.getOrganisation(user.tenantId)).country;
    const plan = dto.orderId
      ? await this.planFromOrder(manager, user.tenantId, dto.orderId, dto.lines, null)
      : await this.planFromTransfer(manager, user.tenantId, dto.transferId!, dto.lines);
    if (scope !== 'all' && !scope.includes(plan.branchId)) throw ShipmentErrors.notFound();

    const shipment = await manager.save(
      manager.create(Shipment, {
        tenantId: user.tenantId,
        number: await this.sequences.next(user.tenantId, 'SHP', manager),
        branchId: plan.branchId,
        sourceType: dto.orderId ? ShipmentSource.ORDER : ShipmentSource.TRANSFER,
        orderId: dto.orderId ?? null,
        transferId: dto.transferId ?? null,
        originLocationId: plan.originLocationId,
        destinationAddress: plan.destinationAddress,
        destinationLocationId: plan.destinationLocationId,
        receiverName: dto.receiverName || plan.receiverName,
        receiverPhone: dto.receiverPhone ? this.settings.normalisePhone(dto.receiverPhone, country) : plan.receiverPhone,
        receiverEmail: dto.receiverEmail?.toLowerCase() ?? null,
        plannedDispatchAt: dto.plannedDispatchAt ? new Date(dto.plannedDispatchAt) : null,
        expectedDeliveryFrom: dto.expectedDeliveryFrom ?? plan.expectedDeliveryFrom,
        expectedDeliveryTo: dto.expectedDeliveryTo ?? plan.expectedDeliveryTo,
        note: dto.note || null,
        createdBy: user.userId,
      }),
    );
    await this.saveLines(manager, shipment, plan.lines);
    if (shipment.transferId) await this.transfers.setShipment(manager, user.tenantId, shipment.transferId, shipment.id);
    await this.addEvent(manager, user, shipment.id, null, S.DRAFT);
    return shipment;
  }

  /** For a business without Logistics: goods of an order are handed over at the gate, and that is where Atlas stops. Inside the caller's transaction. */
  async handOver(manager: EntityManager, user: AuthUser, orderId: string, lines: ShipmentLineDto[] | undefined, carrier: string): Promise<Shipment> {
    const s = await this.createIn(manager, user, { orderId, lines }, 'all');
    await this.assignIn(manager, user, s, { provision: Provision.EXTERNAL, providerName: carrier });
    await this.dispatchIn(manager, user, s.id, undefined, 'all', true);
    const left = await this.find(manager, user.tenantId, s.id, 'all', true);
    await this.deliverIn(manager, user, left, undefined, { requireDelayReason: false });
    return left;
  }

  /** A delivery on its own: no order, no stock. With a driver and vehicle it is given to them at once; all or nothing. */
  /** The whole order, or what is left of it, with somebody who doesn't work here. One step: no vehicle and no driver to write down first. */
  async sendOrder(user: AuthUser, orderId: string, { deliverOn, note, ...rider }: SendOrderDto, scope: BranchScope = 'all') {
    const id = await this.dataSource.transaction(async (m) => {
      const s = await this.createIn(m, user, { orderId, ...(deliverOn && { expectedDeliveryFrom: deliverOn, expectedDeliveryTo: deliverOn }), ...(note && { note }) }, scope);
      await this.assignIn(m, user, s, { provision: Provision.EXTERNAL, ...rider });
      return s.id;
    });
    const result = await this.get(user.tenantId, id);
    await this.record(user, 'shipment.created', id, { number: result.number, orderId, outside: true });
    return result;
  }

  /** The customer took the order themselves. Goods of a process are counted out there, so this is only for a business without them. */
  async collected(user: AuthUser, orderId: string, scope: BranchScope = 'all') {
    if (await this.settings.isModuleEnabled(user.tenantId, 'plans')) throw ShipmentErrors.throughProcess();
    const [order] = await this.dataSource.query('SELECT branch_id AS "branchId" FROM orders WHERE id = $1 AND tenant_id = $2', [orderId, user.tenantId]);
    if (!order || (scope !== 'all' && !scope.includes(order.branchId))) throw ShipmentErrors.orderNotFound();
    const s = await this.dataSource.transaction((m) => this.handOver(m, user, orderId, undefined, 'Collected by the customer'));
    await this.record(user, 'order.handed_over', s.id, { number: s.number, orderId });
    return { orderId, shipmentId: s.id, number: s.number };
  }

  async createDirect(user: AuthUser, dto: CreateDeliveryDto, scope: BranchScope = 'all') {
    const t = user.tenantId;
    if (!!dto.driverId !== !!dto.vehicleId || (dto.rider && dto.driverId)) throw ShipmentErrors.assignmentIncomplete();
    const [branch] = await this.dataSource.query(`SELECT 1 FROM branches WHERE id = $1 AND tenant_id = $2 AND status = 'active'`, [dto.branchId, t]);
    if (!branch || (scope !== 'all' && !scope.includes(dto.branchId))) throw ShipmentErrors.branchNotAllowed();
    const facts = await this.directFacts(user, dto);
    const id = await this.dataSource.transaction(async (manager) => {
      const s = await manager.save(
        manager.create(Shipment, {
          tenantId: t, number: await this.sequences.next(t, 'SHP', manager), branchId: dto.branchId, sourceType: ShipmentSource.DIRECT, createdBy: user.userId, ...facts,
        }),
      );
      await manager.save(dto.items.map((x, i) => manager.create(ShipmentLine, { tenantId: t, shipmentId: s.id, lineNumber: i + 1, productId: null, description: x.description, quantityPlanned: x.quantity, batches: [] })));
      await this.addEvent(manager, user, s.id, null, S.DRAFT);
      if (dto.rider) await this.assignIn(manager, user, s, { provision: Provision.EXTERNAL, ...dto.rider });
      else if (dto.driverId) await this.assignIn(manager, user, s, { provision: Provision.INTERNAL, driverId: dto.driverId, vehicleId: dto.vehicleId });
      return s.id;
    });
    const result = await this.get(t, id);
    await this.record(user, 'shipment.created', id, { number: result.number, direct: true, driverId: result.driverId, vehicleId: result.vehicleId });
    return result;
  }

  /** What the form says, as the shipment keeps it. */
  private async directFacts({ tenantId, hidden }: AuthUser, dto: UpdateDeliveryDto, before?: Shipment | null) {
    const [customer] = dto.customerId ? await this.dataSource.query(`SELECT phone, email FROM partners WHERE id = $1 AND tenant_id = $2 AND is_customer`, [dto.customerId, tenantId]) : [];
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
    if (toCollect(money) && !(await this.settings.isModuleEnabled(tenantId, 'cash'))) throw CashErrors.off();
    checkTerms({ ...money, customerPartnerId: dto.customerId ?? null });
    return money;
  }

  /** Until it leaves, everything on a direct delivery can still be put right. */
  async updateDirect(user: AuthUser, id: string, dto: UpdateDeliveryDto, scope: BranchScope = 'all') {
    const facts = await this.directFacts(user, dto, await this.find(this.shipments.manager, user.tenantId, id, scope));
    await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      if (user.hidden?.includes('customers') && s.customerPartnerId === facts.customerPartnerId) Object.assign(facts, { receiverPhone: dto.receiverPhone ? facts.receiverPhone : s.receiverPhone, receiverEmail: dto.receiverEmail ? facts.receiverEmail : s.receiverEmail });
      if (s.sourceType !== ShipmentSource.DIRECT || !PLANNING.includes(s.status)) throw ShipmentErrors.notDraft(s.number, s.status);
      // The same line stays the same row, so a count already made of it still fits.
      const old = await manager.find(ShipmentLine, { where: { shipmentId: id }, order: { lineNumber: 'ASC' } });
      if (old.length > dto.items.length) await manager.delete(ShipmentLine, old.slice(dto.items.length).map((l) => l.id));
      await manager.save(dto.items.map((x, i) => manager.create(ShipmentLine, { ...(old[i] ?? { tenantId: user.tenantId, shipmentId: id, lineNumber: i + 1, productId: null, batches: [] }), description: x.description, quantityPlanned: x.quantity })));
      const { expectedDeliveryTo: due, destinationAddress: address } = s;
      Object.assign(s, facts);
      if (s.expectedDeliveryTo !== due || (s.destinationAddress?.line1 ?? null) !== (address?.line1 ?? null)) await this.askAgain(manager, s);
      await manager.save(s);
    });
    await this.record(user, 'shipment.updated', id, { fields: Object.keys(dto) });
    return this.get(user.tenantId, id);
  }

  async update(user: AuthUser, id: string, dto: UpdateShipmentDto, scope: BranchScope = 'all') {
    await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      const due = s.expectedDeliveryTo;
      // The day may still change until it leaves; on a route, the route has the day.
      const onlyDay = Object.entries(dto).every(([k, v]) => v === undefined || k === 'expectedDeliveryFrom' || k === 'expectedDeliveryTo') && PLANNING.includes(s.status) && !s.routeId;
      if (s.status !== S.DRAFT && !onlyDay) throw ShipmentErrors.notDraft(s.number, s.status);
      if (dto.lines && s.sourceType !== ShipmentSource.DIRECT) {
        const plan = s.orderId
          ? await this.planFromOrder(manager, user.tenantId, s.orderId, dto.lines, s.id)
          : await this.planFromTransfer(manager, user.tenantId, s.transferId!, dto.lines, s.id);
        await manager.delete(ShipmentLine, { tenantId: user.tenantId, shipmentId: id });
        await this.saveLines(manager, s, plan.lines);
      }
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

  /** A load for the way back goes to the driver and vehicle of the first delivery. It leaves once that one is done. */
  async takeBack(user: AuthUser, id: string, loadId: string, scope: BranchScope = 'all') {
    await this.dataSource.transaction(async (manager) => {
      const first = await this.find(manager, user.tenantId, id, scope);
      const s = await this.find(manager, user.tenantId, loadId, scope, true);
      if (s.status !== S.DRAFT) throw ShipmentErrors.notDraft(s.number, s.status);
      if (!first.driverId || !first.vehicleId || [S.DRAFT, S.CANCELLED].includes(first.status)) throw ShipmentErrors.assignmentIncomplete();
      await this.assignIn(manager, user, s, { provision: Provision.INTERNAL, driverId: first.driverId, vehicleId: first.vehicleId }, undefined, first.id);
    });
    await this.record(user, 'shipment.assigned', loadId, { returnOf: id });
    return this.get(user.tenantId, loadId);
  }

  /** Another day or another address: what the customer said about the old one doesn't count any more. */
  private askAgain(manager: EntityManager, s: Shipment) {
    // The day they asked for themselves needs no second question.
    if (s.customerAnswer === 'another_day' && s.customerDay === s.expectedDeliveryTo) Object.assign(s, { customerAnswer: 'yes', customerDay: null });
    else Object.assign(s, { customerAnswer: null, customerDay: null, customerNote: null, customerAnsweredAt: null });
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
  async assignIn(manager: EntityManager, user: AuthUser, s: Shipment, dto: AssignShipmentDto, day?: string, returnOf?: string) {
    if (!PLANNING.includes(s.status)) throw ShipmentErrors.invalidStatus(s.number, s.status, 'assigned');
    // Somebody else carries it now, so it leaves the route it was on.
    if (s.routeId && !day && (s.driverId !== dto.driverId || s.vehicleId !== dto.vehicleId)) Object.assign(s, { routeId: null, routeStop: null });
    if (returnOf || s.driverId !== dto.driverId || s.vehicleId !== dto.vehicleId) s.returnOf = returnOf ?? null;
    if (dto.provision === Provision.INTERNAL) {
      if (!dto.driverId || !dto.vehicleId) throw ShipmentErrors.assignmentIncomplete();
      await this.assertFree(manager, s, dto.driverId, dto.vehicleId);
      const from = day ?? (s.expectedDeliveryFrom && s.expectedDeliveryFrom > today() ? s.expectedDeliveryFrom : today());
      if (!(await this.outTogether(manager, s, dto.driverId, dto.vehicleId))) {
        // Taken along on the way back: they are still out with the first one.
        const later = (!!day && day > today()) || !!s.returnOf;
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
    await this.addEvent(manager, user, s.id, from, s.status, s.provision === Provision.INTERNAL ? 'Driver and vehicle assigned' : `Provider: ${[s.providerName !== s.truckDriver && s.providerName, truckWords(s)].filter(Boolean).join(', ')}`);
  }

  /** The truck broke down, or somebody else goes along: also while the goods are on the road. */
  async changeTruck(user: AuthUser, id: string, { note, ...dto }: ChangeTruckDto, scope: BranchScope = 'all') {
    const before = await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      if (!OPEN.includes(s.status)) throw ShipmentErrors.invalidStatus(s.number, s.status, 'given another truck');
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

  /** Goods leave: stock out (orders) or transfer dispatched, driver and vehicle on trip. */
  async dispatch(user: AuthUser, id: string, loadedGiven: { lineId: string; quantity: number }[] | undefined, scope: BranchScope = 'all') {
    // A transfer on a truck leaves with it: the two counts for transfers can't be passed by here.
    if ((await this.get(user.tenantId, id, scope)).transferId && (await this.settings.getOperational(user.tenantId)).checkTransferDispatch) throw SettingsErrors.checkRequired();
    await this.dataSource.transaction((manager) => this.dispatchIn(manager, user, id, loadedGiven, scope));
    await this.record(user, 'shipment.dispatched', id);
    return this.get(user.tenantId, id);
  }

  /** The dispatch itself, inside the caller's transaction (chain of custody calls this). `handedOver`: collected at the gate by somebody else, whose vehicle isn't ours to check. */
  async dispatchIn(manager: EntityManager, user: AuthUser, id: string, loadedGiven: { lineId: string; quantity: number }[] | undefined, scope: BranchScope = 'all', handedOver = false) {
    {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      if (s.status !== S.ASSIGNED && s.status !== S.READY) throw ShipmentErrors.invalidStatus(s.number, s.status, 'dispatched');
      if (s.provision === Provision.INTERNAL && !(await this.outTogether(manager, s, s.driverId!, s.vehicleId!))) {
        await this.drivers.assertAssignable(user.tenantId, s.driverId!);
        await this.vehicles.assertAssignable(user.tenantId, s.vehicleId!);
      }
      if (!handedOver) await assertMayLeave(manager, s, await this.settings.getOperational(user.tenantId));
      const lines = await this.linesOf(manager, user.tenantId, id);
      const loaded = quantities(lines, loadedGiven, (l) => l.quantityPlanned);
      for (const line of lines) {
        if (loaded.get(line.id)! > line.quantityPlanned) throw ShipmentErrors.loadedExceedsPlanned(line.lineNumber, loaded.get(line.id)!, line.quantityPlanned);
      }

      if (s.sourceType === ShipmentSource.ORDER) await this.dispatchOrder(manager, user, s, lines, loaded);
      else {
        if (s.transferId) await this.transfers.dispatchIn(manager, user, s.transferId, { lines: lines.map((l) => ({ lineId: l.transferLineId!, quantity: loaded.get(l.id)! })) }, 'all', s.id);
        for (const line of lines) line.quantityLoaded = loaded.get(line.id)!;
        await manager.save(lines);
      }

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

  async fail(user: AuthUser, id: string, reasonId: string | undefined, note: string | undefined, scope: BranchScope = 'all') {
    if (!reasonId) throw ShipmentErrors.failureReasonRequired();
    const reason = await this.reasonOf(user.tenantId, reasonId, ReasonKind.FAILURE);
    await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      if (s.status !== S.DISPATCHED && s.status !== S.IN_TRANSIT) throw ShipmentErrors.invalidStatus(s.number, s.status, 'marked failed');
      const from = s.status;
      Object.assign(s, { status: S.DELIVERY_FAILED, failureReasonId: reason.id, failureNote: note ?? null });
      await manager.save(s);
      await this.addEvent(manager, user, s.id, from, S.DELIVERY_FAILED, `${reason.name}${note ? `: ${note}` : ''}`);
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
      // Between a business's own warehouses there is no customer to give a code.
      if (!withoutCode && ops.codeToCustomer && s.sourceType !== ShipmentSource.TRANSFER) throw ShipmentErrors.proofRequired();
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
    opts: { delay?: ShipmentReason | null; delayNote?: string; requireDelayReason: boolean; via?: string; note?: string; paid?: Paid },
  ) {
    const delay = opts.delay ?? null;
    {
      if (s.status !== S.DISPATCHED && s.status !== S.IN_TRANSIT) throw ShipmentErrors.invalidStatus(s.number, s.status, 'delivered');
      const onTime = s.expectedDeliveryTo ? today() <= s.expectedDeliveryTo : null;
      if (opts.requireDelayReason && onTime === false && !delay && !s.delayReasonId) throw ShipmentErrors.delayReasonRequired();

      const lines = await this.linesOf(manager, user.tenantId, s.id);
      const got = quantities(lines, given, (l) => l.quantityLoaded ?? 0);
      for (const line of lines) {
        if (got.get(line.id)! > (line.quantityLoaded ?? 0)) throw ShipmentErrors.deliveredExceedsLoaded(line.lineNumber, got.get(line.id)!, line.quantityLoaded ?? 0);
        line.quantityDelivered = got.get(line.id)!;
      }
      await manager.save(lines);
      await collectAtDoor(manager, s, opts.paid, opts.via ? null : user.userId);
      if (s.orderId) await this.orders.recordDelivered(manager, user, s.orderId, lines.map((l) => ({ lineId: l.orderLineId!, quantity: l.quantityDelivered! })));

      await this.freeCrew(manager, user.tenantId, s);
      const from = s.status;
      Object.assign(s, { status: S.DELIVERED, deliveredAt: new Date(), onTime, ...(delay && { delayReasonId: delay.id, delayNote: opts.delayNote ?? null }) });
      await manager.save(s);
      const lateNote = onTime === false ? `Late: ${delay?.name ?? (s.delayReasonId ? 'reason recorded earlier' : 'reason still needed')}` : undefined;
      await this.addEvent(manager, user, s.id, from, S.DELIVERED, [opts.note, lateNote].filter(Boolean).join('. ') || undefined, opts.via);
    }
  }

  /** After a failed delivery: goods back into stock at a chosen location, or written off. Direct deliveries go back to the sender. Not for transfers. */
  async returnGoods(user: AuthUser, id: string, locationId: string | undefined, writeOff: boolean, note: string | undefined, scope: BranchScope = 'all') {
    await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      const direct = s.sourceType === ShipmentSource.DIRECT;
      if (!direct && !writeOff && !locationId) throw ShipmentErrors.returnLocationRequired();
      if (s.status !== S.DELIVERY_FAILED) throw ShipmentErrors.invalidStatus(s.number, s.status, 'returned');
      if (s.sourceType === ShipmentSource.TRANSFER) {
        throw ShipmentErrors.invalidStatus(s.number, 'a transfer shipment', 'returned here. Receive it on the transfer, with the shortfall reason');
      }
      // One person can't write goods off alone: they go back to a warehouse, and are reported there.
      if (writeOff && !direct && (await this.settings.getOperational(user.tenantId)).lossReports) throw ShipmentErrors.writeOffReported();
      const lines = await this.linesOf(manager, user.tenantId, id);
      if (!writeOff && !direct) {
        const location = await this.locations.assertActiveLocation(user.tenantId, locationId!, scope);
        const changes: StockChange[] = lines.flatMap((l) =>
          l.batches.map((b) => ({ productId: l.productId!, locationId: location.id, batchId: b.batchId, quantity: b.quantity, type: MovementType.RETURN, sourceType: SOURCE, sourceId: s.id, note: note ?? null })),
        );
        await this.stock.apply(manager, user, changes);
        s.returnLocationId = location.id;
      }
      // The order records what came back.
      for (const line of lines) {
        if (!line.orderLineId) continue;
        const orderLine = await manager.findOneByOrFail(OrderLine, { id: line.orderLineId, tenantId: user.tenantId });
        orderLine.quantityReturned = round3(orderLine.quantityReturned + (line.quantityLoaded ?? 0));
        await manager.save(orderLine);
      }
      await this.freeCrew(manager, user.tenantId, s);
      const from = s.status;
      s.status = S.RETURNED;
      await manager.save(s);
      await this.addEvent(manager, user, s.id, from, S.RETURNED, writeOff && !direct ? `Written off${note ? `: ${note}` : ''}` : `Back ${direct ? 'to the sender' : 'into stock'}${note ? `: ${note}` : ''}`);
    });
    await this.record(user, 'shipment.returned', id, { locationId, writeOff, note });
    return this.get(user.tenantId, id);
  }

  /** Before dispatch only. An order keeps its reservation; a transfer is freed for another shipment. */
  async cancel(user: AuthUser, id: string, note: string | undefined, scope: BranchScope = 'all') {
    await this.dataSource.transaction(async (manager) => {
      const s = await this.find(manager, user.tenantId, id, scope, true);
      if (!PLANNING.includes(s.status)) throw ShipmentErrors.invalidStatus(s.number, s.status, 'cancelled');
      if (s.transferId) await this.transfers.setShipment(manager, user.tenantId, s.transferId, null);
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
    if (!isLate(s) && s.onTime !== false) throw ShipmentErrors.notLate(s.number);
    await this.shipments.update({ id, tenantId: user.tenantId }, { delayReasonId: reason.id, delayNote: note ?? null });
    await this.record(user, 'shipment.delay_reason', id, { reason: reason.name, note });
    return this.get(user.tenantId, id);
  }

  // ================================================================ helpers

  /** Lines from an order: up to what's left to ship (ordered - shipped - planned on other open shipments). */
  private async planFromOrder(manager: EntityManager, tenantId: string, orderId: string, given: ShipmentLineDto[] | undefined, excludeShipmentId: string | null) {
    const order = await this.orders.get(tenantId, orderId);
    if (![OrderStatus.CONFIRMED, OrderStatus.PROCESSING, OrderStatus.PARTIALLY_FULFILLED].includes(order.status)) {
      throw ShipmentErrors.sourceNotShippable(order.number, order.status);
    }
    const planned = await this.plannedElsewhere(manager, tenantId, { orderId }, excludeShipmentId);
    const products = await manager.find(Product, { where: { tenantId, id: In(order.lines.map((l) => l.productId)) } });
    const left = new Map(order.lines.map((l) => [l.id, round3(l.quantity - l.quantityShipped - (planned.get(l.id) ?? 0))]));

    const wanted = given ?? order.lines.filter((l) => left.get(l.id)! > 0).map((l) => ({ sourceLineId: l.id, quantity: left.get(l.id)! }));
    const lines = wanted.map((w) => {
      const line = order.lines.find((l) => l.id === w.sourceLineId);
      if (!line) throw ShipmentErrors.lineNotOnSource(w.sourceLineId);
      if (w.quantity > left.get(line.id)!) {
        const unit = products.find((p) => p.id === line.productId)?.unitCode ?? '';
        throw ShipmentErrors.exceedsRemaining(line.lineNumber, w.quantity, Math.max(left.get(line.id)!, 0), unit, order.number);
      }
      return { orderLineId: line.id, transferLineId: null, productId: line.productId, quantity: w.quantity, origin: line.shipFromLocationId };
    });
    if (lines.length === 0) throw ShipmentErrors.sourceNotShippable(order.number, 'fully planned');
    const origins = new Set(lines.map((l) => l.origin));
    if (origins.size > 1) throw ShipmentErrors.originMismatch();
    const originLocationId = lines[0].origin;
    const branchId = originLocationId ? (await this.locations.get(tenantId, originLocationId)).branchId : order.branchId;
    return {
      branchId,
      originLocationId,
      destinationAddress: order.deliveryAddress,
      destinationLocationId: null,
      receiverName: order.deliveryContactName,
      receiverPhone: order.deliveryContactPhone,
      expectedDeliveryFrom: order.expectedDeliveryFrom,
      expectedDeliveryTo: order.expectedDeliveryTo,
      lines,
    };
  }

  /** Lines from a confirmed transfer (all its lines unless given), not already carried by another shipment. */
  private async planFromTransfer(manager: EntityManager, tenantId: string, transferId: string, given: ShipmentLineDto[] | undefined, excludeShipmentId: string | null = null) {
    const transfer = await this.transfers.get(tenantId, transferId);
    if (transfer.status !== TransferStatus.CONFIRMED) throw ShipmentErrors.sourceNotShippable(transfer.number, transfer.status);
    if (transfer.shipmentId && transfer.shipmentId !== excludeShipmentId) throw ShipmentErrors.transferAlreadyCarried(transfer.number);
    const products = await manager.find(Product, { where: { tenantId, id: In(transfer.lines.map((l) => l.productId)) } });
    const wanted = given ?? transfer.lines.map((l) => ({ sourceLineId: l.id, quantity: l.quantityRequested }));
    const lines = wanted.map((w) => {
      const line = transfer.lines.find((l) => l.id === w.sourceLineId);
      if (!line) throw ShipmentErrors.lineNotOnSource(w.sourceLineId);
      if (w.quantity > line.quantityRequested) {
        throw ShipmentErrors.exceedsRemaining(line.lineNumber, w.quantity, line.quantityRequested, products.find((p) => p.id === line.productId)?.unitCode ?? '', transfer.number);
      }
      return { orderLineId: null, transferLineId: line.id, productId: line.productId, quantity: w.quantity, origin: transfer.sourceLocationId };
    });
    const destination = await this.locations.get(tenantId, transfer.destinationLocationId);
    return {
      branchId: transfer.sourceBranchId,
      originLocationId: transfer.sourceLocationId,
      destinationAddress: null,
      destinationLocationId: transfer.destinationLocationId,
      receiverName: destination.contactName ?? null,
      receiverPhone: destination.contactPhone ?? null,
      expectedDeliveryFrom: null,
      expectedDeliveryTo: transfer.expectedArrivalAt,
      lines,
    };
  }

  /** Quantity per order line already planned on other shipments that haven't left yet. */
  private async plannedElsewhere(manager: EntityManager, tenantId: string, where: { orderId: string }, excludeShipmentId: string | null) {
    const others = await manager.find(Shipment, { where: { tenantId, orderId: where.orderId, status: In(PLANNING), ...(excludeShipmentId && { id: Not(excludeShipmentId) }) } });
    const result = new Map<string, number>();
    if (others.length === 0) return result;
    const rows = await manager.find(ShipmentLine, { where: { tenantId, shipmentId: In(others.map((o) => o.id)) } });
    for (const r of rows) if (r.orderLineId) result.set(r.orderLineId, round3((result.get(r.orderLineId) ?? 0) + r.quantityPlanned));
    return result;
  }

  /**
   * Orders: take the loaded quantity from the batches reserved at confirm (earliest expiry first),
   * write one `issue` per batch using up that reservation, and tell the order what shipped.
   */
  private async dispatchOrder(manager: EntityManager, user: AuthUser, s: Shipment, lines: ShipmentLine[], loaded: Map<string, number>) {
    const changes: StockChange[] = [];
    for (const line of lines) {
      const orderLine = await manager.findOneByOrFail(OrderLine, { id: line.orderLineId!, tenantId: user.tenantId });
      let left = loaded.get(line.id)!;
      const taken: { batchId: string | null; quantity: number }[] = [];
      if (orderLine.shipFromLocationId) {
        for (const a of orderLine.allocations) {
          if (left <= 0) break;
          const take = round3(Math.min(left, a.quantity));
          if (take <= 0) continue;
          taken.push({ batchId: a.batchId, quantity: take });
          a.quantity = round3(a.quantity - take);
          left = round3(left - take);
          changes.push({ productId: line.productId!, locationId: orderLine.shipFromLocationId, batchId: a.batchId, quantity: -take, consumeReserved: take, type: MovementType.ISSUE, sourceType: SOURCE, sourceId: s.id });
        }
        // Reserved stock should always cover the plan; if not (e.g. after a manual adjustment), the issue
        // below still checks availability and refuses with STOCK_INSUFFICIENT.
        if (left > 0) {
          changes.push({ productId: line.productId!, locationId: orderLine.shipFromLocationId, batchId: null, quantity: -left, type: MovementType.ISSUE, sourceType: SOURCE, sourceId: s.id });
          taken.push({ batchId: null, quantity: left });
        }
        orderLine.allocations = orderLine.allocations.filter((a) => a.quantity > 0);
        await manager.save(orderLine);
      }
      line.quantityLoaded = loaded.get(line.id)!;
      line.batches = taken;
    }
    await this.stock.apply(manager, user, changes);
    await manager.save(lines);
    await this.orders.recordShipped(manager, user, s.orderId!, lines.map((l) => ({ lineId: l.orderLineId!, quantity: l.quantityLoaded! })));
  }

  /** Before it leaves: off its route, and nobody carries it any more. */
  async takeOffRoute(manager: EntityManager, user: AuthUser, s: Shipment, note: string) {
    const from = s.status;
    Object.assign(s, { routeId: null, routeStop: null, driverId: null, vehicleId: null, provision: null, status: S.DRAFT });
    await manager.save(s);
    await this.addEvent(manager, user, s.id, from, S.DRAFT, note);
  }

  /** A driver or vehicle can only be on one open shipment at a time, except for shipments on the same route or on another day's, and that a rider takes many direct deliveries on the same vehicle. */
  private async assertFree(manager: EntityManager, s: Shipment, driverId: string, vehicleId: string) {
    const { tenantId } = s;
    const open = await manager.find(Shipment, { where: [
      { tenantId, driverId, status: In(BUSY), id: Not(s.id) },
      { tenantId, vehicleId, status: In(BUSY), id: Not(s.id) },
    ] });
    const together = (b: Shipment) => s.sourceType === ShipmentSource.DIRECT && b.sourceType === ShipmentSource.DIRECT && b.driverId === driverId && b.vehicleId === vehicleId;
    const routes: { id: string; day: string }[] = s.routeId || open.some((b) => b.routeId) ? await manager.query('SELECT id, day::text AS day FROM routes WHERE tenant_id = $1 AND id = ANY($2::uuid[])', [tenantId, [s.routeId, ...open.map((b) => b.routeId)].filter(Boolean)]) : [];
    const dayOf = (x: Shipment) => routes.find((r) => r.id === x.routeId)?.day ?? (!ON_ROAD.includes(x.status) && x.expectedDeliveryFrom && x.expectedDeliveryFrom > today() ? x.expectedDeliveryFrom : today());
    // Another day, or two rounds on one day with the same driver and vehicle.
    const apart = (b: Shipment) => (!!s.routeId || !!b.routeId) && (dayOf(b) !== dayOf(s) || (!!s.routeId && !!b.routeId && (b.routeId === s.routeId || (b.driverId === driverId && b.vehicleId === vehicleId))));
    const wayBack = (b: Shipment) => s.returnOf === b.id && b.driverId === driverId && b.vehicleId === vehicleId;
    const busy = open.filter((b) => !together(b) && !apart(b) && !wayBack(b));
    const onDriver = busy.find((b) => b.driverId === driverId);
    if (onDriver) throw ShipmentErrors.driverBusy((await this.drivers.get(tenantId, driverId)).fullName, onDriver.number);
    const onVehicle = busy.find((b) => b.vehicleId === vehicleId);
    if (onVehicle) throw ShipmentErrors.vehicleBusy((await this.vehicles.get(tenantId, vehicleId)).registrationNumber, onVehicle.number);
  }

  /** Is this driver already on the road with this vehicle, on the same route or on another direct delivery? Then both are "on a trip", and that is fine. */
  private outTogether(manager: EntityManager, s: Shipment, driverId: string, vehicleId: string) {
    const out = { tenantId: s.tenantId, driverId, vehicleId, status: In(ON_ROAD), id: Not(s.id) };
    const others = [...(s.routeId ? [{ ...out, routeId: s.routeId }] : []), ...(s.sourceType === ShipmentSource.DIRECT ? [{ ...out, sourceType: ShipmentSource.DIRECT }] : [])];
    return others.length ? manager.exists(Shipment, { where: others }) : false;
  }

  private async freeCrew(manager: EntityManager, tenantId: string, s: Shipment) {
    if (s.provision !== Provision.INTERNAL) return;
    if (s.sourceType === ShipmentSource.DIRECT || s.routeId) {
      // One at a time per driver: two last deliveries ending together must not each think the other is still out.
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [s.driverId]);
      if (await this.outTogether(manager, s, s.driverId!, s.vehicleId!)) return;
    }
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

  private saveLines(manager: EntityManager, s: Shipment, lines: { orderLineId: string | null; transferLineId: string | null; productId: string; quantity: number }[]) {
    return manager.save(
      lines.map((l, i) =>
        manager.create(ShipmentLine, { tenantId: s.tenantId, shipmentId: s.id, lineNumber: i + 1, orderLineId: l.orderLineId, transferLineId: l.transferLineId, productId: l.productId, quantityPlanned: l.quantity, batches: [] }),
      ),
    );
  }

  private async reasonOf(tenantId: string, id: string, kind: ReasonKind) {
    const reason = (await this.listReasons(tenantId, kind)).find((r) => r.id === id && r.isActive);
    if (!reason) throw ShipmentErrors.reasonNotFound();
    return reason;
  }

  /** `via` = a delivery link id when the step came from a link rather than a signed-in user. */
  private addEvent(manager: EntityManager, user: AuthUser, shipmentId: string, from: string | null, to: string, note?: string, via?: string) {
    return manager.save(
      manager.create(ShipmentEvent, { tenantId: user.tenantId, shipmentId, fromStatus: from, toStatus: to, actorType: via ? 'delivery_link' : 'user', actorId: via ?? user.userId, note: note ?? null }),
    );
  }

  private record(user: AuthUser, action: string, id: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'shipment', entityId: id, details });
  }
}

/** Open and past the end of its delivery window. */
function isLate(s: Shipment) {
  return OPEN.includes(s.status) && !!s.expectedDeliveryTo && s.expectedDeliveryTo < today();
}

/** Quantity per line from the body; lines not mentioned get the default. Unknown line ids are refused. */
function quantities(lines: ShipmentLine[], given: { lineId: string; quantity: number }[] | undefined, fallback: (l: ShipmentLine) => number) {
  const result = new Map(lines.map((l) => [l.id, fallback(l)]));
  for (const g of given ?? []) {
    if (!result.has(g.lineId)) throw ShipmentErrors.unknownLine(g.lineId);
    result.set(g.lineId, g.quantity);
  }
  return result;
}
