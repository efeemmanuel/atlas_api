/**
 * ProductsService: products, categories and units of measure.
 *
 * Rules:
 *  - Everything is filtered by the caller's business (tenantId).
 *  - SKUs are unique within a business; another business may use the same SKU.
 *  - Expiry dates need batch tracking.
 *  - An inactive product stays on past records but can't go on new orders (assertActiveProduct).
 *  - Every change goes to the audit log.
 *  - Later (Inventory): the unit and batch tracking get locked once stock exists.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, ILike, In, IsNull, QueryFailedError, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import {
  CreateCategoryDto,
  CreateProductDto,
  CreateUnitDto,
  ListProductsQuery,
  UpdateCategoryDto,
  UpdateProductDto,
  UpdateUnitDto,
} from './dto/product.dto';
import { Product, ProductCategory, ProductStatus, Unit } from './entities/product.entity';
import { ProductErrors } from './products.errors';
import { STANDARD_UNITS, UnitDef } from './units.catalog';

const PG_UNIQUE_VIOLATION = '23505';

@Injectable()
export class ProductsService {
  constructor(
    @InjectRepository(Product) private readonly products: Repository<Product>,
    @InjectRepository(ProductCategory) private readonly categories: Repository<ProductCategory>,
    @InjectRepository(Unit) private readonly units: Repository<Unit>,
    private readonly audit: AuditService,
  ) {}

  // ================================================================ products

  /** Counts for the product cards and chips. */
  async summary(tenantId: string) {
    const [r] = await this.products.query(
      `SELECT COUNT(*) AS total,
              COUNT(*) FILTER (WHERE status = 'active') AS active,
              COUNT(*) FILTER (WHERE status = 'inactive') AS inactive,
              COUNT(*) FILTER (WHERE is_batch_tracked AND status = 'active') AS batch,
              COUNT(*) FILTER (WHERE has_expiry AND status = 'active') AS expiry,
              COUNT(*) FILTER (WHERE reorder_level IS NULL AND status = 'active') AS no_reorder,
              COUNT(*) FILTER (WHERE price IS NULL AND status = 'active' AND kind = 'goods') AS no_price,
              COUNT(*) FILTER (WHERE cost_price IS NULL AND status = 'active') AS no_cost
       FROM products WHERE tenant_id = $1`,
      [tenantId],
    );
    return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)]));
  }

  async list(tenantId: string, query: ListProductsQuery) {
    const base: FindOptionsWhere<Product> = {
      tenantId,
      ...(query.status && { status: query.status }),
      ...(query.unitCode && { unitCode: query.unitCode }),
      ...(query.trait === 'batch' ? { isBatchTracked: true } : query.trait === 'expiry' ? { hasExpiry: true } : query.trait === 'no_reorder' ? { reorderLevel: IsNull() } : query.trait === 'no_price' ? { price: IsNull(), status: ProductStatus.ACTIVE, kind: 'goods' as const } : query.trait === 'no_cost' ? { costPrice: IsNull(), status: ProductStatus.ACTIVE } : {}),
      ...(query.kind && { kind: query.kind }),
      ...(query.categoryId && { categoryId: In(await this.withSubCategories(tenantId, query.categoryId)) }),
    };
    const term = query.search && ILike(`%${escapeLike(query.search)}%`);
    const [data, total] = await this.products.findAndCount({
      where: term ? [{ ...base, name: term }, { ...base, sku: term }, { ...base, barcode: term }] : base,
      order: query.sort === 'newest' ? { createdAt: 'DESC' } : query.sort === 'sku' ? { sku: 'ASC' } : { name: 'ASC' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    });
    return { data, total, page: query.page, limit: query.limit };
  }

  async get(tenantId: string, id: string): Promise<Product> {
    const product = await this.products.findOne({ where: { id, tenantId } });
    if (!product) throw ProductErrors.productNotFound();
    return product;
  }

  findBySku(tenantId: string, sku: string): Promise<Product | null> {
    return this.products.findOne({ where: { tenantId, sku: sku.toUpperCase() } });
  }

  /** For Orders and other modules: the product must exist and be active. */
  async assertActiveProduct(tenantId: string, id: string): Promise<Product> {
    const product = await this.get(tenantId, id);
    if (product.status !== ProductStatus.ACTIVE) throw ProductErrors.productInactive(product.name);
    return product;
  }

  async create(user: AuthUser, dto: CreateProductDto): Promise<Product> {
    if (dto.hasExpiry && !dto.isBatchTracked) throw ProductErrors.expiryNeedsBatch();
    await this.findUnit(user.tenantId, dto.unitCode);
    if (dto.categoryId) await this.getCategory(user.tenantId, dto.categoryId);
    await this.assertSkuFree(user.tenantId, dto.sku);

    const product = await this.saveProduct(
      this.products.create({
        tenantId: user.tenantId,
        sku: dto.sku,
        name: dto.name,
        description: dto.description || null,
        kind: dto.kind ?? 'goods',
        categoryId: dto.categoryId ?? null,
        unitCode: dto.unitCode,
        barcode: dto.barcode || null,
        isBatchTracked: dto.isBatchTracked ?? false,
        hasExpiry: dto.hasExpiry ?? false,
        reorderLevel: dto.reorderLevel ?? null,
        weightKg: dto.weightKg ?? null,
        volumeM3: dto.volumeM3 ?? null,
        createdBy: user.userId,
      }),
    );
    await this.record(user, 'product.created', 'product', product.id, { sku: product.sku, name: product.name });
    return product;
  }

  async update(user: AuthUser, id: string, dto: UpdateProductDto): Promise<Product> {
    const product = await this.get(user.tenantId, id);
    const changes = withoutUndefined(dto);

    // Check the combination after the change: expiry still needs batch tracking.
    const batch = changes.isBatchTracked ?? product.isBatchTracked;
    const expiry = changes.hasExpiry ?? product.hasExpiry;
    if (expiry && !batch) throw ProductErrors.expiryNeedsBatch();

    if (changes.unitCode && changes.unitCode !== product.unitCode) await this.findUnit(user.tenantId, changes.unitCode);
    if (changes.categoryId) await this.getCategory(user.tenantId, changes.categoryId);
    if (changes.sku && changes.sku !== product.sku) await this.assertSkuFree(user.tenantId, changes.sku);

    const before = { ...product };
    Object.assign(product, changes);
    const saved = await this.saveProduct(product);
    await this.record(user, 'product.updated', 'product', id, { changed: changedFields(before, saved) });
    return saved;
  }

  /** What each product sells for. Every change is in the activity log with the old and the new price. */
  async setPrices(user: AuthUser, given: { id: string; price: number | null }[]): Promise<{ id: string; name: string; from: number | null; to: number | null }[]> {
    const rows = await this.products.find({ where: { tenantId: user.tenantId, id: In(given.map((g) => g.id)) } });
    if (rows.length !== new Set(given.map((g) => g.id)).size) throw ProductErrors.productNotFound();
    const changed = given.map((g) => ({ p: rows.find((r) => r.id === g.id)!, to: g.price })).filter((x) => x.p.price !== x.to).map(({ p, to }) => ({ id: p.id, name: p.name, from: p.price, to }));
    await this.products.manager.transaction(async (m) => {
      for (const c of changed) await m.update(Product, { id: c.id, tenantId: user.tenantId }, { price: c.to });
    });
    for (const c of changed) await this.record(user, 'product.price_changed', 'product', c.id, { name: c.name, from: c.from, to: c.to });
    return changed;
  }

  /** What a unit cost, typed in: for stock from before Atlas. Goods received at a known cost change it by themselves afterwards. */
  async setCosts(user: AuthUser, given: { id: string; cost: number | null }[]) {
    const rows = await this.products.find({ where: { tenantId: user.tenantId, id: In(given.map((g) => g.id)) } });
    if (rows.length !== given.length) throw ProductErrors.productNotFound();
    const changed = given.map((g) => ({ p: rows.find((r) => r.id === g.id)!, to: g.cost })).filter((x) => x.p.costPrice !== x.to);
    await this.products.manager.transaction(async (m) => {
      for (const c of changed) await m.update(Product, { id: c.p.id, tenantId: user.tenantId }, { costPrice: c.to });
    });
    for (const c of changed) await this.record(user, 'product.cost_changed', 'product', c.p.id, { name: c.p.name, from: c.p.costPrice, to: c.to });
    return { changed: changed.length };
  }

  async activate(user: AuthUser, id: string): Promise<Product> {
    const product = await this.get(user.tenantId, id);
    if (product.status === ProductStatus.ACTIVE) throw ProductErrors.alreadyActive(product.name);
    product.status = ProductStatus.ACTIVE;
    await this.products.update({ id, tenantId: user.tenantId }, { status: product.status });
    await this.record(user, 'product.activated', 'product', id);
    return product;
  }

  async deactivate(user: AuthUser, id: string): Promise<Product> {
    const product = await this.get(user.tenantId, id);
    if (product.status === ProductStatus.INACTIVE) throw ProductErrors.alreadyInactive(product.name);
    product.status = ProductStatus.INACTIVE;
    await this.products.update({ id, tenantId: user.tenantId }, { status: product.status });
    await this.record(user, 'product.deactivated', 'product', id);
    return product;
  }

  // ============================================================== categories

  listCategories(tenantId: string) {
    return this.categories.find({ where: { tenantId }, order: { name: 'ASC' } });
  }

  /** The category and everything below it. */
  private async withSubCategories(tenantId: string, id: string): Promise<string[]> {
    const all = await this.listCategories(tenantId);
    const ids = [id];
    for (const parent of ids) ids.push(...all.filter((c) => c.parentId === parent && !ids.includes(c.id)).map((c) => c.id));
    return ids;
  }

  async getCategory(tenantId: string, id: string): Promise<ProductCategory> {
    const category = await this.categories.findOne({ where: { id, tenantId } });
    if (!category) throw ProductErrors.categoryNotFound();
    return category;
  }

  /** Case-insensitive lookup by name (used by bulk import). */
  findCategoryByName(tenantId: string, name: string) {
    return this.categories.findOne({ where: { tenantId, name: ILike(escapeLike(name)) } });
  }

  async createCategory(user: AuthUser, dto: CreateCategoryDto): Promise<ProductCategory> {
    if (dto.parentId) await this.getCategory(user.tenantId, dto.parentId);
    await this.assertCategoryNameFree(user.tenantId, dto.name);
    const category = await this.saveCategory(
      this.categories.create({ tenantId: user.tenantId, name: dto.name, parentId: dto.parentId ?? null }),
    );
    await this.record(user, 'category.created', 'product_category', category.id, { name: category.name });
    return category;
  }

  async updateCategory(user: AuthUser, id: string, dto: UpdateCategoryDto): Promise<ProductCategory> {
    const category = await this.getCategory(user.tenantId, id);
    const changes = withoutUndefined(dto);
    if (changes.name && changes.name.toLowerCase() !== category.name.toLowerCase()) {
      await this.assertCategoryNameFree(user.tenantId, changes.name);
    }
    if (changes.parentId) await this.assertParentAllowed(user.tenantId, id, changes.parentId);

    Object.assign(category, changes);
    const saved = await this.saveCategory(category);
    await this.record(user, 'category.updated', 'product_category', id, { changes });
    return saved;
  }

  /** The new parent must exist and must not be this category or anything below it. */
  private async assertParentAllowed(tenantId: string, id: string, parentId: string) {
    let current: ProductCategory | null = await this.getCategory(tenantId, parentId);
    for (let depth = 0; current && depth < 50; depth++) {
      if (current.id === id) throw ProductErrors.categoryParentInvalid();
      current = current.parentId ? await this.categories.findOne({ where: { id: current.parentId, tenantId } }) : null;
    }
  }

  // =================================================================== units

  /** Standard units first, then the business's own. */
  async listUnits(tenantId: string): Promise<Array<UnitDef & { standard: boolean }>> {
    const own = await this.units.find({ where: { tenantId }, order: { code: 'ASC' } });
    return [
      ...STANDARD_UNITS.map((u) => ({ ...u, standard: true })),
      ...own.map(({ code, name, allowsDecimals }) => ({ code, name, allowsDecimals, standard: false })),
    ];
  }

  async findUnit(tenantId: string, code: string): Promise<UnitDef> {
    const upper = code.toUpperCase();
    const unit = STANDARD_UNITS.find((u) => u.code === upper) ?? (await this.units.findOne({ where: { tenantId, code: upper } }));
    if (!unit) throw ProductErrors.unitNotFound(code);
    return unit;
  }

  async createUnit(user: AuthUser, dto: CreateUnitDto) {
    if (STANDARD_UNITS.some((u) => u.code === dto.code)) throw ProductErrors.unitCodeTaken(dto.code);
    if (await this.units.exists({ where: { tenantId: user.tenantId, code: dto.code } })) throw ProductErrors.unitCodeTaken(dto.code);
    let unit: Unit;
    try {
      unit = await this.units.save(
        this.units.create({ tenantId: user.tenantId, code: dto.code, name: dto.name, allowsDecimals: dto.allowsDecimals ?? false }),
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw ProductErrors.unitCodeTaken(dto.code);
      throw err;
    }
    await this.record(user, 'unit.created', 'unit', unit.id, { code: unit.code });
    return unit;
  }

  /** Only the business's own units. Fractions can't be switched off while products may hold some. */
  async updateUnit(user: AuthUser, code: string, dto: UpdateUnitDto) {
    const unit = await this.ownUnit(user.tenantId, code);
    const changes = withoutUndefined(dto);
    if (unit.allowsDecimals && changes.allowsDecimals === false && (await this.unitInUse(unit))) {
      throw ProductErrors.unitInUse(unit.code, 'part quantities must stay on');
    }
    Object.assign(unit, changes);
    const saved = await this.units.save(unit);
    await this.record(user, 'unit.updated', 'unit', unit.id, { code: unit.code, changes });
    return saved;
  }

  async removeUnit(user: AuthUser, code: string): Promise<void> {
    const unit = await this.ownUnit(user.tenantId, code);
    if (await this.unitInUse(unit)) throw ProductErrors.unitInUse(unit.code, "it can't be removed");
    await this.units.delete({ id: unit.id, tenantId: user.tenantId });
    await this.record(user, 'unit.removed', 'unit', unit.id, { code: unit.code });
  }

  private async ownUnit(tenantId: string, code: string): Promise<Unit> {
    const upper = code.toUpperCase();
    if (STANDARD_UNITS.some((u) => u.code === upper)) throw ProductErrors.unitStandard(upper);
    const unit = await this.units.findOne({ where: { tenantId, code: upper } });
    if (!unit) throw ProductErrors.unitNotFound(code);
    return unit;
  }

  private unitInUse(unit: Unit) {
    return this.products.exists({ where: { tenantId: unit.tenantId, unitCode: unit.code } });
  }

  // ================================================================= helpers

  private async assertSkuFree(tenantId: string, sku: string) {
    const existing = await this.findBySku(tenantId, sku);
    if (existing) throw ProductErrors.skuTaken(sku, existing.name);
  }

  private async assertCategoryNameFree(tenantId: string, name: string) {
    if (await this.findCategoryByName(tenantId, name)) throw ProductErrors.categoryNameTaken(name);
  }

  /** Saves, turning a duplicate-SKU race into SKU_TAKEN. */
  private async saveProduct(product: Product): Promise<Product> {
    try {
      return await this.products.save(product);
    } catch (err) {
      if (isUniqueViolation(err)) throw ProductErrors.skuTaken(product.sku);
      throw err;
    }
  }

  private async saveCategory(category: ProductCategory): Promise<ProductCategory> {
    try {
      return await this.categories.save(category);
    } catch (err) {
      if (isUniqueViolation(err)) throw ProductErrors.categoryNameTaken(category.name);
      throw err;
    }
  }

  private record(user: AuthUser, action: string, entityType: string, entityId: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType, entityId, details });
  }
}

/** PATCH bodies: drop keys that weren't sent (class-transformer creates them as undefined). */
function withoutUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Names of the fields whose value changed, for the audit log. */
function changedFields(before: object, after: object): string[] {
  return Object.keys(after).filter((k) => k !== 'updatedAt' && (before as any)[k] !== (after as any)[k]);
}

const isUniqueViolation = (err: unknown) =>
  err instanceof QueryFailedError && (err as any).driverError?.code === PG_UNIQUE_VIOLATION;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
