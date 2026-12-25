/**
 * OrdersService: customer orders (ORD-00001).
 *
 *   create   draft; the customer's delivery address is copied onto the order
 *   update   draft only; sending lines replaces them
 *   confirm  reserves each line at its ship-from location, batches first expiry first
 *            (skipped entirely when the Inventory module is off)
 *   cancel   needs a reason; releases what is still reserved; refused once anything was delivered
 *
 * Shipments (Module 15) call recordShipped() and recordDelivered(), which move the status on:
 * confirmed -> processing -> partially_fulfilled -> fulfilled.
 * Every status change goes to order_status_history and the audit log.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, DataSource, EntityManager, FindOptionsWhere, ILike, In, LessThanOrEqual, MoreThanOrEqual, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { BranchErrors } from '../branches/branches.errors';
import { BranchesService } from '../branches/branches.service';
import { BranchStatus } from '../branches/entities/branch.entity';
import { StockQueriesService } from '../inventory/stock-queries.service';
import { StockService, round3, today } from '../inventory/stock.service';
import { LocationsService } from '../locations/locations.service';
import { AddressType, PartnerAddress } from '../partners/entities/partner.entity';
import { PartnersService } from '../partners/partners.service';
import { ProductsService } from '../products/products.service';
import { SettingsService } from '../settings/settings.service';
import { CreateOrderDto, ListOrdersQuery, OrderLineDto, UpdateOrderDto } from './dto/order.dto';
import { AddressCopy, Order, OrderLine, OrderSource, OrderStatus, OrderStatusHistory } from './order.entity';
import { DiscountsService } from './discounts.service';
import { OrderErrors } from './orders.errors';

const round2 = (n: number) => Math.round(n * 100) / 100;
const OPEN = [OrderStatus.CONFIRMED, OrderStatus.PROCESSING, OrderStatus.PARTIALLY_FULFILLED];

const ORDER_BY = {
  newest: { createdAt: 'DESC' },
  oldest: { createdAt: 'ASC' },
  order_date: { orderDate: 'DESC', createdAt: 'DESC' },
  total_desc: { total: 'DESC' },
  total_asc: { total: 'ASC' },
  delivery: { expectedDeliveryFrom: { direction: 'ASC', nulls: 'LAST' } },
} as const;

@Injectable()
export class OrdersService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    @InjectRepository(OrderLine) private readonly lines: Repository<OrderLine>,
    @InjectRepository(OrderStatusHistory) private readonly history: Repository<OrderStatusHistory>,
    @InjectRepository(PartnerAddress) private readonly addresses: Repository<PartnerAddress>,
    private readonly stock: StockService,
    private readonly stockQueries: StockQueriesService,
    private readonly branches: BranchesService,
    private readonly partners: PartnersService,
    private readonly products: ProductsService,
    private readonly locations: LocationsService,
    private readonly settings: SettingsService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
    private readonly discounts: DiscountsService,
  ) {}

  // ================================================================== reads

  async list(tenantId: string, q: ListOrdersQuery, scope: BranchScope = 'all') {
    const statuses = (q.statuses ?? '').split(',').filter((x) => (Object.values(OrderStatus) as string[]).includes(x)) as OrderStatus[];
    const base: FindOptionsWhere<Order> = {
      tenantId,
      ...(scope !== 'all' ? { branchId: In(q.branchId ? scope.filter((b) => b === q.branchId) : scope) } : q.branchId ? { branchId: q.branchId } : {}),
      ...(statuses.length ? { status: In(statuses) } : q.status ? { status: q.status } : {}),
      ...(q.discount && { discountStatus: q.discount }),
      ...(q.customerId && { customerPartnerId: q.customerId }),
      ...(q.minTotal != null && q.maxTotal != null ? { total: Between(q.minTotal, q.maxTotal) } : q.minTotal != null ? { total: MoreThanOrEqual(q.minTotal) } : q.maxTotal != null ? { total: LessThanOrEqual(q.maxTotal) } : {}),
      ...(q.from && q.to ? { orderDate: Between(q.from, q.to) } : q.from ? { orderDate: MoreThanOrEqual(q.from) } : q.to ? { orderDate: LessThanOrEqual(q.to) } : {}),
    };
    const term = q.q && ILike(`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const [data, total] = await this.orders.findAndCount({
      where: term ? [{ ...base, number: term }, { ...base, customerReference: term }] : base,
      order: ORDER_BY[q.sort ?? 'newest'],
      skip: (q.page - 1) * q.limit,
      take: q.limit,
    });
    return { data, total, page: q.page, limit: q.limit };
  }

  /** How many orders in each status (within your branches), for the cards and chips. */
  async summary(tenantId: string, branchId: string | undefined, scope: BranchScope = 'all') {
    const qb = this.orders.createQueryBuilder('o').select('o.status', 'status').addSelect('COUNT(*)', 'n').addSelect('COALESCE(SUM(o.total), 0)', 'value').where('o.tenant_id = :tenantId', { tenantId });
    if (scope !== 'all') qb.andWhere('o.branch_id = ANY(:scope)', { scope: branchId ? scope.filter((b) => b === branchId) : scope });
    else if (branchId) qb.andWhere('o.branch_id = :branchId', { branchId });
    const rows: { status: OrderStatus; n: string; value: string }[] = await qb.groupBy('o.status').getRawMany();
    const byStatus = Object.fromEntries(Object.values(OrderStatus).map((st) => [st, 0])) as Record<OrderStatus, number>;
    let openValue = 0;
    for (const r of rows) {
      byStatus[r.status] = Number(r.n);
      if (![OrderStatus.FULFILLED, OrderStatus.CANCELLED].includes(r.status)) openValue += Number(r.value);
    }
    return { byStatus, total: rows.reduce((t, r) => t + Number(r.n), 0), openValue: Math.round(openValue * 100) / 100 };
  }

  /** The order with its lines and status history. */
  async get(tenantId: string, id: string, scope: BranchScope = 'all') {
    const order = await this.find(this.orders.manager, tenantId, id, scope);
    const [lines, history] = await Promise.all([
      this.lines.find({ where: { tenantId, orderId: id }, order: { lineNumber: 'ASC' } }),
      this.history.find({ where: { tenantId, orderId: id }, order: { changedAt: 'ASC' } }),
    ]);
    return { ...order, lines, history };
  }

  /** Stock available per line at its ship-from location (before confirming). */
  async availability(tenantId: string, id: string, scope: BranchScope = 'all') {
    const order = await this.get(tenantId, id, scope);
    const inventoryOn = await this.settings.isModuleEnabled(tenantId, 'inventory');
    const result = [];
    for (const line of order.lines) {
      if (!inventoryOn || !line.shipFromLocationId) {
        result.push({ lineId: line.id, lineNumber: line.lineNumber, productId: line.productId, quantity: line.quantity, available: null, enough: true });
        continue;
      }
      const s = await this.stockQueries.suggestBatch(tenantId, { productId: line.productId, locationId: line.shipFromLocationId, quantity: line.quantity });
      result.push({ lineId: line.id, lineNumber: line.lineNumber, productId: line.productId, quantity: line.quantity, available: s.totalAvailable, enough: s.enough });
    }
    return { orderId: id, inventoryOn, lines: result };
  }

  // ================================================================= writes

  /** source: ai_message when saved from an AI capture (Module 22); it is still a Draft. */
  async create(user: AuthUser, dto: CreateOrderDto, scope: BranchScope = 'all', source: OrderSource = OrderSource.MANUAL) {
    const branch = await this.branches.get(user.tenantId, dto.branchId, scope);
    if (branch.status !== BranchStatus.ACTIVE) throw BranchErrors.inactive(branch.name);
    const customer = await this.partners.assertActiveCustomer(user.tenantId, dto.customerPartnerId);
    const org = await this.settings.getOrganisation(user.tenantId);
    const address = await this.pickAddress(user.tenantId, customer.id, customer.name, dto.deliveryAddressId);
    checkWindow(dto.expectedDeliveryFrom, dto.expectedDeliveryTo);
    await this.checkLines(user.tenantId, dto.lines, scope);

    const id = await this.dataSource.transaction(async (manager) => {
      const order = await manager.save(
        manager.create(Order, {
          tenantId: user.tenantId,
          number: await this.sequences.next(user.tenantId, 'ORD', manager),
          branchId: branch.id,
          customerPartnerId: customer.id,
          deliveryAddress: address.copy,
          deliveryContactName: dto.deliveryContactName || address.contactName,
          deliveryContactPhone: dto.deliveryContactPhone ? this.settings.normalisePhone(dto.deliveryContactPhone, org.country) : address.contactPhone,
          orderDate: dto.orderDate ?? today(),
          expectedDeliveryFrom: dto.expectedDeliveryFrom ?? null,
          expectedDeliveryTo: dto.expectedDeliveryTo ?? null,
          currency: org.currency,
          customerReference: dto.customerReference || null,
          note: dto.note || null,
          source,
          createdBy: user.userId,
        }),
      );
      await this.saveLines(manager, user, order, dto.lines, []);
      await this.addHistory(manager, user, order.id, null, OrderStatus.DRAFT);
      return order.id;
    });
    const order = await this.get(user.tenantId, id);
    await this.record(user, 'order.created', id, { number: order.number, total: order.total });
    if (order.discountStatus === 'waiting') await this.discounts.ask(order);
    return order;
  }

  async update(user: AuthUser, id: string, dto: UpdateOrderDto, scope: BranchScope = 'all') {
    const newDiscount = await this.dataSource.transaction(async (manager) => {
      const order = await this.find(manager, user.tenantId, id, scope, true);
      const was = order.discountStatus;
      if (order.status !== OrderStatus.DRAFT) throw OrderErrors.notDraft(order.number, order.status);
      if (dto.deliveryAddressId) {
        const customer = await this.partners.get(user.tenantId, order.customerPartnerId);
        order.deliveryAddress = (await this.pickAddress(user.tenantId, customer.id, customer.name, dto.deliveryAddressId)).copy;
      }
      if (dto.deliveryContactName !== undefined) order.deliveryContactName = dto.deliveryContactName || null;
      if (dto.deliveryContactPhone !== undefined) {
        const country = (await this.settings.getOrganisation(user.tenantId)).country;
        order.deliveryContactPhone = dto.deliveryContactPhone ? this.settings.normalisePhone(dto.deliveryContactPhone, country) : null;
      }
      if (dto.orderDate !== undefined) order.orderDate = dto.orderDate;
      if (dto.expectedDeliveryFrom !== undefined) order.expectedDeliveryFrom = dto.expectedDeliveryFrom;
      if (dto.expectedDeliveryTo !== undefined) order.expectedDeliveryTo = dto.expectedDeliveryTo;
      checkWindow(order.expectedDeliveryFrom ?? undefined, order.expectedDeliveryTo ?? undefined);
      if (dto.customerReference !== undefined) order.customerReference = dto.customerReference || null;
      if (dto.note !== undefined) order.note = dto.note || null;
      if (dto.lines) {
        await this.checkLines(user.tenantId, dto.lines, scope);
        const before = await this.linesOf(manager, user.tenantId, id);
        await manager.delete(OrderLine, { tenantId: user.tenantId, orderId: id });
        await this.saveLines(manager, user, order, dto.lines, before); // also updates the totals
      } else {
        await manager.save(order);
      }
      return order.discountStatus === 'waiting' && was !== 'waiting' ? order : null;
    });
    if (newDiscount) await this.discounts.ask(newDiscount);
    await this.record(user, 'order.updated', id, { fields: Object.keys(dto) });
    return this.get(user.tenantId, id);
  }

  /** Reserves the stock for every line (when Inventory is on). */
  async confirm(user: AuthUser, id: string, scope: BranchScope = 'all') {
    const inventoryOn = await this.settings.isModuleEnabled(user.tenantId, 'inventory');
    let stopped: Order | undefined;
    await this.dataSource.transaction(async (manager) => {
      const order = await this.find(manager, user.tenantId, id, scope, true);
      if (order.status !== OrderStatus.DRAFT) throw OrderErrors.invalidStatus(order.number, order.status, 'confirmed');
      await this.partners.assertActiveCustomer(user.tenantId, order.customerPartnerId);
      const lines = await this.linesOf(manager, user.tenantId, id);
      if (await this.discounts.stops(manager, user, order, lines)) {
        stopped = order;
        throw order.discountStatus === 'refused' ? OrderErrors.discountRefused(order.number) : OrderErrors.discountWaiting(order.number);
      }

      for (const line of lines) {
        await this.products.assertActiveProduct(user.tenantId, line.productId);
        if (!inventoryOn) continue;
        if (!line.shipFromLocationId) throw OrderErrors.shipFromRequired(line.lineNumber);
        await this.locations.assertActiveLocation(user.tenantId, line.shipFromLocationId);
      }
      if (inventoryOn) {
        // Same product + location always locked in the same order, so two orders can't deadlock.
        const sorted = [...lines].sort((a, b) => `${a.productId}|${a.shipFromLocationId}`.localeCompare(`${b.productId}|${b.shipFromLocationId}`));
        for (const line of sorted) {
          line.allocations = await this.stock.reserveFirstExpiry(manager, user, line.productId, line.shipFromLocationId!, line.quantity, {
            onShort: ({ available, product, location, needed }) => OrderErrors.insufficient(line.lineNumber, available, product.unitCode, product.name, location.name, needed),
          });
        }
        await manager.save(lines);
      }
      await this.setStatus(manager, user, order, OrderStatus.CONFIRMED, undefined, { confirmedBy: user.userId, confirmedAt: new Date() });
    }).catch(async (e) => {
      // Not known when it was saved: the price went up, or prices were fixed since.
      if (stopped?.discountStatus === 'none') await this.discounts.ask(stopped);
      throw e;
    });
    await this.record(user, 'order.confirmed', id);
    return this.get(user.tenantId, id);
  }

  async cancel(user: AuthUser, id: string, reason: string | undefined, scope: BranchScope = 'all') {
    if (!reason) throw OrderErrors.cancelReasonRequired();
    await this.dataSource.transaction(async (manager) => {
      const order = await this.find(manager, user.tenantId, id, scope, true);
      if (order.status !== OrderStatus.DRAFT && !OPEN.includes(order.status)) throw OrderErrors.invalidStatus(order.number, order.status, 'cancelled');
      const lines = await this.linesOf(manager, user.tenantId, id);
      if (lines.some((l) => l.quantityDelivered > 0)) throw OrderErrors.hasDeliveries(order.number);

      const held = lines.flatMap((l) => l.allocations.map((a) => ({ productId: l.productId, locationId: l.shipFromLocationId!, batchId: a.batchId, quantity: a.quantity })));
      await this.stock.release(manager, user, held);
      for (const line of lines) line.allocations = [];
      await manager.save(lines);
      await this.setStatus(manager, user, order, OrderStatus.CANCELLED, reason, { cancelledBy: user.userId, cancelledAt: new Date(), cancelReason: reason });
    });
    await this.record(user, 'order.cancelled', id, { reason });
    return this.get(user.tenantId, id);
  }

  // ======================================================== for Shipments

  /**
   * Shipments call this when goods leave. Adds to quantity_shipped and moves a confirmed order to processing.
   * (Using up the reserved batches is done by Shipments through StockService.)
   */
  async recordShipped(manager: EntityManager, user: AuthUser, orderId: string, shipped: { lineId: string; quantity: number }[]) {
    const order = await this.find(manager, user.tenantId, orderId, 'all', true);
    const lines = await this.linesOf(manager, user.tenantId, orderId);
    for (const s of shipped) {
      const line = lines.find((l) => l.id === s.lineId);
      if (line) line.quantityShipped = round3(line.quantityShipped + s.quantity);
    }
    await manager.save(lines);
    if (order.status === OrderStatus.CONFIRMED) await this.setStatus(manager, user, order, OrderStatus.PROCESSING);
  }

  /** Shipments call this on delivery. Moves the order to partially_fulfilled or fulfilled. */
  async recordDelivered(manager: EntityManager, user: AuthUser, orderId: string, delivered: { lineId: string; quantity: number }[]) {
    const order = await this.find(manager, user.tenantId, orderId, 'all', true);
    const lines = await this.linesOf(manager, user.tenantId, orderId);
    for (const d of delivered) {
      const line = lines.find((l) => l.id === d.lineId);
      if (line) line.quantityDelivered = round3(line.quantityDelivered + d.quantity);
    }
    await manager.save(lines);
    const all = lines.every((l) => l.quantityDelivered >= l.quantity);
    const some = lines.some((l) => l.quantityDelivered > 0);
    const next = all ? OrderStatus.FULFILLED : some ? OrderStatus.PARTIALLY_FULFILLED : order.status;
    if (next !== order.status) await this.setStatus(manager, user, order, next);
  }

  // ================================================================ helpers

  private async find(manager: EntityManager, tenantId: string, id: string, scope: BranchScope, lock = false) {
    const order = await manager.findOne(Order, { where: { id, tenantId }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!order || (scope !== 'all' && !scope.includes(order.branchId))) throw OrderErrors.notFound();
    return order;
  }

  private linesOf(manager: EntityManager, tenantId: string, orderId: string) {
    return manager.find(OrderLine, { where: { tenantId, orderId }, order: { lineNumber: 'ASC' } });
  }

  /** Active products, whole numbers where needed, and an active ship-from location in scope when Inventory is on. */
  private async checkLines(tenantId: string, lines: OrderLineDto[], scope: BranchScope) {
    const inventoryOn = await this.settings.isModuleEnabled(tenantId, 'inventory');
    for (const [i, line] of lines.entries()) {
      const product = await this.products.assertActiveProduct(tenantId, line.productId);
      await this.stock.assertQuantity(tenantId, product, line.quantity);
      if (inventoryOn && !line.shipFromLocationId) throw OrderErrors.shipFromRequired(i + 1);
      if (line.shipFromLocationId) await this.locations.assertActiveLocation(tenantId, line.shipFromLocationId, scope);
    }
  }

  /** Saves the lines and the order's totals, and whether it sells below the price. */
  private async saveLines(manager: EntityManager, user: AuthUser, order: Order, lines: OrderLineDto[], before: OrderLine[]) {
    const rows = lines.map((l, i) =>
      manager.create(OrderLine, {
        tenantId: order.tenantId,
        orderId: order.id,
        lineNumber: i + 1,
        productId: l.productId,
        shipFromLocationId: l.shipFromLocationId ?? null,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        lineTotal: round2(l.quantity * l.unitPrice),
        allocations: [],
      }),
    );
    await this.discounts.priced(manager, user, order, rows, before);
    await manager.save(rows);
    order.subtotal = round2(rows.reduce((t, r) => t + r.lineTotal, 0));
    order.total = order.subtotal;
    await manager.save(order);
  }

  /** The chosen address, else the default delivery address, else any delivery address. */
  private async pickAddress(tenantId: string, customerId: string, customerName: string, addressId?: string) {
    let address: PartnerAddress | null;
    if (addressId) {
      address = await this.addresses.findOne({ where: { id: addressId, tenantId, partnerId: customerId } });
      if (!address) throw OrderErrors.addressNotFound();
    } else {
      const all = await this.addresses.find({ where: { tenantId, partnerId: customerId, type: AddressType.DELIVERY } });
      address = all.find((a) => a.isDefault) ?? all[0] ?? null;
      if (!address) throw OrderErrors.addressRequired(customerName);
    }
    const copy: AddressCopy = {
      label: address.label,
      line1: address.line1,
      line2: address.line2,
      city: address.city,
      state: address.state,
      country: address.country,
      postalCode: address.postalCode,
      latitude: address.latitude,
      longitude: address.longitude,
    };
    return { copy, contactName: address.contactName, contactPhone: address.contactPhone };
  }

  private async setStatus(manager: EntityManager, user: AuthUser, order: Order, to: OrderStatus, note?: string, extra: Partial<Order> = {}) {
    const from = order.status;
    Object.assign(order, extra, { status: to });
    await manager.save(order);
    await this.addHistory(manager, user, order.id, from, to, note);
  }

  private addHistory(manager: EntityManager, user: AuthUser, orderId: string, from: string | null, to: string, note?: string) {
    return manager.save(manager.create(OrderStatusHistory, { tenantId: user.tenantId, orderId, fromStatus: from, toStatus: to, changedBy: user.userId, note: note ?? null }));
  }

  private record(user: AuthUser, action: string, id: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'order', entityId: id, details });
  }
}

function checkWindow(from?: string, to?: string) {
  if (from && to && to < from) throw OrderErrors.deliveryWindowInvalid();
}
