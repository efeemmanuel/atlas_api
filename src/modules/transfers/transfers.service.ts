/**
 * TransfersService: moves stock between two of the business's own locations (TRF-00001).
 *
 *   create  draft, at a source location in your scope (destination: any active location)
 *   confirm reserves the stock at the source (batch-tracked lines need a usable batch;
 *           a batch that isn't the first to expire needs a reason)
 *   dispatch transfer_out at the source, using up the reservation; anything not sent is released
 *   receive transfer_in at the destination for what was dispatched, then transit_loss for any
 *           shortfall (needs a reason). Only someone with destination scope can receive.
 *   cancel  draft or confirmed only (releases the reservation)
 *
 * Every step locks the transfer row first and checks its status, so a double click is applied once.
 * Stock only ever changes through StockService.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, FindOptionsWhere, In, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { Batch, MovementType } from '../inventory/entities/stock.entity';
import { InventoryErrors } from '../inventory/inventory.errors';
import { StockQueriesService } from '../inventory/stock-queries.service';
import { ReserveItem, StockService, round3 } from '../inventory/stock.service';
import { LocationsService } from '../locations/locations.service';
import { ProductsService } from '../products/products.service';
import { CreateTransferDto, DispatchTransferDto, ListTransfersQuery, ReceiveTransferDto, TransferLineDto, UpdateTransferDto } from './dto/transfer.dto';
import { Transfer, TransferLine, TransferStatus } from './transfer.entity';
import { TransferErrors } from './transfers.errors';

const SOURCE = 'transfer';

@Injectable()
export class TransfersService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Transfer) private readonly transfers: Repository<Transfer>,
    @InjectRepository(TransferLine) private readonly lines: Repository<TransferLine>,
    private readonly stock: StockService,
    private readonly stockQueries: StockQueriesService,
    private readonly locations: LocationsService,
    private readonly products: ProductsService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================== reads

  /** Transfers where either side is in your branches (or only incoming / outgoing ones). */
  async list(tenantId: string, q: ListTransfersQuery, scope: BranchScope = 'all') {
    const base: FindOptionsWhere<Transfer> = {
      tenantId,
      ...(q.status && { status: q.status }),
      ...(q.sourceLocationId && { sourceLocationId: q.sourceLocationId }),
      ...(q.destinationLocationId && { destinationLocationId: q.destinationLocationId }),
    };
    const sides: FindOptionsWhere<Transfer>[] =
      scope === 'all'
        ? [base]
        : [
            ...(q.direction !== 'incoming' ? [{ ...base, sourceBranchId: In(scope) }] : []),
            ...(q.direction !== 'outgoing' ? [{ ...base, destinationBranchId: In(scope) }] : []),
          ];
    const [data, total] = await this.transfers.findAndCount({ where: sides, order: { createdAt: 'DESC' }, skip: (q.page - 1) * q.limit, take: q.limit });
    return { data, total, page: q.page, limit: q.limit };
  }

  /** The transfer with its lines (and their batch numbers) and how much is still in transit. */
  async get(tenantId: string, id: string, scope: BranchScope = 'all') {
    const transfer = await this.find(this.transfers.manager, tenantId, id, scope);
    const lines = await this.lines.find({ where: { tenantId, transferId: id }, order: { lineNumber: 'ASC' } });
    const batchIds = lines.map((l) => l.batchId).filter((b): b is string => !!b);
    const batches = batchIds.length ? await this.transfers.manager.find(Batch, { where: { tenantId, id: In(batchIds) } }) : [];
    const inTransit =
      transfer.status === TransferStatus.DISPATCHED ? round3(lines.reduce((t, l) => t + (l.quantityDispatched ?? 0), 0)) : 0;
    const withBatch = lines.map((l) => {
      const batch = batches.find((b) => b.id === l.batchId);
      return { ...l, batchNumber: batch?.batchNumber ?? null, batchExpiresAt: batch?.expiresAt ?? null };
    });
    return { ...transfer, inTransit, lines: withBatch };
  }

  // ================================================================= writes

  async create(user: AuthUser, dto: CreateTransferDto, scope: BranchScope = 'all') {
    const id = await this.dataSource.transaction((manager) => this.createIn(manager, user, dto, scope));
    const result = await this.get(user.tenantId, id);
    await this.record(user, 'transfer.created', id, { number: result.number });
    return result;
  }

  private async createIn(manager: EntityManager, user: AuthUser, dto: CreateTransferDto, scope: BranchScope) {
    const { source, destination } = await this.checkLocations(user.tenantId, dto.sourceLocationId, dto.destinationLocationId, scope);
    await this.checkLines(user.tenantId, dto.lines);
    const transfer = await manager.save(
      manager.create(Transfer, {
        tenantId: user.tenantId,
        number: await this.sequences.next(user.tenantId, 'TRF', manager),
        sourceLocationId: source.id,
        destinationLocationId: destination.id,
        sourceBranchId: source.branchId,
        destinationBranchId: destination.branchId,
        expectedArrivalAt: dto.expectedArrivalAt ?? null,
        note: dto.note || null,
        requestedBy: user.userId,
      }),
    );
    await this.saveLines(manager, user.tenantId, transfer.id, dto.lines);
    return transfer.id;
  }

  /** Written, confirmed and sent in one go, inside the caller's transaction: a process whose count was just approved. */
  async sendNow(manager: EntityManager, user: AuthUser, dto: CreateTransferDto): Promise<string> {
    const id = await this.createIn(manager, user, dto, 'all');
    await this.confirmIn(manager, user, id, 'all');
    await this.dispatchIn(manager, user, id, {});
    return id;
  }

  async update(user: AuthUser, id: string, dto: UpdateTransferDto, scope: BranchScope = 'all') {
    await this.dataSource.transaction(async (manager) => {
      const t = await this.findAtSource(manager, user.tenantId, id, scope);
      if (t.status !== TransferStatus.DRAFT) throw TransferErrors.notDraft(t.number, t.status);
      if (dto.sourceLocationId || dto.destinationLocationId) {
        const { source, destination } = await this.checkLocations(user.tenantId, dto.sourceLocationId ?? t.sourceLocationId, dto.destinationLocationId ?? t.destinationLocationId, scope);
        Object.assign(t, { sourceLocationId: source.id, sourceBranchId: source.branchId, destinationLocationId: destination.id, destinationBranchId: destination.branchId });
      }
      if (dto.expectedArrivalAt !== undefined) t.expectedArrivalAt = dto.expectedArrivalAt;
      if (dto.note !== undefined) t.note = dto.note || null;
      await manager.save(t);
      if (dto.lines) {
        await this.checkLines(user.tenantId, dto.lines);
        await manager.delete(TransferLine, { tenantId: user.tenantId, transferId: id });
        await this.saveLines(manager, user.tenantId, id, dto.lines);
      }
    });
    await this.record(user, 'transfer.updated', id, { fields: Object.keys(dto) });
    return this.get(user.tenantId, id);
  }

  /** Reserves the stock at the source. */
  async confirm(user: AuthUser, id: string, scope: BranchScope = 'all') {
    await this.dataSource.transaction((manager) => this.confirmIn(manager, user, id, scope));
    await this.record(user, 'transfer.confirmed', id);
    return this.get(user.tenantId, id);
  }

  private async confirmIn(manager: EntityManager, user: AuthUser, id: string, scope: BranchScope) {
    const t = await this.findAtSource(manager, user.tenantId, id, scope);
    if (t.status !== TransferStatus.DRAFT) throw TransferErrors.invalidStatus(t.number, t.status, 'confirmed');
    await this.locations.assertActiveLocation(user.tenantId, t.sourceLocationId);
    await this.locations.assertActiveLocation(user.tenantId, t.destinationLocationId);

    const lines = await this.linesOf(manager, user.tenantId, id);
    for (const line of lines) {
      const product = await this.products.assertActiveProduct(user.tenantId, line.productId);
      if (!product.isBatchTracked) continue;
      if (!line.batchId) throw InventoryErrors.batchRequired(product.name);
      const batch = await this.stock.getBatch(manager, user.tenantId, product.id, line.batchId);
      this.stock.assertBatchUsable(batch);
      // First expiry first out: a batch that expires later than the first available one needs a reason.
      const first = (await this.stockQueries.suggestBatch(user.tenantId, { productId: product.id, locationId: t.sourceLocationId, quantity: line.quantityRequested })).suggestions[0];
      const expiresLater = first && (first.expiresAt ?? '9999-12-31') < (batch.expiresAt ?? '9999-12-31');
      if (expiresLater && !line.batchOverrideReason) throw TransferErrors.batchOverrideReasonRequired(product.name, first.batchNumber);
    }

    await this.stock.reserve(manager, user, lines.map((l) => this.reserveItem(t, l, l.quantityRequested)));
    for (const line of lines) line.quantityReserved = line.quantityRequested;
    await manager.save(lines);
    Object.assign(t, { status: TransferStatus.CONFIRMED, confirmedBy: user.userId, confirmedAt: new Date() });
    await manager.save(t);
  }

  /** Stock leaves the source. Lines left out of the body go in full. */
  async dispatch(user: AuthUser, id: string, dto: DispatchTransferDto, scope: BranchScope = 'all') {
    await this.dataSource.transaction((manager) => this.dispatchIn(manager, user, id, dto, scope));
    await this.record(user, 'transfer.dispatched', id);
    return this.get(user.tenantId, id);
  }

  /**
   * The dispatch itself, inside the caller's transaction. Shipments call it with `fromShipment`;
   * a transfer carried by a shipment can't be dispatched any other way.
   */
  async dispatchIn(manager: EntityManager, user: AuthUser, id: string, dto: DispatchTransferDto, scope: BranchScope = 'all', fromShipment?: string) {
    {
      const t = await this.findAtSource(manager, user.tenantId, id, scope);
      if (t.status !== TransferStatus.CONFIRMED) throw TransferErrors.invalidStatus(t.number, t.status, 'dispatched');
      if (t.shipmentId && t.shipmentId !== fromShipment) throw TransferErrors.linkedToShipment(t.number);
      const lines = await this.linesOf(manager, user.tenantId, id);
      const sent = this.quantities(lines, dto.lines, (l) => l.quantityRequested);

      for (const line of lines) {
        const qty = sent.get(line.id)!;
        if (qty > line.quantityRequested) throw TransferErrors.dispatchExceeds(line.lineNumber, qty, line.quantityRequested);
        if (line.batchId && qty > 0) this.stock.assertBatchUsable(await this.stock.getBatch(manager, user.tenantId, line.productId, line.batchId));
      }

      // Release what won't be sent, then take what is sent out of the (still reserved) rest.
      await this.stock.release(manager, user, lines.filter((l) => sent.get(l.id)! < l.quantityReserved).map((l) => this.reserveItem(t, l, l.quantityReserved - sent.get(l.id)!)));
      await this.stock.apply(
        manager,
        user,
        lines.map((l) => ({
          productId: l.productId,
          locationId: t.sourceLocationId,
          batchId: l.batchId,
          quantity: -sent.get(l.id)!,
          consumeReserved: Math.min(sent.get(l.id)!, l.quantityReserved),
          type: MovementType.TRANSFER_OUT,
          sourceType: SOURCE,
          sourceId: id,
        })),
      );
      for (const line of lines) Object.assign(line, { quantityDispatched: sent.get(line.id)!, quantityReserved: 0 });
      await manager.save(lines);
      Object.assign(t, { status: TransferStatus.DISPATCHED, dispatchedBy: user.userId, dispatchedAt: new Date() });
      await manager.save(t);
    }
  }

  /** Shipments: link (or unlink with null) the shipment that carries this transfer. */
  async setShipment(manager: EntityManager, tenantId: string, id: string, shipmentId: string | null) {
    await manager.update(Transfer, { id, tenantId }, { shipmentId });
  }

  /** Stock arrives at the destination. Lines left out of the body arrive in full. */
  async receive(user: AuthUser, id: string, dto: ReceiveTransferDto, receiveScope: BranchScope, viewScope: BranchScope) {
    await this.dataSource.transaction((manager) => this.receiveIn(manager, user, id, dto, receiveScope, viewScope));
    await this.record(user, 'transfer.received', id);
    return this.get(user.tenantId, id);
  }

  /** The receipt itself, inside the caller's transaction (chain of custody calls this). */
  async receiveIn(manager: EntityManager, user: AuthUser, id: string, dto: ReceiveTransferDto, receiveScope: BranchScope = 'all', viewScope: BranchScope = 'all') {
    {
      const t = await this.find(manager, user.tenantId, id, viewScope, true);
      if (receiveScope !== 'all' && !receiveScope.includes(t.destinationBranchId)) {
        const destination = await this.locations.get(user.tenantId, t.destinationLocationId);
        throw TransferErrors.notDestinationScope(destination.name);
      }
      if (t.status !== TransferStatus.DISPATCHED) throw TransferErrors.invalidStatus(t.number, t.status, 'received');
      await this.locations.assertActiveLocation(user.tenantId, t.destinationLocationId);

      const lines = await this.linesOf(manager, user.tenantId, id);
      const got = this.quantities(lines, dto.lines, (l) => l.quantityDispatched ?? 0);
      const reasons = new Map((dto.lines ?? []).map((l) => [l.lineId, l.shortfallReason]));
      for (const line of lines) {
        const dispatched = line.quantityDispatched ?? 0;
        const qty = got.get(line.id)!;
        if (qty > dispatched) throw TransferErrors.receiveExceeds(line.lineNumber, qty, dispatched);
        if (qty < dispatched && !reasons.get(line.id)) throw TransferErrors.shortfallReasonRequired(line.lineNumber, qty, dispatched);
      }

      // In: everything dispatched. Then out again: whatever didn't arrive (transit loss).
      await this.stock.apply(manager, user, [
        ...lines.map((l) => ({ productId: l.productId, locationId: t.destinationLocationId, batchId: l.batchId, quantity: l.quantityDispatched ?? 0, type: MovementType.TRANSFER_IN, sourceType: SOURCE, sourceId: id })),
        ...lines
          .filter((l) => got.get(l.id)! < (l.quantityDispatched ?? 0))
          .map((l) => ({
            productId: l.productId,
            locationId: t.destinationLocationId,
            batchId: l.batchId,
            quantity: -round3((l.quantityDispatched ?? 0) - got.get(l.id)!),
            type: MovementType.TRANSIT_LOSS,
            sourceType: SOURCE,
            sourceId: id,
            reasonCode: 'transit_loss',
            note: reasons.get(l.id) ?? null,
          })),
      ]);
      for (const line of lines) Object.assign(line, { quantityReceived: got.get(line.id)!, shortfallReason: reasons.get(line.id) ?? null });
      await manager.save(lines);
      Object.assign(t, { status: TransferStatus.RECEIVED, receivedBy: user.userId, receivedAt: new Date() });
      await manager.save(t);
    }
  }

  /** Draft or confirmed only. A confirmed transfer gives its reserved stock back. */
  async cancel(user: AuthUser, id: string, reason: string | undefined, scope: BranchScope = 'all') {
    if (!reason) throw TransferErrors.cancelReasonRequired();
    await this.dataSource.transaction(async (manager) => {
      const t = await this.findAtSource(manager, user.tenantId, id, scope);
      if (t.status !== TransferStatus.DRAFT && t.status !== TransferStatus.CONFIRMED) throw TransferErrors.invalidStatus(t.number, t.status, 'cancelled');
      if (t.status === TransferStatus.CONFIRMED) {
        const lines = await this.linesOf(manager, user.tenantId, id);
        await this.stock.release(manager, user, lines.map((l) => this.reserveItem(t, l, l.quantityReserved)));
        for (const line of lines) line.quantityReserved = 0;
        await manager.save(lines);
      }
      Object.assign(t, { status: TransferStatus.CANCELLED, cancelledBy: user.userId, cancelledAt: new Date(), cancelReason: reason });
      await manager.save(t);
    });
    await this.record(user, 'transfer.cancelled', id, { reason });
    return this.get(user.tenantId, id);
  }

  // ================================================================ helpers

  /** Visible if either side is in scope; locked when inside a transaction step. */
  private async find(manager: EntityManager, tenantId: string, id: string, scope: BranchScope, lock = false) {
    const t = await manager.findOne(Transfer, { where: { id, tenantId }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!t || (scope !== 'all' && !scope.includes(t.sourceBranchId) && !scope.includes(t.destinationBranchId))) throw TransferErrors.notFound();
    return t;
  }

  /** Source-side steps (edit, confirm, dispatch, cancel): the source must be in scope. */
  private async findAtSource(manager: EntityManager, tenantId: string, id: string, scope: BranchScope) {
    const t = await this.find(manager, tenantId, id, scope, true);
    if (scope !== 'all' && !scope.includes(t.sourceBranchId)) throw TransferErrors.notFound();
    return t;
  }

  private linesOf(manager: EntityManager, tenantId: string, transferId: string) {
    return manager.find(TransferLine, { where: { tenantId, transferId }, order: { lineNumber: 'ASC' } });
  }

  private async checkLocations(tenantId: string, sourceId: string, destinationId: string, scope: BranchScope) {
    if (sourceId === destinationId) throw TransferErrors.sameLocation();
    const source = await this.locations.assertActiveLocation(tenantId, sourceId, scope);
    const destination = await this.locations.assertActiveLocation(tenantId, destinationId);
    return { source, destination };
  }

  private async checkLines(tenantId: string, lines: TransferLineDto[]) {
    for (const line of lines) {
      const product = await this.products.assertActiveProduct(tenantId, line.productId);
      await this.stock.assertQuantity(tenantId, product, line.quantity);
      if (!product.isBatchTracked && line.batchId) throw InventoryErrors.batchNotTracked(product.name);
    }
  }

  private saveLines(manager: EntityManager, tenantId: string, transferId: string, lines: TransferLineDto[]) {
    return manager.save(
      lines.map((l, i) =>
        manager.create(TransferLine, {
          tenantId,
          transferId,
          lineNumber: i + 1,
          productId: l.productId,
          batchId: l.batchId ?? null,
          quantityRequested: l.quantity,
          batchOverrideReason: l.batchOverrideReason ?? null,
        }),
      ),
    );
  }

  /** Quantity per line from the body; lines not mentioned get the default. Unknown line ids are refused. */
  private quantities(lines: TransferLine[], given: { lineId: string; quantity: number }[] | undefined, fallback: (l: TransferLine) => number) {
    const result = new Map(lines.map((l) => [l.id, fallback(l)]));
    for (const g of given ?? []) {
      if (!result.has(g.lineId)) throw TransferErrors.unknownLine(g.lineId);
      result.set(g.lineId, g.quantity);
    }
    return result;
  }

  private reserveItem(t: Transfer, l: TransferLine, quantity: number): ReserveItem {
    return { productId: l.productId, locationId: t.sourceLocationId, batchId: l.batchId, quantity };
  }

  private record(user: AuthUser, action: string, id: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'transfer', entityId: id, details });
  }
}
