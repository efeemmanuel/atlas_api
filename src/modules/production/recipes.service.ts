/**
 * RecipesService: what products are made of, and what a production run should have used.
 *
 *  - Sending a recipe makes a new version. Where a second person approves everything (access/approvals.ts) it waits; elsewhere it is in use at once. Somebody else approves it (an owner may approve their own); the one in use before is retired.
 *  - Making a product with a recipe takes its materials out of stock, first expiry first. Use that is further from the recipe than it allows needs a
 *    reason and is told to whoever approves recipes.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessService } from '../access/access.service';
import { needsSecond } from '../access/approvals';
import { holdersOf, ownersOf } from '../access/holders';
import { round3, StockService, today } from '../inventory/stock.service';
import { NoticesService } from '../notices/notices.service';
import { Product } from '../products/entities/product.entity';
import { ProductsService } from '../products/products.service';
import { ListRecipesQuery, SendRecipeDto } from './dto/recipe.dto';
import { UsedMaterialDto } from './dto/production.dto';
import { ProductionReceipt, UsedMaterial } from './production-receipt.entity';
import { ProductionErrors, RecipeErrors } from './production.errors';
import { Recipe } from './recipe.entity';

/** The recipe in use, in the shape of one production run. */
export interface MaterialPlan { recipe: Recipe; lines: (Omit<UsedMaterial, 'batches'> & { name: string; unitCode: string })[] }

@Injectable()
export class RecipesService {
  constructor(
    private readonly db: DataSource,
    private readonly products: ProductsService,
    private readonly stock: StockService,
    private readonly access: AccessService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
  ) {}

  // ================================================================ reading

  async list(user: AuthUser, q: ListRecipesQuery) {
    const params: unknown[] = [user.tenantId, q.status ? [q.status] : ['waiting', 'active']];
    const add = (v: unknown) => `$${params.push(v)}`;
    let where = 'r.tenant_id = $1 AND r.status = ANY($2)';
    if (q.productId) where += ` AND r.product_id = ${add(q.productId)}`;
    if (q.search) {
      const text = add(`%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      where += ` AND (p.name ILIKE ${text} OR p.sku ILIKE ${text})`;
    }
    const rows: any[] = await this.db.query(
      `SELECT r.id, r.product_id AS "productId", p.name AS product, p.sku, p.unit_code AS "unitCode", r.version, r.status, r.makes::float8 AS makes, r.allowance::float8 AS allowance, jsonb_array_length(r.lines) AS materials,
              coalesce(u.full_name, a.full_name) AS by, r.created_at AS "createdAt", r.decided_at AS "decidedAt", count(*) OVER ()::int AS n
         FROM recipes r JOIN products p ON p.id = r.product_id LEFT JOIN users u ON u.id = r.created_by LEFT JOIN platform_admins a ON a.id = r.created_by
        WHERE ${where} ORDER BY (r.status = 'waiting') DESC, p.name, r.version DESC LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`, params);
    return { data: rows.map(({ n: _n, ...r }) => r), total: rows[0]?.n ?? 0, page: q.page, limit: q.limit };
  }

  /** One version, the one in use now to compare it with, and what this person may do. */
  async get(user: AuthUser, id: string) {
    const r = await this.db.getRepository(Recipe).findOneBy({ id, tenantId: user.tenantId });
    if (!r) throw RecipeErrors.notFound();
    const versions = await this.db.getRepository(Recipe).find({ where: { tenantId: user.tenantId, productId: r.productId }, order: { version: 'DESC' } });
    const current = versions.find((v) => v.status === 'active' && v.id !== r.id) ?? null;
    const goods = await this.goods(this.db.manager, user.tenantId, [r.productId, ...[r, current].flatMap((v) => v?.lines.map((l) => l.productId) ?? [])]);
    const ids = [r.createdBy, r.decidedBy, r.retiredBy].filter(Boolean);
    const names = new Map((await this.db.query('SELECT id, full_name AS name FROM users WHERE id = ANY($1::uuid[]) UNION SELECT id, full_name FROM platform_admins WHERE id = ANY($1::uuid[])', [ids])).map((x: { id: string; name: string }) => [x.id, x.name]));
    const lines = (v: Recipe) => v.lines.map((l) => ({ ...l, name: goods.get(l.productId)!.name, sku: goods.get(l.productId)!.sku, unitCode: goods.get(l.productId)!.unitCode }));
    const mayDecide = r.status === 'waiting' && (await this.mayDecide(user, r));
    const product = goods.get(r.productId)!;
    return {
      id: r.id, productId: r.productId, product: product.name, sku: product.sku, unitCode: product.unitCode, version: r.version, status: r.status, makes: r.makes, allowance: r.allowance, note: r.note, lines: lines(r),
      by: names.get(r.createdBy) ?? null, createdAt: r.createdAt, decidedBy: names.get(r.decidedBy!) ?? null, decidedAt: r.decidedAt, decisionNote: r.decisionNote, retiredBy: names.get(r.retiredBy!) ?? null, retiredAt: r.retiredAt,
      current: r.status === 'waiting' && current ? { id: current.id, version: current.version, makes: current.makes, allowance: current.allowance, lines: lines(current) } : null,
      versions: versions.map((v) => ({ id: v.id, version: v.version, status: v.status, createdAt: v.createdAt })),
      canDecide: mayDecide, canTakeBack: r.status === 'waiting' && r.createdBy === user.userId,
      waitingFor: r.status === 'waiting' && !mayDecide ? (await this.deciders(user.tenantId, r)).map((p) => p.name) : [],
    };
  }

  /** What making this many needs, what is there, and how many could be made. Null when the product has no recipe. */
  async needs(user: AuthUser, productId: string, quantity: number, locationId?: string) {
    const plan = await this.plan(this.db.manager, user.tenantId, productId, quantity);
    if (!plan) return { recipe: null, lines: [], canMake: null };
    const there: Record<string, number> = {};
    if (locationId) {
      const rows = await this.db.query(
        `SELECT s.product_id AS id, sum(greatest(s.on_hand - s.reserved, 0))::float8 AS free FROM stock_balances s LEFT JOIN batches b ON b.id = s.batch_id
          WHERE s.tenant_id = $1 AND s.location_id = $2 AND s.product_id = ANY($3::uuid[]) AND (b.id IS NULL OR (b.status::text = 'active' AND (b.expires_at IS NULL OR b.expires_at >= $4::date))) GROUP BY 1`,
        [user.tenantId, locationId, plan.lines.map((l) => l.productId), today()]);
      for (const x of rows) there[x.id] = x.free;
    }
    const { recipe } = plan;
    const most = Math.min(...recipe.lines.map((l) => ((there[l.productId] ?? 0) / (l.quantity * (1 + l.waste / 100))) * recipe.makes));
    return {
      recipe: { id: recipe.id, version: recipe.version, makes: recipe.makes, allowance: recipe.allowance },
      lines: plan.lines.map(({ productId: id, name, unitCode, expected }) => ({ productId: id, name, unitCode, expected, available: locationId ? (there[id] ?? 0) : null })),
      canMake: locationId ? Math.floor(most + 1e-6) : null,
    };
  }

  // ================================================================ changing

  async send(user: AuthUser, dto: SendRecipeDto) {
    const product = await this.products.assertActiveProduct(user.tenantId, dto.productId);
    if (dto.lines.some((l) => l.productId === dto.productId)) throw RecipeErrors.containsItself(product.name);
    for (const l of dto.lines) await this.products.assertActiveProduct(user.tenantId, l.productId);
    const r = await this.db.transaction(async (m) => {
      await m.findOne(Product, { where: { id: product.id, tenantId: user.tenantId }, lock: { mode: 'pessimistic_write' } }); // two people sending at once
      const last = await m.find(Recipe, { where: { tenantId: user.tenantId, productId: product.id }, order: { version: 'DESC' } });
      const waiting = last.find((v) => v.status === 'waiting');
      if (waiting) throw RecipeErrors.alreadyWaiting(waiting.version);
      const recipe = await m.save(m.create(Recipe, {
        tenantId: user.tenantId, productId: product.id, version: (last[0]?.version ?? 0) + 1, status: 'waiting', makes: dto.makes, allowance: dto.allowance ?? 2, note: dto.note || null, createdBy: user.userId,
        lines: dto.lines.map((l) => ({ productId: l.productId, quantity: l.quantity, waste: l.waste ?? 0 })),
      }));
      await this.assertNoCircle(m, recipe, product.name);
      return (await needsSecond(m, user.tenantId, user.userId, 'routine')) ? recipe : m.save(await this.use(m, user, recipe));
    });
    await this.record(user, 'recipe.sent', r, product.name);
    if (r.status === 'active') return this.get(user, r.id);
    await this.notices.tell(user.tenantId, (await this.deciders(user.tenantId, r)).map((p) => p.id), { title: `The recipe of ${product.name} waits for approval`, detail: r.version > 1 ? `Version ${r.version}. See what changed before you decide.` : 'Its first recipe.', href: `/recipes/${r.id}`, email: true });
    return this.get(user, r.id);
  }

  async decide(user: AuthUser, id: string, approve: boolean, note?: string) {
    if (!approve && !note) throw RecipeErrors.reasonRequired();
    const { r, name } = await this.locked(user, id, async (m, x, product) => {
      if (x.status !== 'waiting') throw RecipeErrors.notWaiting();
      if (!(await this.mayDecide(user, x))) throw RecipeErrors.ownRecipe();
      if (approve) await this.assertNoCircle(m, x, product.name);
      if (approve) await this.use(m, user, x, note);
      else Object.assign(x, { status: 'refused', decidedBy: user.userId, decidedAt: new Date(), decisionNote: note || null });
    });
    await this.record(user, approve ? 'recipe.approved' : 'recipe.refused', r, name, note);
    if (r.createdBy !== user.userId) await this.notices.tell(user.tenantId, [r.createdBy], { title: `Your recipe of ${name} was ${approve ? 'approved' : 'refused'}`, detail: note || 'Production follows it from now on.', href: `/recipes/${id}` });
    return this.get(user, id);
  }

  /** Production follows this version from now on; the one before is kept as history. */
  private async use(m: EntityManager, user: AuthUser, r: Recipe, note?: string): Promise<Recipe> {
    const now = new Date();
    await m.update(Recipe, { tenantId: user.tenantId, productId: r.productId, status: 'active' }, { status: 'retired', retiredBy: user.userId, retiredAt: now });
    return Object.assign(r, { status: 'active' as const, decidedBy: user.userId, decidedAt: now, decisionNote: note || null });
  }

  async takeBack(user: AuthUser, id: string) {
    const { r, name } = await this.locked(user, id, async (_m, x) => {
      if (x.createdBy !== user.userId) throw RecipeErrors.onlyAuthor();
      if (x.status !== 'waiting') throw RecipeErrors.notWaiting();
      x.status = 'taken_back';
    });
    await this.record(user, 'recipe.taken_back', r, name);
    return this.get(user, id);
  }

  /** From then on the product is made without counting materials, so the owners hear about it. */
  async retire(user: AuthUser, id: string, reason: string) {
    if (!reason) throw RecipeErrors.reasonRequired();
    const { r, name } = await this.locked(user, id, async (_m, x) => {
      if (x.status !== 'active') throw RecipeErrors.notInUse();
      Object.assign(x, { status: 'retired', retiredBy: user.userId, retiredAt: new Date() });
    });
    await this.record(user, 'recipe.retired', r, name, reason);
    await this.notices.tell(user.tenantId, (await ownersOf(this.db, user.tenantId)).filter((x) => x !== user.userId), { title: `${name} has no recipe any more`, detail: `Its materials are no longer taken out of stock when it is made. ${reason}`, href: `/recipes/${id}`, email: true });
    return this.get(user, id);
  }

  // ================================================================ production

  /** The recipe in use turned into this quantity. `recipeId`: the one a count started with, even if another came into use since. */
  async plan(m: EntityManager, tenantId: string, productId: string, quantity: number, recipeId?: string | null): Promise<MaterialPlan | null> {
    const recipe = await m.findOne(Recipe, { where: { tenantId, productId, ...(recipeId ? { id: recipeId } : { status: 'active' as const }) } });
    if (!recipe) return null;
    const goods = await this.goods(m, tenantId, recipe.lines.map((l) => l.productId));
    const lines: MaterialPlan['lines'] = [];
    for (const l of recipe.lines) {
      const p = goods.get(l.productId)!;
      const exact = round3((l.quantity * (1 + l.waste / 100) * quantity) / recipe.makes);
      const expected = (await this.products.findUnit(tenantId, p.unitCode)).allowsDecimals ? exact : Math.ceil(exact);
      lines.push({ productId: p.id, name: p.name, unitCode: p.unitCode, expected, used: expected, off: false, reason: null });
    }
    return { recipe, lines };
  }

  /**
   * What was really used, against the recipe. Strict refuses use that needs a reason. After two people counted the goods it isn't:
   * their count stands, so it is only noted and told.
   */
  async used(m: EntityManager, tenantId: string, plan: MaterialPlan, given: UsedMaterialDto[] | undefined, strict: boolean): Promise<MaterialPlan> {
    if (given?.some((g) => !plan.lines.some((l) => l.productId === g.productId))) throw ProductionErrors.notOnRecipe();
    const goods = given?.length ? await this.goods(m, tenantId, given.map((g) => g.productId)) : new Map<string, Product>();
    const lines: MaterialPlan['lines'] = [];
    for (const l of plan.lines) {
      const g = given?.find((x) => x.productId === l.productId);
      const used = g ? g.quantity : l.expected;
      if (g && used > 0) await this.stock.assertQuantity(tenantId, goods.get(l.productId)!, used);
      const room = round3((l.expected * plan.recipe.allowance) / 100);
      const off = Math.abs(round3(used - l.expected)) > room;
      if (off && strict && !g?.reason) throw ProductionErrors.reasonNeeded(l.name, l.expected, l.unitCode);
      lines.push({ ...l, used, off, reason: g?.reason || null });
    }
    if (lines.every((l) => l.used === 0)) throw ProductionErrors.nothingUsed();
    return { ...plan, lines };
  }

  /** In the transaction of the record itself, so the message can't get lost or be sent for nothing. */
  async noteDifference(m: EntityManager, r: ProductionReceipt) {
    if (r.materials.some((x) => x.off)) await this.jobs.add('production.used_differently', { tenantId: r.tenantId, id: r.id }, { tenantId: r.tenantId, manager: m });
  }

  async tellDifference(tenantId: string, id: string) {
    const r = await this.db.getRepository(ProductionReceipt).findOneBy({ id, tenantId });
    if (!r) return;
    const off = r.materials.filter((x) => x.off);
    const goods = await this.goods(this.db.manager, tenantId, off.map((x) => x.productId));
    const people = (await holdersOf(this.db, tenantId, 'recipes.approve', r.branchId)).map((p) => p.id).filter((x) => x !== r.createdBy);
    const detail = off.map((x) => `${goods.get(x.productId)!.name}: ${x.used} ${goods.get(x.productId)!.unitCode} used, ${x.expected} on the recipe`).join('. ');
    await this.notices.tell(tenantId, people.length ? people : await ownersOf(this.db, tenantId), { title: `${r.number} used other amounts than its recipe`, detail, href: `/production/${id}`, email: true });
  }

  // ================================================================ helpers

  private async locked(user: AuthUser, id: string, change: (m: EntityManager, r: Recipe, product: Product) => Promise<void>) {
    return this.db.transaction(async (m) => {
      const found = await m.findOneBy(Recipe, { id, tenantId: user.tenantId });
      if (!found) throw RecipeErrors.notFound();
      // The product first: two versions of it are never decided about at once.
      const product = (await m.findOne(Product, { where: { id: found.productId, tenantId: user.tenantId }, lock: { mode: 'pessimistic_write' } }))!;
      const r = await m.findOneByOrFail(Recipe, { id });
      await change(m, r, product);
      return { r: await m.save(r), name: product.name };
    });
  }

  private async mayDecide(user: AuthUser, r: Recipe): Promise<boolean> {
    if (!(await this.access.getAccess(user.tenantId, user.userId)).has('recipes.approve')) return false;
    return r.createdBy !== user.userId || (await ownersOf(this.db, user.tenantId)).includes(user.userId) || !(await needsSecond(this.db, user.tenantId, user.userId, 'routine'));
  }

  private async deciders(tenantId: string, r: Recipe): Promise<{ id: string; name: string }[]> {
    return this.db.query(
      `SELECT DISTINCT u.id, u.full_name AS name FROM users u JOIN role_assignments a ON a.user_id = u.id AND a.tenant_id = u.tenant_id JOIN roles r ON r.id = a.role_id
        WHERE u.tenant_id = $1 AND u.status = 'active' AND (r.is_system OR (r.permissions ? 'recipes.approve' AND u.id <> $2)) ORDER BY name`, [tenantId, r.createdBy]);
  }

  /** Follows the materials down through the recipes in use: none of them may need this product. */
  private async assertNoCircle(m: EntityManager, r: Recipe, name: string) {
    const [{ circle }] = await m.query(
      `WITH RECURSIVE down(id) AS (
         SELECT (l->>'productId')::uuid FROM recipes r, jsonb_array_elements(r.lines) l WHERE r.id = $2
         UNION SELECT (l->>'productId')::uuid FROM down d JOIN recipes r ON r.tenant_id = $1 AND r.product_id = d.id AND r.status = 'active', jsonb_array_elements(r.lines) l)
       SELECT EXISTS (SELECT 1 FROM down WHERE id = $3) AS circle`, [r.tenantId, r.id, r.productId]);
    if (circle) throw RecipeErrors.containsItself(name);
  }

  private async goods(m: EntityManager, tenantId: string, ids: string[]) {
    return new Map((await m.find(Product, { where: { tenantId, id: In([...new Set(ids)]) } })).map((p) => [p.id, p]));
  }

  private record(user: AuthUser, action: string, r: Recipe, name: string, note?: string) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'recipe', entityId: r.id, details: { name, version: r.version, ...(note && { note }) } });
  }
}
