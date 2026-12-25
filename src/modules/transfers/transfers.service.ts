/**
 * TransfersService: goods that move between two of the business's own warehouses (TRF-00001). A process sends them when its count is approved, and
 * takes them in when the count at the other end is.
 *
 *   sendNow   transfer_out at the source
 *   receiveIn transfer_in at the destination for what was sent, then transit_loss for any shortfall (needs a reason)
 *
 * Both run inside the caller's transaction. Stock only ever changes through StockService.
 */
import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { MovementType } from '../inventory/entities/stock.entity';
import { InventoryErrors } from '../inventory/inventory.errors';
import { StockService, round3 } from '../inventory/stock.service';
import { LocationsService } from '../locations/locations.service';
import { ProductsService } from '../products/products.service';
import { Transfer, TransferLine, TransferStatus } from './transfer.entity';
import { TransferErrors } from './transfers.errors';

const SOURCE = 'transfer';

export interface NewTransfer {
  sourceLocationId: string;
  destinationLocationId: string;
  note?: string;
  lines: { productId: string; batchId?: string; quantity: number }[];
}

@Injectable()
export class TransfersService {
  constructor(
    private readonly stock: StockService,
    private readonly locations: LocationsService,
    private readonly products: ProductsService,
    private readonly sequences: SequencesService,
  ) {}

  async sendNow(manager: EntityManager, user: AuthUser, dto: NewTransfer): Promise<string> {
    const T = user.tenantId;
    if (dto.sourceLocationId === dto.destinationLocationId) throw TransferErrors.sameLocation();
    const source = await this.locations.assertActiveLocation(T, dto.sourceLocationId);
    const destination = await this.locations.assertActiveLocation(T, dto.destinationLocationId);
    for (const l of dto.lines) {
      const product = await this.products.assertActiveProduct(T, l.productId);
      await this.stock.assertQuantity(T, product, l.quantity);
      if (!product.isBatchTracked && l.batchId) throw InventoryErrors.batchNotTracked(product.name);
      if (product.isBatchTracked && !l.batchId) throw InventoryErrors.batchRequired(product.name);
      if (l.batchId) this.stock.assertBatchUsable(await this.stock.getBatch(manager, T, l.productId, l.batchId));
    }

    const now = new Date();
    const t = await manager.save(
      manager.create(Transfer, {
        tenantId: T, number: await this.sequences.next(T, 'TRF', manager), status: TransferStatus.DISPATCHED, note: dto.note || null,
        sourceLocationId: source.id, sourceBranchId: source.branchId, destinationLocationId: destination.id, destinationBranchId: destination.branchId,
        requestedBy: user.userId, confirmedBy: user.userId, confirmedAt: now, dispatchedBy: user.userId, dispatchedAt: now,
      }),
    );
    await manager.save(dto.lines.map((l, i) => manager.create(TransferLine, { tenantId: T, transferId: t.id, lineNumber: i + 1, productId: l.productId, batchId: l.batchId ?? null, quantityRequested: l.quantity, quantityDispatched: l.quantity })));

    // Reserved first: goods promised to an order can't leave this way.
    const moves = dto.lines.map((l) => ({ productId: l.productId, locationId: source.id, batchId: l.batchId ?? null, quantity: l.quantity }));
    await this.stock.reserve(manager, user, moves);
    await this.stock.apply(manager, user, moves.map((l) => ({ ...l, quantity: -l.quantity, consumeReserved: l.quantity, type: MovementType.TRANSFER_OUT, sourceType: SOURCE, sourceId: t.id })));
    return t.id;
  }

  /** Every line says how much arrived, and why when it is less than what was sent. */
  async receiveIn(manager: EntityManager, user: AuthUser, id: string, given: { lineId: string; quantity: number; shortfallReason?: string }[]) {
    const T = user.tenantId;
    const t = await manager.findOneOrFail(Transfer, { where: { id, tenantId: T }, lock: { mode: 'pessimistic_write' } });
    if (t.status !== TransferStatus.DISPATCHED) throw TransferErrors.notOnTheWay(t.number);
    await this.locations.assertActiveLocation(T, t.destinationLocationId);

    const lines = await manager.find(TransferLine, { where: { tenantId: T, transferId: id }, order: { lineNumber: 'ASC' } });
    for (const l of lines) {
      const sent = l.quantityDispatched ?? 0;
      const got = given.find((g) => g.lineId === l.id);
      const quantity = got?.quantity ?? sent;
      if (quantity > sent) throw TransferErrors.receiveExceeds(l.lineNumber, quantity, sent);
      if (quantity < sent && !got?.shortfallReason) throw TransferErrors.shortfallReasonRequired(l.lineNumber, quantity, sent);
      Object.assign(l, { quantityReceived: quantity, shortfallReason: got?.shortfallReason ?? null });
    }
    // In: everything sent. Then out again: whatever didn't arrive (transit loss).
    const at = { locationId: t.destinationLocationId, sourceType: SOURCE, sourceId: id };
    await this.stock.apply(manager, user, [
      ...lines.map((l) => ({ ...at, productId: l.productId, batchId: l.batchId, quantity: l.quantityDispatched ?? 0, type: MovementType.TRANSFER_IN })),
      ...lines
        .map((l) => ({ ...at, productId: l.productId, batchId: l.batchId, quantity: -round3((l.quantityDispatched ?? 0) - l.quantityReceived!), type: MovementType.TRANSIT_LOSS, reasonCode: 'transit_loss', note: l.shortfallReason }))
        .filter((l) => l.quantity < 0),
    ]);
    await manager.save(lines);
    await manager.save(Object.assign(t, { status: TransferStatus.RECEIVED, receivedBy: user.userId, receivedAt: new Date() }));
  }
}
