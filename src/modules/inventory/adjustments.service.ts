/**
 * Stock adjustments (ADJ-00001), posted at once, and opening balances.
 *
 *   count   counted quantity per line; the difference from on-hand is written
 *   damage  removes the quantity
 *   loss    removes the quantity
 *   found   adds the quantity
 *   opening first stock at a location, once (POST /stock/opening-balances)
 *
 * Every adjustment needs a reason from the business's list (defaults are created the first time).
 * Stock can never go below zero.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, FindOptionsWhere, In, QueryFailedError, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { Location } from '../locations/entities/location.entity';
import { LocationsService } from '../locations/locations.service';
import { Product } from '../products/entities/product.entity';
import { ProductsService } from '../products/products.service';
import { CreateAdjustmentDto, CreateReasonDto, ListAdjustmentsQuery, OpeningBalancesDto, UpdateReasonDto } from './dto/inventory.dto';
import { AdjustmentReason, AdjustmentType, StockAdjustment, StockAdjustmentLine } from './entities/documents.entity';
import { MovementType, StockMovement } from './entities/stock.entity';
import { byProduct, cameInAt, leaveOutCosts } from './cost-prices';
import { InventoryErrors } from './inventory.errors';
import { ApplyOptions, StockChange, StockService } from './stock.service';

export const DEFAULT_REASONS = ['Stock count', 'Damaged', 'Expired', 'Theft or loss', 'Found', 'Data entry correction'];
const SOURCE = 'stock_adjustment';

@Injectable()
export class AdjustmentsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(StockAdjustment) private readonly adjustments: Repository<StockAdjustment>,
    @InjectRepository(StockAdjustmentLine) private readonly lines: Repository<StockAdjustmentLine>,
    @InjectRepository(AdjustmentReason) private readonly reasons: Repository<AdjustmentReason>,
    private readonly stock: StockService,
    private readonly locations: LocationsService,
    private readonly products: ProductsService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================ reasons

  /** The business's reasons, creating the defaults the first time. */
  async listReasons(tenantId: string): Promise<AdjustmentReason[]> {
    let rows = await this.reasons.find({ where: { tenantId }, order: { name: 'ASC' } });
    if (rows.length === 0) {
      await this.reasons.createQueryBuilder().insert().values(DEFAULT_REASONS.map((name) => ({ tenantId, name }))).orIgnore().execute();
      rows = await this.reasons.find({ where: { tenantId }, order: { name: 'ASC' } });
    }
    return rows;
  }

  /** For who doesn't pick one: the reason that comes with Atlas, or the first there is. */
  async usualReason(tenantId: string, type: AdjustmentType): Promise<string | undefined> {
    const name = { [AdjustmentType.DAMAGE]: 'Damaged', [AdjustmentType.LOSS]: 'Theft or loss' }[type as string] ?? 'Stock count';
    const rows = await this.listReasons(tenantId);
    return (rows.find((r) => r.name === name) ?? rows[0])?.id;
  }

  async createReason(user: AuthUser, dto: CreateReasonDto) {
    await this.assertReasonNameFree(user.tenantId, dto.name);
    const reason = await this.saveReason(this.reasons.create({ tenantId: user.tenantId, name: dto.name }));
    await this.record(user, 'adjustment_reason.created', 'adjustment_reason', reason.id, { name: reason.name });
    return reason;
  }

  async updateReason(user: AuthUser, id: string, dto: UpdateReasonDto) {
    const reason = await this.reasons.findOne({ where: { id, tenantId: user.tenantId } });
    if (!reason) throw InventoryErrors.reasonNotFound();
    if (dto.name && dto.name.toLowerCase() !== reason.name.toLowerCase()) await this.assertReasonNameFree(user.tenantId, dto.name);
    if (dto.name !== undefined) reason.name = dto.name;
    if (dto.isActive !== undefined) reason.isActive = dto.isActive;
    const saved = await this.saveReason(reason);
    await this.record(user, 'adjustment_reason.updated', 'adjustment_reason', id, { ...dto });
    return saved;
  }

  // ================================================================== reads

  async list(tenantId: string, query: ListAdjustmentsQuery, scope: BranchScope = 'all') {
    const where: FindOptionsWhere<StockAdjustment> = {
      tenantId,
      ...(scope !== 'all' && { branchId: In(scope) }),
      ...(query.locationId && { locationId: query.locationId }),
      ...(query.type && { type: query.type }),
    };
    const [data, total] = await this.adjustments.findAndCount({ where, order: { createdAt: 'DESC' }, skip: (query.page - 1) * query.limit, take: query.limit });
    return { data, total, page: query.page, limit: query.limit };
  }

  async get(tenantId: string, id: string, scope: BranchScope = 'all') {
    const adjustment = await this.adjustments.findOne({ where: { id, tenantId } });
    if (!adjustment || (scope !== 'all' && !scope.includes(adjustment.branchId))) throw InventoryErrors.adjustmentNotFound();
    const lines = await this.lines.find({ where: { tenantId, adjustmentId: id }, order: { createdAt: 'ASC' } });
    return { ...adjustment, lines };
  }

  // ================================================================= writes

  /** The warehouse, the reason and every line are right for this kind of adjustment. */
  async check(user: AuthUser, dto: CreateAdjustmentDto, scope: BranchScope = 'all') {
    const location = await this.locations.assertActiveLocation(user.tenantId, dto.locationId, scope);
    if (!dto.reasonId) throw InventoryErrors.reasonRequired();
    const reason = await this.reasons.findOne({ where: { id: dto.reasonId, tenantId: user.tenantId, isActive: true } });
    if (!reason) throw InventoryErrors.reasonNotFound();

    // Check every line before opening the transaction.
    const seen = new Set<string>();
    for (const line of dto.lines) {
      const product = await this.products.get(user.tenantId, line.productId); // inactive products can still be adjusted (e.g. written off)
      if (product.isBatchTracked && !line.batchId) throw InventoryErrors.batchRequired(product.name);
      if (!product.isBatchTracked && line.batchId) throw InventoryErrors.batchNotTracked(product.name);
      const key = `${line.productId}|${line.batchId ?? ''}`;
      if (seen.has(key)) throw InventoryErrors.duplicateLine(product.name);
      seen.add(key);
      if (dto.type === AdjustmentType.COUNT) {
        if (line.countedQuantity === undefined) throw InventoryErrors.countedRequired();
        if (line.countedQuantity > 0) await this.stock.assertQuantity(user.tenantId, product, line.countedQuantity);
      } else {
        if (line.quantity === undefined) throw InventoryErrors.quantityInvalid();
        await this.stock.assertQuantity(user.tenantId, product, line.quantity);
      }
    }

    return { location, reason };
  }

  async create(user: AuthUser, dto: CreateAdjustmentDto, scope: BranchScope = 'all') {
    const { location, reason } = await this.check(user, dto, scope);
    const sign = dto.type === AdjustmentType.FOUND ? 1 : -1;
    const id = await this.dataSource.transaction(async (manager) => {
      for (const line of dto.lines) if (line.batchId) await this.stock.getBatch(manager, user.tenantId, line.productId, line.batchId);

      const adjustment = await manager.save(
        manager.create(StockAdjustment, {
          tenantId: user.tenantId,
          number: await this.sequences.next(user.tenantId, 'ADJ', manager),
          locationId: location.id,
          branchId: location.branchId,
          type: dto.type,
          reasonId: reason.id,
          note: dto.note || null,
          createdBy: user.userId,
        }),
      );
      const changes: StockChange[] = dto.lines.map((l) => ({
        productId: l.productId,
        locationId: location.id,
        batchId: l.batchId ?? null,
        quantity: dto.type === AdjustmentType.COUNT ? 0 : sign * l.quantity!,
        ...(dto.type === AdjustmentType.COUNT && { setTo: l.countedQuantity }),
        type: MovementType.ADJUSTMENT,
        sourceType: SOURCE,
        sourceId: adjustment.id,
        reasonCode: reason.name,
        note: dto.note ?? null,
      }));
      const movements = await this.stock.apply(manager, user, changes, {
        onShort: ({ product }) => InventoryErrors.negativeNotAllowed(product.name, location.name),
      });
      await this.saveLines(manager, user.tenantId, adjustment.id, dto.lines.map((l) => ({ ...l, countedQuantity: l.countedQuantity ?? null })), movements);
      return adjustment.id;
    });

    const result = await this.get(user.tenantId, id);
    await this.record(user, 'stock_adjustment.posted', 'stock_adjustment', id, { number: result.number, type: dto.type, reason: reason.name });
    return result;
  }

  /** What an approved stock count puts right, inside the caller's transaction. Null when everything matched. */
  async fromCount(
    manager: EntityManager,
    user: AuthUser,
    count: { locationId: string; branchId: string; number: string; lines: { productId: string; batchId: string | null; counted: number; change: number }[] },
    onShort: NonNullable<ApplyOptions['onShort']>,
  ): Promise<string | null> {
    if (count.lines.every((l) => l.change === 0)) return null;
    const reason = (await this.listReasons(user.tenantId)).find((r) => r.name === DEFAULT_REASONS[0]);
    const note = `Approved count ${count.number}`;
    const adjustment = await manager.save(
      manager.create(StockAdjustment, { tenantId: user.tenantId, number: await this.sequences.next(user.tenantId, 'ADJ', manager), locationId: count.locationId, branchId: count.branchId, type: AdjustmentType.COUNT, reasonId: reason?.id ?? null, note, createdBy: user.userId }),
    );
    const changes: StockChange[] = count.lines.filter((l) => l.change !== 0).map((l) => ({ productId: l.productId, locationId: count.locationId, batchId: l.batchId, quantity: l.change, type: MovementType.ADJUSTMENT, sourceType: SOURCE, sourceId: adjustment.id, reasonCode: reason?.name ?? DEFAULT_REASONS[0], note }));
    const movements = await this.stock.apply(manager, user, changes, { onShort });
    await this.saveLines(manager, user.tenantId, adjustment.id, count.lines.map((l) => ({ productId: l.productId, batchId: l.batchId, countedQuantity: l.counted })), movements);
    return adjustment.id;
  }

  /** What an approved report of damage, loss or goods found puts right. What it takes out was held since it was reported. */
  async fromReport(
    manager: EntityManager,
    reporter: AuthUser,
    report: { number: string; type: AdjustmentType; reasonId: string; locationId: string; branchId: string; note: string | null; lines: { productId: string; batchId: string | null; counted: number | null; change: number }[] },
  ): Promise<string> {
    const reason = await manager.findOneByOrFail(AdjustmentReason, { id: report.reasonId });
    const note = `Report ${report.number}${report.note ? `: ${report.note}` : ''}`.slice(0, 1000);
    const adjustment = await manager.save(
      manager.create(StockAdjustment, { tenantId: reporter.tenantId, number: await this.sequences.next(reporter.tenantId, 'ADJ', manager), locationId: report.locationId, branchId: report.branchId, type: report.type, reasonId: reason.id, note, createdBy: reporter.userId }),
    );
    const changes: StockChange[] = report.lines.filter((l) => l.change !== 0).map((l) => ({
      productId: l.productId, locationId: report.locationId, batchId: l.batchId, quantity: l.change, ...(l.change < 0 && { consumeReserved: -l.change }),
      type: MovementType.ADJUSTMENT, sourceType: SOURCE, sourceId: adjustment.id, reasonCode: reason.name, note,
    }));
    const movements = await this.stock.apply(manager, reporter, changes);
    await this.saveLines(manager, reporter.tenantId, adjustment.id, report.lines.map((l) => ({ productId: l.productId, batchId: l.batchId, countedQuantity: l.counted })), movements);
    return adjustment.id;
  }

  /** The batch must belong to the product, and be given when the product has batches. */
  async assertBatch(manager: EntityManager, tenantId: string, productId: string, batchId: string | null) {
    const product = await this.products.get(tenantId, productId);
    if (product.isBatchTracked && !batchId) throw InventoryErrors.batchRequired(product.name);
    if (!product.isBatchTracked && batchId) throw InventoryErrors.batchNotTracked(product.name);
    if (batchId) await this.stock.getBatch(manager, tenantId, productId, batchId);
  }

  /** First stock at a location. Allowed once per location. */
  async opening(user: AuthUser, dto: OpeningBalancesDto, scope: BranchScope = 'all') {
    leaveOutCosts(user, dto.lines);
    const location = await this.locations.assertActiveLocation(user.tenantId, dto.locationId, scope);
    const products: Product[] = [];
    for (const line of dto.lines) products.push(await this.stock.checkIncomingLine(user.tenantId, line));

    const id = await this.dataSource.transaction(async (manager) => {
      // Lock the location so two opening-balance requests can't both pass the check below.
      await manager.findOne(Location, { where: { id: location.id, tenantId: user.tenantId }, lock: { mode: 'pessimistic_write' } });
      const exists = await manager.exists(StockAdjustment, { where: { tenantId: user.tenantId, locationId: location.id, type: AdjustmentType.OPENING } });
      if (exists) throw InventoryErrors.openingExists(location.name);

      const adjustment = await manager.save(
        manager.create(StockAdjustment, {
          tenantId: user.tenantId,
          number: await this.sequences.next(user.tenantId, 'ADJ', manager),
          locationId: location.id,
          branchId: location.branchId,
          type: AdjustmentType.OPENING,
          note: dto.note || null,
          createdBy: user.userId,
        }),
      );
      const batchIds: (string | null)[] = [];
      for (const [i, line] of dto.lines.entries()) {
        batchIds.push((await this.stock.resolveIncomingBatch(manager, user.tenantId, products[i], line))?.id ?? null);
      }
      const movements = await this.stock.apply(
        manager,
        user,
        dto.lines.map((l, i) => ({ productId: l.productId, locationId: location.id, batchId: batchIds[i], quantity: l.quantity, type: MovementType.OPENING, sourceType: SOURCE, sourceId: adjustment.id })),
      );
      for (const l of byProduct(dto.lines)) if (l.unitCost !== null) await cameInAt(manager, user.tenantId, l.productId, l.quantity, l.unitCost);
      await this.saveLines(manager, user.tenantId, adjustment.id, dto.lines.map((l, i) => ({ productId: l.productId, batchId: batchIds[i], countedQuantity: null })), movements);
      return adjustment.id;
    });

    const result = await this.get(user.tenantId, id);
    await this.record(user, 'stock.opening_balances', 'stock_adjustment', id, { number: result.number, location: location.code, lines: dto.lines.length });
    return result;
  }

  // ================================================================ helpers

  /** One line per request line; quantity_change comes from the movement written (0 when nothing changed). */
  private saveLines(
    manager: EntityManager,
    tenantId: string,
    adjustmentId: string,
    lines: { productId: string; batchId?: string | null; countedQuantity: number | null }[],
    movements: StockMovement[],
  ) {
    return manager.save(
      lines.map((l) => {
        const movement = movements.find((m) => m.productId === l.productId && m.batchId === (l.batchId ?? null));
        return manager.create(StockAdjustmentLine, {
          tenantId,
          adjustmentId,
          productId: l.productId,
          batchId: l.batchId ?? null,
          countedQuantity: l.countedQuantity,
          quantityChange: movement?.quantity ?? 0,
        });
      }),
    );
  }

  private async assertReasonNameFree(tenantId: string, name: string) {
    const all = await this.listReasons(tenantId);
    if (all.some((r) => r.name.toLowerCase() === name.toLowerCase())) throw InventoryErrors.reasonNameTaken(name);
  }

  private async saveReason(reason: AdjustmentReason) {
    try {
      return await this.reasons.save(reason);
    } catch (err) {
      if (err instanceof QueryFailedError && (err as any).driverError?.code === '23505') throw InventoryErrors.reasonNameTaken(reason.name);
      throw err;
    }
  }

  private record(user: AuthUser, action: string, entityType: string, id: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType, entityId: id, details });
  }
}
