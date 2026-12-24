/**
 * ProductionService: records finished goods made at a location (PRD-00001).
 *
 *  - Posted at once: one `production` movement through StockService adds the stock.
 *  - Batch rules are the same as goods receipts (StockService.checkIncomingLine / resolveIncomingBatch).
 *  - A product with a recipe takes its materials out of stock at the same moment (`consumption`), see RecipesService.
 *  - Void needs a reason and writes `reversal` movements; refused if the stock has already left.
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
import { Batch, MovementType, StockMovement } from '../inventory/entities/stock.entity';
import { StockService, today } from '../inventory/stock.service';
import { LocationsService } from '../locations/locations.service';
import { CreateProductionDto, ListProductionQuery } from './dto/production.dto';
import { ProductionReceipt, ProductionStatus, UsedMaterial } from './production-receipt.entity';
import { cameInAt, costOfMaking, tookBackAt } from '../inventory/cost-prices';
import { ProductionErrors } from './production.errors';
import { Recipe } from './recipe.entity';
import { MaterialPlan, RecipesService } from './recipes.service';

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
    private readonly recipes: RecipesService,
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

  /** With the names of what went into it. */
  async view(tenantId: string, id: string, scope: BranchScope = 'all') {
    const r = await this.get(tenantId, id, scope);
    const goods = r.materials.length ? await this.records.manager.find(Product, { where: { tenantId, id: In(r.materials.map((x) => x.productId)) } }) : [];
    const recipe = r.recipeId ? await this.records.manager.findOneBy(Recipe, { id: r.recipeId, tenantId }) : null;
    return { ...r, recipeVersion: recipe?.version ?? null, materials: r.materials.map((x) => ({ ...x, name: goods.find((p) => p.id === x.productId)?.name ?? '', unitCode: goods.find((p) => p.id === x.productId)?.unitCode ?? '' })) };
  }

  async create(user: AuthUser, dto: CreateProductionDto, scope: BranchScope = 'all') {
    const ready = await this.prepare(user, dto, scope);
    const record = await this.dataSource.transaction((manager) => this.postIn(manager, user, dto, ready, true));
    await this.record(user, 'production.posted', record.id, { number: record.number, quantity: record.quantity, batch: record.batchNumber });
    return record;
  }

  /**
   * Checks and posts inside the caller's transaction. Chain of custody calls this once the
   * maker's and checker's counts agree.
   */
  async createIn(manager: EntityManager, user: AuthUser, dto: CreateProductionDto & { recipeId?: string | null }, scope: BranchScope = 'all') {
    return this.postIn(manager, user, dto, await this.prepare(user, dto, scope), false);
  }

  /** Before a count starts: the materials typed with it are sound. Returns the recipe it follows, which stays the same until the goods are counted. */
  async checkMaterials(user: AuthUser, dto: CreateProductionDto, scope: BranchScope): Promise<string | null> {
    if (dto.materialsLocationId) await this.locations.assertActiveLocation(user.tenantId, dto.materialsLocationId, scope);
    const plan = await this.recipes.plan(this.records.manager, user.tenantId, dto.productId, dto.quantity);
    if (plan) await this.recipes.used(this.records.manager, user.tenantId, plan, dto.materials, true);
    return plan?.recipe.id ?? null;
  }

  private async prepare(user: AuthUser, dto: CreateProductionDto, scope: BranchScope) {
    const location = await this.locations.assertActiveLocation(user.tenantId, dto.locationId, scope);
    const from = dto.materialsLocationId && dto.materialsLocationId !== dto.locationId ? await this.locations.assertActiveLocation(user.tenantId, dto.materialsLocationId, scope) : location;
    const producedAt = dto.producedAt ?? today();
    if (producedAt > today()) throw ProductionErrors.dateInFuture();
    return { location, from, producedAt, product: await this.stock.checkIncomingLine(user.tenantId, dto) };
  }

  private async postIn(
    manager: EntityManager,
    user: AuthUser,
    dto: CreateProductionDto & { recipeId?: string | null },
    { location, from, producedAt, product }: { location: { id: string; branchId: string }; from: { id: string; name: string }; producedAt: string; product: Product },
    strict: boolean,
  ) {
    // A count that started without a recipe goes on without one.
    const plan = dto.recipeId === null ? null : await this.recipes.plan(manager, user.tenantId, product.id, dto.quantity, dto.recipeId);
    const used = plan && (await this.recipes.used(manager, user.tenantId, plan, dto.materials, strict));
    const materials = used ? await this.hold(manager, user, used.lines, from) : [];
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
        recipeId: used?.recipe.id ?? null,
        materials,
        materialsLocationId: used ? from.id : null,
        unitCost: await costOfMaking(manager, user.tenantId, materials, dto.quantity),
        createdBy: user.userId,
      }),
    );
    // Produced today: the actual time. An earlier date: midday that day (keeps batch traces in order).
    const occurredAt = producedAt === today() ? new Date() : new Date(`${producedAt}T12:00:00Z`);
    const source = { sourceType: SOURCE, sourceId: saved.id, occurredAt };
    await this.stock.apply(manager, user, [
      ...materials.flatMap((x) => x.batches.map((b) => ({ productId: x.productId, locationId: from.id, batchId: b.batchId, quantity: -b.quantity, consumeReserved: b.quantity, type: MovementType.CONSUMPTION, ...source }))),
      { productId: product.id, locationId: location.id, batchId: saved.batchId, quantity: dto.quantity, type: MovementType.PRODUCTION, ...source },
    ]);
    if (saved.unitCost !== null) await cameInAt(manager, user.tenantId, product.id, dto.quantity, saved.unitCost);
    await this.recipes.noteDifference(manager, saved);
    return saved;
  }

  /** Picks the batches the materials come from, first expiry first, always in the same order so two runs can't block each other. */
  private async hold(manager: EntityManager, user: AuthUser, lines: MaterialPlan['lines'], from: { id: string; name: string }): Promise<UsedMaterial[]> {
    const out = new Map<string, UsedMaterial>();
    for (const l of [...lines].sort((a, b) => a.productId.localeCompare(b.productId))) {
      const held = l.used > 0 ? await this.stock.reserveFirstExpiry(manager, user, l.productId, from.id, l.used, { onShort: ({ available, needed }) => ProductionErrors.materialShort(l.name, l.unitCode, from.name, available, needed) }) : [];
      const ids = held.map((h) => h.batchId).filter((x): x is string => !!x);
      const batches = ids.length ? await manager.find(Batch, { where: { tenantId: user.tenantId, id: In(ids) } }) : [];
      out.set(l.productId, { productId: l.productId, expected: l.expected, used: l.used, off: l.off, reason: l.reason, batches: held.map((h) => ({ ...h, batchNumber: batches.find((b) => b.id === h.batchId)?.batchNumber ?? null })) });
    }
    return lines.map((l) => out.get(l.productId)!);
  }

  async void(user: AuthUser, id: string, reason: string | undefined, scope: BranchScope = 'all') {
    if (!reason) throw ProductionErrors.voidReasonRequired();
    const record = await this.dataSource.transaction(async (manager) => {
      const r = await this.find(manager, user.tenantId, id, scope, true);
      if (r.status === ProductionStatus.VOIDED) throw ProductionErrors.alreadyVoided(r.number);
      const movements = await manager.find(StockMovement, { where: { tenantId: user.tenantId, sourceType: SOURCE, sourceId: id, type: In([MovementType.PRODUCTION, MovementType.CONSUMPTION]) } });
      await this.stock.apply(
        manager,
        user,
        movements.map((m) => ({ productId: m.productId, locationId: m.locationId, batchId: m.batchId, quantity: -m.quantity, type: MovementType.REVERSAL, sourceType: SOURCE, sourceId: id, reversesMovementId: m.id, note: reason })),
        { onShort: ({ needed, available, location }) => ProductionErrors.voidWouldGoNegative(r.number, needed - available, location.name) },
      );
      if (r.unitCost !== null) await tookBackAt(manager, user.tenantId, r.productId, r.quantity, r.unitCost);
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
