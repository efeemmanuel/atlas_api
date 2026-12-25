/**
 * Goods receipts (GRN-00001): stock coming in.
 *
 *   draft  -> can be edited; nothing in stock yet
 *   posted -> writes one receipt movement per line (batches created if new)
 *   voided -> a posted receipt writes reversals; refused if the stock has already left
 *
 * Post and void lock the receipt row first, so clicking "post" twice can't post it twice.
 * Only receipts at locations in the caller's branches are visible.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, FindOptionsWhere, In, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { LocationsService } from '../locations/locations.service';
import { PartnersService } from '../partners/partners.service';
import { CreateReceiptDto, IncomingLineDto, ListReceiptsQuery, UpdateReceiptDto } from './dto/inventory.dto';
import { GoodsReceipt, GoodsReceiptLine, ReceiptStatus } from './entities/documents.entity';
import { MovementType, StockMovement } from './entities/stock.entity';
import { byProduct, cameInAt, leaveOutCosts, tookBackAt } from './cost-prices';
import { InventoryErrors } from './inventory.errors';
import { StockService, today } from './stock.service';

const SOURCE = 'goods_receipt';

@Injectable()
export class ReceiptsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(GoodsReceipt) private readonly receipts: Repository<GoodsReceipt>,
    @InjectRepository(GoodsReceiptLine) private readonly lines: Repository<GoodsReceiptLine>,
    private readonly stock: StockService,
    private readonly locations: LocationsService,
    private readonly partners: PartnersService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================== reads

  async list(tenantId: string, query: ListReceiptsQuery, scope: BranchScope = 'all') {
    const where: FindOptionsWhere<GoodsReceipt> = {
      tenantId,
      ...(scope !== 'all' && { branchId: In(scope) }),
      ...(query.locationId && { locationId: query.locationId }),
      ...(query.supplierPartnerId && { supplierPartnerId: query.supplierPartnerId }),
      ...(query.status && { status: query.status }),
    };
    const [data, total] = await this.receipts.findAndCount({
      where,
      order: { createdAt: 'DESC' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    });
    return { data, total, page: query.page, limit: query.limit };
  }

  /** The receipt with its lines. */
  async get(tenantId: string, id: string, scope: BranchScope = 'all') {
    const receipt = await this.find(this.receipts.manager, tenantId, id, scope);
    const lines = await this.lines.find({ where: { tenantId, receiptId: id }, order: { lineNumber: 'ASC' } });
    return { ...receipt, lines };
  }

  // ================================================================= writes

  async create(user: AuthUser, dto: CreateReceiptDto, scope: BranchScope = 'all') {
    const id = await this.dataSource.transaction((manager) => this.createIn(manager, user, dto, scope));
    const receipt = await this.get(user.tenantId, id);
    await this.record(user, 'goods_receipt.created', id, { number: receipt.number, lines: receipt.lines.length });
    return receipt;
  }

  /** The draft itself, inside the caller's transaction. */
  /** Written down and in stock in one go. */
  async cameIn(user: AuthUser, dto: CreateReceiptDto, scope: BranchScope = 'all') {
    const id = await this.dataSource.transaction(async (m) => {
      const id = await this.createIn(m, user, dto, scope);
      await this.postIn(m, user, id, scope);
      return id;
    });
    const result = await this.get(user.tenantId, id);
    await this.record(user, 'goods_receipt.posted', id, { number: result.number });
    return result;
  }

  async createIn(manager: EntityManager, user: AuthUser, dto: CreateReceiptDto, scope: BranchScope = 'all'): Promise<string> {
    const location = await this.locations.assertActiveLocation(user.tenantId, dto.locationId, scope);
    if (dto.supplierPartnerId) await this.partners.assertActiveSupplier(user.tenantId, dto.supplierPartnerId);
    const receivedAt = checkReceivedAt(dto.receivedAt);
    leaveOutCosts(user, dto.lines);
    await this.checkLines(user.tenantId, dto.lines);

    const receipt = await manager.save(
      manager.create(GoodsReceipt, {
        tenantId: user.tenantId,
        number: await this.sequences.next(user.tenantId, 'GRN', manager),
        locationId: location.id,
        branchId: location.branchId,
        supplierPartnerId: dto.supplierPartnerId ?? null,
        reference: dto.reference || null,
        receivedAt,
        note: dto.note || null,
        createdBy: user.userId,
      }),
    );
    await this.saveLines(manager, user.tenantId, receipt.id, dto.lines);
    return receipt.id;
  }

  async update(user: AuthUser, id: string, dto: UpdateReceiptDto, scope: BranchScope = 'all') {
    await this.dataSource.transaction(async (manager) => {
      const receipt = await this.find(manager, user.tenantId, id, scope, true);
      if (receipt.status !== ReceiptStatus.DRAFT) throw InventoryErrors.receiptNotDraft(receipt.number, receipt.status);

      if (dto.locationId && dto.locationId !== receipt.locationId) {
        const location = await this.locations.assertActiveLocation(user.tenantId, dto.locationId, scope);
        Object.assign(receipt, { locationId: location.id, branchId: location.branchId });
      }
      if (dto.supplierPartnerId) await this.partners.assertActiveSupplier(user.tenantId, dto.supplierPartnerId);
      if (dto.supplierPartnerId !== undefined) receipt.supplierPartnerId = dto.supplierPartnerId;
      if (dto.receivedAt !== undefined) receipt.receivedAt = checkReceivedAt(dto.receivedAt);
      if (dto.reference !== undefined) receipt.reference = dto.reference || null;
      if (dto.note !== undefined) receipt.note = dto.note || null;
      await manager.save(receipt);

      if (dto.lines) {
        leaveOutCosts(user, dto.lines);
    await this.checkLines(user.tenantId, dto.lines);
        // Whoever may not see costs doesn't send them: they stay.
        const had = await manager.find(GoodsReceiptLine, { where: { tenantId: user.tenantId, receiptId: id } });
        for (const l of dto.lines) if (l.unitCost === undefined) l.unitCost = had.find((h) => h.productId === l.productId && h.unitCost !== null)?.unitCost ?? undefined;
        await manager.delete(GoodsReceiptLine, { tenantId: user.tenantId, receiptId: id });
        await this.saveLines(manager, user.tenantId, id, dto.lines);
      }
    });
    await this.record(user, 'goods_receipt.updated', id, { fields: Object.keys(dto) });
    return this.get(user.tenantId, id);
  }

  /** Writes the stock. Batches are created (or matched) here. */
  async post(user: AuthUser, id: string, scope: BranchScope = 'all') {
    await this.dataSource.transaction((manager) => this.postIn(manager, user, id, scope));
    const receipt = await this.get(user.tenantId, id);
    await this.record(user, 'goods_receipt.posted', id, { number: receipt.number });
    return receipt;
  }

  /** The goods go into stock, inside the caller's transaction. Gives the lines with their batches. */
  async postIn(manager: EntityManager, user: AuthUser, id: string, scope: BranchScope = 'all') {
    const receipt = await this.find(manager, user.tenantId, id, scope, true);
    if (receipt.status !== ReceiptStatus.DRAFT) throw InventoryErrors.receiptNotDraft(receipt.number, receipt.status);
    await this.locations.assertActiveLocation(user.tenantId, receipt.locationId); // may have been deactivated since

    const lines = await manager.find(GoodsReceiptLine, { where: { tenantId: user.tenantId, receiptId: id }, order: { lineNumber: 'ASC' } });
    for (const line of lines) {
      const dto = toIncoming(line);
      const product = await this.stock.checkIncomingLine(user.tenantId, dto); // product may have changed since the draft
      line.batchId = (await this.stock.resolveIncomingBatch(manager, user.tenantId, product, dto))?.id ?? null;
    }
    await manager.save(lines);

    // Received today: the actual post time. An earlier date: midday that day (keeps the trace in order).
    const occurredAt = receipt.receivedAt === today() ? new Date() : new Date(`${receipt.receivedAt}T12:00:00Z`);
    await this.stock.apply(
      manager,
      user,
      lines.map((l) => ({ productId: l.productId, locationId: receipt.locationId, batchId: l.batchId, quantity: l.quantity, type: MovementType.RECEIPT, sourceType: SOURCE, sourceId: id, occurredAt })),
    );
    for (const l of byProduct(lines)) if (l.unitCost !== null) await cameInAt(manager, user.tenantId, l.productId, l.quantity, l.unitCost);
    Object.assign(receipt, { status: ReceiptStatus.POSTED, postedBy: user.userId, postedAt: new Date() });
    await manager.save(receipt);
    return { receipt, lines };
  }

  /** A draft is simply cancelled; a posted receipt writes a reversal for each of its movements. */
  async void(user: AuthUser, id: string, reason: string | undefined, scope: BranchScope = 'all') {
    await this.dataSource.transaction(async (manager) => {
      const receipt = await this.find(manager, user.tenantId, id, scope, true);
      if (receipt.status === ReceiptStatus.VOIDED) throw InventoryErrors.receiptAlreadyVoided(receipt.number);

      if (receipt.status === ReceiptStatus.POSTED) {
        const movements = await manager.find(StockMovement, {
          where: { tenantId: user.tenantId, sourceType: SOURCE, sourceId: id, type: MovementType.RECEIPT },
        });
        await this.stock.apply(
          manager,
          user,
          movements.map((m) => ({
            productId: m.productId,
            locationId: m.locationId,
            batchId: m.batchId,
            quantity: -m.quantity,
            type: MovementType.REVERSAL,
            sourceType: SOURCE,
            sourceId: id,
            reversesMovementId: m.id,
            note: reason ?? null,
          })),
          { onShort: ({ needed, available }) => InventoryErrors.voidWouldGoNegative(receipt.number, needed - available) },
        );
        const lines = await manager.find(GoodsReceiptLine, { where: { tenantId: user.tenantId, receiptId: id } });
        for (const l of byProduct(lines)) if (l.unitCost !== null) await tookBackAt(manager, user.tenantId, l.productId, l.quantity, l.unitCost);
      }
      Object.assign(receipt, { status: ReceiptStatus.VOIDED, voidedBy: user.userId, voidedAt: new Date(), voidReason: reason ?? null });
      await manager.save(receipt);
    });
    const receipt = await this.get(user.tenantId, id);
    await this.record(user, 'goods_receipt.voided', id, { number: receipt.number, reason });
    return receipt;
  }

  // ================================================================ helpers

  /** In scope, optionally locked for the rest of the transaction. */
  private async find(manager: EntityManager, tenantId: string, id: string, scope: BranchScope, lock = false) {
    const receipt = await manager.findOne(GoodsReceipt, { where: { id, tenantId }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!receipt || (scope !== 'all' && !scope.includes(receipt.branchId))) throw InventoryErrors.receiptNotFound();
    return receipt;
  }

  private async checkLines(tenantId: string, lines: IncomingLineDto[]) {
    for (const line of lines) await this.stock.checkIncomingLine(tenantId, line);
  }

  private saveLines(manager: EntityManager, tenantId: string, receiptId: string, lines: IncomingLineDto[]) {
    return manager.save(
      lines.map((l, i) =>
        manager.create(GoodsReceiptLine, {
          tenantId,
          receiptId,
          lineNumber: i + 1,
          productId: l.productId,
          quantity: l.quantity,
          unitCost: l.unitCost ?? null,
          batchNumber: l.batchNumber ?? null,
          manufacturedAt: l.manufacturedAt ?? null,
          expiresAt: l.expiresAt ?? null,
        }),
      ),
    );
  }

  private record(user: AuthUser, action: string, id: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'goods_receipt', entityId: id, details });
  }
}

function toIncoming(l: GoodsReceiptLine): IncomingLineDto {
  return {
    productId: l.productId,
    quantity: l.quantity,
    batchNumber: l.batchNumber ?? undefined,
    manufacturedAt: l.manufacturedAt ?? undefined,
    expiresAt: l.expiresAt ?? undefined,
  };
}

/** Defaults to today; a future date is refused. */
function checkReceivedAt(value?: string) {
  const day = value ?? today();
  if (day > today()) throw InventoryErrors.receivedInFuture();
  return day;
}
