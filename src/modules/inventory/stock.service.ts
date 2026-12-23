/**
 * StockService: the ONLY code allowed to write stock_movements and stock_balances.
 * Receipts, adjustments, and later Orders, Transfers, Production and Shipments all call apply().
 *
 * How every stock change works (inside the caller's transaction):
 *   1. Make sure a balance row exists for each product + location + batch.
 *   2. Lock those rows (SELECT ... FOR UPDATE), always in the same order so two requests can't deadlock.
 *   3. Check there is enough available stock for every removal.
 *   4. Insert the movement rows (the ledger) and update the balances.
 * If anything throws, the caller's transaction rolls back and nothing is saved.
 *
 * Also here: batch rules shared by every document (find or create a batch, expiry, recall).
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, IsNull, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { Location } from '../locations/entities/location.entity';
import { Product } from '../products/entities/product.entity';
import { ProductsService } from '../products/products.service';
import { Batch, BatchStatus, MovementType, StockBalance, StockMovement } from './entities/stock.entity';
import { IncomingLineDto } from './dto/inventory.dto';
import { InventoryErrors } from './inventory.errors';

export interface StockChange {
  productId: string;
  locationId: string;
  batchId: string | null;
  /** Positive adds, negative removes. Ignored when setTo is given. */
  quantity: number;
  /** Counts: set on-hand to this; the movement is the difference. */
  setTo?: number;
  type: MovementType;
  sourceType: string;
  sourceId: string;
  reasonCode?: string | null;
  note?: string | null;
  reversesMovementId?: string | null;
  occurredAt?: Date;
  /** Uses up this much of an earlier reservation first (e.g. a confirmed transfer being dispatched). */
  consumeReserved?: number;
}

/** Stock held for a document (a transfer line now, an order line later). */
export interface ReserveItem {
  productId: string;
  locationId: string;
  batchId: string | null;
  quantity: number;
}

/** Details passed to onShort so callers can give their own error (e.g. VOID_WOULD_GO_NEGATIVE). */
export interface ShortInfo {
  product: Product;
  location: Location;
  available: number;
  needed: number;
}

export interface ApplyOptions {
  /** Error to throw when a removal is more than what's available. Default: STOCK_INSUFFICIENT. */
  onShort?: (info: ShortInfo) => Error;
}

/** Round to the 3 decimals the database keeps (avoids 0.1 + 0.2 = 0.30000000000000004). */
export const round3 = (n: number) => Math.round(n * 1000) / 1000;
export const today = () => new Date().toISOString().slice(0, 10);

const keyOf = (c: { productId: string; locationId: string; batchId: string | null }) => `${c.productId}|${c.locationId}|${c.batchId ?? ''}`;

/** What a committed transaction changed, for checks that run after the commit (e.g. Alerts). */
export interface StockChangedNote {
  tenantId: string;
  /** product|location pairs whose balance changed (reservations included). */
  pairs: { productId: string; locationId: string }[];
  movements: StockMovement[];
}

/**
 * Leaves a note on the transaction (TypeORM's queryRunner.data). Readers pick it up in a subscriber's
 * afterTransactionCommit, so nothing they do can undo or slow down the stock change itself.
 */
function noteStockChanged(manager: EntityManager, tenantId: string, changes: { productId: string; locationId: string }[], movements: StockMovement[]) {
  const data = manager.queryRunner?.data as { stockChanged?: StockChangedNote[] } | undefined;
  if (!data) return;
  const pairs = [...new Map(changes.map((c) => [`${c.productId}|${c.locationId}`, { productId: c.productId, locationId: c.locationId }])).values()];
  (data.stockChanged ??= []).push({ tenantId, pairs, movements });
}

@Injectable()
export class StockService {
  constructor(
    private readonly products: ProductsService,
    @InjectRepository(Batch) private readonly batches: Repository<Batch>,
    private readonly audit: AuditService,
  ) {}

  /** Applies the changes and returns the movements written (changes of 0 write nothing). */
  async apply(manager: EntityManager, user: AuthUser, changes: StockChange[], options: ApplyOptions = {}): Promise<StockMovement[]> {
    if (changes.length === 0) return [];
    const tenantId = user.tenantId;

    const { balances, productOf, locationOf } = await this.lock(manager, tenantId, changes);

    // 3: work out each change against the locked balances.
    const movements: Partial<StockMovement>[] = [];
    for (const c of changes) {
      const balance = balances.get(keyOf(c))!;
      if (c.consumeReserved) balance.reserved = round3(Math.max(balance.reserved - c.consumeReserved, 0));
      const change = round3(c.setTo !== undefined ? c.setTo - balance.onHand : c.quantity);
      if (change === 0) continue;
      const available = round3(balance.onHand - balance.reserved);
      if (change < 0 && available + change < 0) {
        const info = { product: productOf(c.productId), location: locationOf(c.locationId), available: Math.max(available, 0), needed: -change };
        throw options.onShort ? options.onShort(info) : InventoryErrors.insufficient(info.available, info.product.unitCode, info.product.name, info.location.name, info.needed);
      }
      balance.onHand = round3(balance.onHand + change);
      movements.push({
        tenantId,
        productId: c.productId,
        locationId: c.locationId,
        branchId: locationOf(c.locationId).branchId,
        batchId: c.batchId,
        type: c.type,
        quantity: change,
        sourceType: c.sourceType,
        sourceId: c.sourceId,
        reasonCode: c.reasonCode ?? null,
        note: c.note ?? null,
        reversesMovementId: c.reversesMovementId ?? null,
        occurredAt: c.occurredAt ?? new Date(),
        createdBy: user.userId,
      });
    }

    // 4: ledger rows + balances.
    const saved = movements.length ? await manager.save(StockMovement, movements as StockMovement[]) : [];
    for (const balance of balances.values()) {
      await manager.update(StockBalance, { id: balance.id }, { onHand: balance.onHand, reserved: balance.reserved });
    }
    noteStockChanged(manager, tenantId, changes, saved);
    return saved;
  }

  /**
   * Holds stock so nobody else can take it: reserved goes up, available goes down.
   * Refused (STOCK_INSUFFICIENT, or onShort) if not enough is available.
   */
  async reserve(manager: EntityManager, user: AuthUser, items: ReserveItem[], options: ApplyOptions = {}) {
    if (items.length === 0) return;
    const { balances, productOf, locationOf } = await this.lock(manager, user.tenantId, items);
    for (const item of items) {
      const balance = balances.get(keyOf(item))!;
      const available = round3(balance.onHand - balance.reserved);
      if (item.quantity > available) {
        const info = { product: productOf(item.productId), location: locationOf(item.locationId), available: Math.max(available, 0), needed: item.quantity };
        throw options.onShort ? options.onShort(info) : InventoryErrors.insufficient(info.available, info.product.unitCode, info.product.name, info.location.name, info.needed);
      }
      balance.reserved = round3(balance.reserved + item.quantity);
    }
    for (const balance of balances.values()) await manager.update(StockBalance, { id: balance.id }, { reserved: balance.reserved });  noteStockChanged(manager, user.tenantId, items, []);
  }

  /**
   * Reserves `quantity` of a product at a location, taking batches first expiry first
   * (expired and recalled batches skipped). Locks all the product's balance rows there first,
   * so two orders can never take the same units. Returns which batches were held.
   */
  async reserveFirstExpiry(
    manager: EntityManager,
    user: AuthUser,
    productId: string,
    locationId: string,
    quantity: number,
    options: ApplyOptions = {},
  ): Promise<{ batchId: string | null; quantity: number }[]> {
    const tenantId = user.tenantId;
    const rows = await manager.find(StockBalance, { where: { tenantId, productId, locationId }, order: { batchId: 'ASC' }, lock: { mode: 'pessimistic_write' } });
    const batchIds = rows.map((r) => r.batchId).filter((id): id is string => !!id);
    const batches = batchIds.length ? await manager.find(Batch, { where: { tenantId, id: In(batchIds) } }) : [];
    const batchOf = (id: string | null) => batches.find((b) => b.id === id);
    const day = today();

    const usable = rows
      .filter((r) => {
        if (!r.batchId) return true;
        const b = batchOf(r.batchId)!;
        return b.status === BatchStatus.ACTIVE && (!b.expiresAt || b.expiresAt >= day);
      })
      .sort((a, b) => (batchOf(a.batchId)?.expiresAt ?? '9999-12-31').localeCompare(batchOf(b.batchId)?.expiresAt ?? '9999-12-31'));

    const available = round3(usable.reduce((t, r) => t + Math.max(r.onHand - r.reserved, 0), 0));
    if (quantity > available) {
      const [product, location] = await Promise.all([manager.findOneByOrFail(Product, { id: productId, tenantId }), manager.findOneByOrFail(Location, { id: locationId, tenantId })]);
      const info = { product, location, available, needed: quantity };
      throw options.onShort ? options.onShort(info) : InventoryErrors.insufficient(available, product.unitCode, product.name, location.name, quantity);
    }

    const held: { batchId: string | null; quantity: number }[] = [];
    let left = quantity;
    for (const row of usable) {
      if (left <= 0) break;
      const take = round3(Math.min(left, Math.max(row.onHand - row.reserved, 0)));
      if (take <= 0) continue;
      await manager.update(StockBalance, { id: row.id }, { reserved: round3(row.reserved + take) });
      held.push({ batchId: row.batchId, quantity: take });
      left = round3(left - take);
    }
    noteStockChanged(manager, user.tenantId, [{ productId, locationId }], []);
    return held;
  }

  /** Gives held stock back (e.g. a confirmed transfer is cancelled). Never takes reserved below zero. */
  async release(manager: EntityManager, user: AuthUser, items: ReserveItem[]) {
    if (items.length === 0) return;
    const { balances } = await this.lock(manager, user.tenantId, items);
    for (const item of items) {
      const balance = balances.get(keyOf(item))!;
      balance.reserved = round3(Math.max(balance.reserved - item.quantity, 0));
    }
    for (const balance of balances.values()) await manager.update(StockBalance, { id: balance.id }, { reserved: balance.reserved });  noteStockChanged(manager, user.tenantId, items, []);
  }

  /**
   * Makes sure a balance row exists for each product + location + batch, then locks them
   * (SELECT ... FOR UPDATE) in a fixed, sorted order so two requests can never deadlock.
   */
  private async lock(manager: EntityManager, tenantId: string, items: { productId: string; locationId: string; batchId: string | null }[]) {
    const [products, locations] = await Promise.all([
      manager.find(Product, { where: { tenantId, id: In([...new Set(items.map((c) => c.productId))]) } }),
      manager.find(Location, { where: { tenantId, id: In([...new Set(items.map((c) => c.locationId))]) } }),
    ]);
    const productOf = (id: string) => products.find((p) => p.id === id)!;
    const locationOf = (id: string) => locations.find((l) => l.id === id)!;

    const keys = [...new Map(items.map((c) => [keyOf(c), c])).entries()].sort(([a], [b]) => a.localeCompare(b));
    await manager
      .createQueryBuilder()
      .insert()
      .into(StockBalance)
      .values(keys.map(([, c]) => ({ tenantId, productId: c.productId, locationId: c.locationId, batchId: c.batchId, branchId: locationOf(c.locationId).branchId })))
      .orIgnore() // already there: fine
      .execute();
    const balances = new Map<string, StockBalance>();
    for (const [key, c] of keys) {
      const row = await manager.findOne(StockBalance, {
        where: { tenantId, productId: c.productId, locationId: c.locationId, batchId: c.batchId ?? IsNull() },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row) throw InventoryErrors.stockConflict();
      balances.set(key, row);
    }
    return { balances, productOf, locationOf };
  }

  // ================================================================ batches

  /**
   * Checks a line that brings stock in, without touching the database (used for drafts too):
   * active product, whole numbers where the unit needs them, batch and expiry where required.
   */
  async checkIncomingLine(tenantId: string, line: IncomingLineDto): Promise<Product> {
    const product = await this.products.assertActiveProduct(tenantId, line.productId);
    await this.assertQuantity(tenantId, product, line.quantity);
    if (!product.isBatchTracked) {
      if (line.batchNumber) throw InventoryErrors.batchNotTracked(product.name);
      return product;
    }
    if (!line.batchNumber) throw InventoryErrors.batchRequired(product.name);
    if (product.hasExpiry && !line.expiresAt) throw InventoryErrors.expiryRequired(product.name);
    return product;
  }

  /** Refuses decimals for units like CTN or PCS. */
  async assertQuantity(tenantId: string, product: Product, quantity: number) {
    if (!(quantity > 0)) throw InventoryErrors.quantityInvalid();
    const unit = await this.products.findUnit(tenantId, product.unitCode);
    if (!unit.allowsDecimals && !Number.isInteger(quantity)) throw InventoryErrors.wholeNumbersOnly(product.name, product.unitCode);
  }

  /**
   * The batch for an incoming line: the existing one (its expiry must match) or a new one.
   * Returns null for products without batches.
   */
  async resolveIncomingBatch(manager: EntityManager, tenantId: string, product: Product, line: IncomingLineDto): Promise<Batch | null> {
    if (!product.isBatchTracked || !line.batchNumber) return null;
    const where = { tenantId, productId: product.id, batchNumber: line.batchNumber };
    let batch = await manager.findOne(Batch, { where });
    if (!batch) {
      await manager
        .createQueryBuilder()
        .insert()
        .into(Batch)
        .values({ ...where, manufacturedAt: line.manufacturedAt ?? null, expiresAt: line.expiresAt ?? null })
        .orIgnore() // someone created it at the same moment: use theirs (checked below)
        .execute();
      batch = (await manager.findOne(Batch, { where }))!;
    }
    if (line.expiresAt && line.expiresAt !== batch.expiresAt) {
      throw InventoryErrors.batchDetailsMismatch(batch.batchNumber, batch.expiresAt, line.expiresAt);
    }
    if (batch.status === BatchStatus.RECALLED) throw InventoryErrors.batchRecalled(batch.batchNumber);
    return batch;
  }

  /** For anything that reserves or ships stock: the batch must not be recalled or expired on `date`. */
  assertBatchUsable(batch: Batch, date = today()) {
    if (batch.status === BatchStatus.RECALLED) throw InventoryErrors.batchRecalled(batch.batchNumber);
    if (batch.expiresAt && batch.expiresAt < date) throw InventoryErrors.batchExpired(batch.batchNumber, batch.expiresAt);
  }

  /** An existing batch of this product (for adjustments, which never create batches). */
  async getBatch(manager: EntityManager, tenantId: string, productId: string, batchId: string): Promise<Batch> {
    const batch = await manager.findOne(Batch, { where: { id: batchId, tenantId, productId } });
    if (!batch) throw InventoryErrors.batchNotFound();
    return batch;
  }

  /** Blocks a batch everywhere: it can't be received, reserved or shipped again. */
  async recall(user: AuthUser, batchId: string, reason: string): Promise<Batch> {
    const batch = await this.batches.findOne({ where: { id: batchId, tenantId: user.tenantId } });
    if (!batch) throw InventoryErrors.batchNotFound();
    if (batch.status === BatchStatus.RECALLED) throw InventoryErrors.batchAlreadyRecalled(batch.batchNumber);
    Object.assign(batch, { status: BatchStatus.RECALLED, recallReason: reason });
    const saved = await this.batches.save(batch);
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'batch.recalled', entityType: 'batch', entityId: batchId, details: { batchNumber: batch.batchNumber, reason } });
    return saved;
  }
}
