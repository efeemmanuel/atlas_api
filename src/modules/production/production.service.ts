/**
 * ProductionService: records finished goods made at a location (PRD-00001).
 *
 *  - Posted at once: one `production` movement through StockService adds the stock.
 *  - Batch rules are the same as goods receipts (StockService.checkIncomingLine / resolveIncomingBatch).
 *  - Void needs a reason and writes one `reversal` movement; refused if the stock has already left.
 *  - Branch scope comes from the location. Every post and void goes to the audit log.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, DataSource, EntityManager, FindOptionsWhere, In, LessThanOrEqual, MoreThanOrEqual, Repository } from 'typeorm';
import { Product } from '../products/entities/product.entity';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { MovementType, StockMovement } from '../inventory/entities/stock.entity';
import { StockService, today } from '../inventory/stock.service';
import { LocationsService } from '../locations/locations.service';
import { CreateProductionDto, ListProductionQuery } from './dto/production.dto';
import { ProductionReceipt, ProductionStatus } from './production-receipt.entity';
import { ProductionErrors } from './production.errors';

const SOURCE = 'production_receipt';

@Injectable()
export class ProductionService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(ProductionReceipt) private readonly records: Repository<ProductionReceipt>,
    private readonly stock: StockService,
    private readonly locations: LocationsService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, q: ListProductionQuery, scope: BranchScope = 'all') {
    const where: FindOptionsWhere<ProductionReceipt> = {
      tenantId,
      ...(scope !== 'all' && { branchId: In(scope) }),
      ...(q.locationId && { locationId: q.locationId }),
      ...(q.productId && { productId: q.productId }),
      ...(q.status && { status: q.status }),
      ...(q.from && q.to ? { producedAt: Between(q.from, q.to) } : q.from ? { producedAt: MoreThanOrEqual(q.from) } : q.to ? { producedAt: LessThanOrEqual(q.to) } : {}),
    };
    const [data, total] = await this.records.findAndCount({ where, order: { producedAt: 'DESC', createdAt: 'DESC' }, skip: (q.page - 1) * q.limit, take: q.limit });
    return { data, total, page: q.page, limit: q.limit };
  }

  get(tenantId: string, id: string, scope: BranchScope = 'all') {
    return this.find(this.records.manager, tenantId, id, scope);
  }

  async create(user: AuthUser, dto: CreateProductionDto, scope: BranchScope = 'all') {
    const location = await this.locations.assertActiveLocation(user.tenantId, dto.locationId, scope);
    const producedAt = dto.producedAt ?? today();
    if (producedAt > today()) throw ProductionErrors.dateInFuture();
    const product = await this.stock.checkIncomingLine(user.tenantId, dto);

    const record = await this.dataSource.transaction((manager) => this.postIn(manager, user, dto, location, product, producedAt));
    await this.record(user, 'production.posted', record.id, { number: record.number, quantity: record.quantity, batch: record.batchNumber });
    return record;
  }

  /**
   * Checks and posts inside the caller's transaction. Chain of custody calls this once the
   * maker's and checker's counts agree.
   */
  async createIn(manager: EntityManager, user: AuthUser, dto: CreateProductionDto, scope: BranchScope = 'all') {
    const location = await this.locations.assertActiveLocation(user.tenantId, dto.locationId, scope);
    const producedAt = dto.producedAt ?? today();
    if (producedAt > today()) throw ProductionErrors.dateInFuture();
    const product = await this.stock.checkIncomingLine(user.tenantId, dto);
    return this.postIn(manager, user, dto, location, product, producedAt);
  }

  private async postIn(manager: EntityManager, user: AuthUser, dto: CreateProductionDto, location: { id: string; branchId: string }, product: Product, producedAt: string) {
    {
      const batch = await this.stock.resolveIncomingBatch(manager, user.tenantId, product, dto);
      const saved = await manager.save(
        manager.create(ProductionReceipt, {
          tenantId: user.tenantId,
          number: await this.sequences.next(user.tenantId, 'PRD', manager),
          locationId: location.id,
          branchId: location.branchId,
          productId: product.id,
          quantity: dto.quantity,
          batchId: batch?.id ?? null,
          batchNumber: batch?.batchNumber ?? null,
          manufacturedAt: dto.manufacturedAt ?? null,
          expiresAt: batch?.expiresAt ?? dto.expiresAt ?? null,
          producedAt,
          shift: dto.shift || null,
          productionLine: dto.productionLine || null,
          note: dto.note || null,
          createdBy: user.userId,
        }),
      );
      // Produced today: the actual time. An earlier date: midday that day (keeps batch traces in order).
      const occurredAt = producedAt === today() ? new Date() : new Date(`${producedAt}T12:00:00Z`);
      await this.stock.apply(manager, user, [
        { productId: product.id, locationId: location.id, batchId: saved.batchId, quantity: dto.quantity, type: MovementType.PRODUCTION, sourceType: SOURCE, sourceId: saved.id, occurredAt },
      ]);
      return saved;
    }
  }

  async void(user: AuthUser, id: string, reason: string | undefined, scope: BranchScope = 'all') {
    if (!reason) throw ProductionErrors.voidReasonRequired();
    const record = await this.dataSource.transaction(async (manager) => {
      const r = await this.find(manager, user.tenantId, id, scope, true);
      if (r.status === ProductionStatus.VOIDED) throw ProductionErrors.alreadyVoided(r.number);
      const movements = await manager.find(StockMovement, { where: { tenantId: user.tenantId, sourceType: SOURCE, sourceId: id, type: MovementType.PRODUCTION } });
      await this.stock.apply(
        manager,
        user,
        movements.map((m) => ({ productId: m.productId, locationId: m.locationId, batchId: m.batchId, quantity: -m.quantity, type: MovementType.REVERSAL, sourceType: SOURCE, sourceId: id, reversesMovementId: m.id, note: reason })),
        { onShort: ({ needed, available, location }) => ProductionErrors.voidWouldGoNegative(r.number, needed - available, location.name) },
      );
      Object.assign(r, { status: ProductionStatus.VOIDED, voidedBy: user.userId, voidedAt: new Date(), voidReason: reason });
      return manager.save(r);
    });
    await this.record(user, 'production.voided', id, { number: record.number, reason });
    return record;
  }

  /** In scope, optionally locked so two voids can't both run. */
  private async find(manager: EntityManager, tenantId: string, id: string, scope: BranchScope, lock = false) {
    const r = await manager.findOne(ProductionReceipt, { where: { id, tenantId }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!r || (scope !== 'all' && !scope.includes(r.branchId))) throw ProductionErrors.notFound();
    return r;
  }

  private record(user: AuthUser, action: string, id: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'production_receipt', entityId: id, details });
  }
}
