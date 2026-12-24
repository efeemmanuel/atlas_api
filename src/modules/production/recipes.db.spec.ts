/** Recipes against a real Postgres database (atlas_test_recipes): who approves, what production takes out of stock, and what it refuses. */
import { DataSource } from 'typeorm';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { holdersOf } from '../access/holders';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { Batch, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { StockService } from '../inventory/stock.service';
import { Location } from '../locations/entities/location.entity';
import { Notice } from '../notices/notice.entity';
import { NoticesService } from '../notices/notices.service';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { PlatformRole } from '../platform/entities/platform-role.entity';
import { Product } from '../products/entities/product.entity';
import { User } from '../auth/entities/user.entity';
import { ProductionReceipt } from './production-receipt.entity';
import { ProductionService } from './production.service';
import { Recipe } from './recipe.entity';
import { RecipesService } from './recipes.service';

jest.setTimeout(60_000);
const T = '00000000-0000-4000-8000-0000000000aa', OTHER = '00000000-0000-4000-8000-0000000000ab', IKEJA = '00000000-0000-4000-8000-0000000000b1';
const code = (c: string) => ({ response: { code: c } });

describe('Recipes (real database)', () => {
  let db: DataSource, recipes: RecipesService, production: ProductionService, stock: StockService;
  let bread: Product, dough: Product, flour: Product, bag: Product, factory: Location, store: Location;
  let amaka: any, kemi: any, musa: any, rules: Record<string, unknown> = {}, n = 0;
  const jobs: any[] = [];
  const repo = (e: any) => db.getRepository<any>(e);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_recipes', [Recipe, ProductionReceipt, Batch, StockMovement, StockBalance, Product, Location, TenantSequence, User, Role, RoleAssignment, PlatformAdmin, PlatformRole, Notice]);
    const audit: any = { record: async () => undefined };
    const products: any = {
      assertActiveProduct: async (tenantId: string, id: string) => repo(Product).findOneByOrFail({ id, tenantId, status: 'active' }),
      findUnit: async (_t: string, unit: string) => ({ code: unit, allowsDecimals: unit === 'KG' }),
    };
    const locations: any = { assertActiveLocation: async (tenantId: string, id: string) => repo(Location).findOneByOrFail({ id, tenantId }) };
    const access: any = { getAccess: async (_t: string, id: string) => new Map(id === musa.userId ? [['recipes.manage', 'all']] : [['recipes.manage', 'all'], ['recipes.approve', 'all']]) };
    stock = new StockService(products, repo(Batch), audit);
    recipes = new RecipesService(db, products, stock, { getOperational: async () => rules } as any, access, new NoticesService(db, { emailLater: async () => ({ sent: true }) } as any, { get: () => undefined } as any), audit, { add: async (kind: string, payload: any) => void jobs.push({ kind, payload }) } as any);
    production = new ProductionService(db, repo(ProductionReceipt), stock, locations, new SequencesService(db), audit, recipes);

    const person = async (fullName: string, permissions: string[] | 'all') => {
      const id = (await repo(User).save({ tenantId: T, fullName, email: `p${++n}@example.com`, passwordHash: 'x', status: 'active' })).id;
      const role = await repo(Role).save({ tenantId: T, name: `Role ${n}`, isSystem: permissions === 'all', permissions: permissions === 'all' ? [] : permissions });
      await repo(RoleAssignment).save({ tenantId: T, userId: id, roleId: role.id, scopeType: 'tenant', branchIds: [] });
      return { userId: id, tenantId: T, email: 'someone@example.com' };
    };
    amaka = await person('Amaka Eze', 'all'); kemi = await person('Kemi Ade', ['recipes.approve']); musa = await person('Musa Bello', ['recipes.manage']);
    const place = (name: string) => repo(Location).save({ tenantId: T, branchId: IKEJA, code: name.toUpperCase(), name, type: 'warehouse' });
    factory = await place('Factory'); store = await place('Store');
  });
  afterAll(() => db?.destroy());

  beforeEach(async () => {
    await db.query('DELETE FROM recipes; DELETE FROM production_receipts; DELETE FROM stock_movements; DELETE FROM stock_balances; DELETE FROM batches; DELETE FROM products; DELETE FROM notices');
    rules = {}; jobs.length = 0;
    const product = (sku: string, name: string, unitCode: string, more = {}) => repo(Product).save({ tenantId: T, sku, name, unitCode, ...more });
    bread = await product('BREAD', 'Bread', 'PCS'); dough = await product('DOUGH', 'Dough', 'KG', { kind: 'material' });
    flour = await product('FLOUR', 'Flour', 'KG', { kind: 'material', isBatchTracked: true, hasExpiry: true }); bag = await product('BAG', 'Bread bag', 'PCS', { kind: 'material' });
  });

  const fill = async (p: Product, quantity: number, where = factory, batchNumber?: string, expiresAt?: string) => {
    const batch = batchNumber ? await repo(Batch).save({ tenantId: T, productId: p.id, batchNumber, expiresAt }) : null;
    await db.transaction((m) => stock.apply(m, amaka, [{ productId: p.id, locationId: where.id, batchId: batch?.id ?? null, quantity, type: 'opening' as any, sourceType: 'test', sourceId: T }]));
  };
  const left = async (p: Product, where = factory) => (await db.query('SELECT coalesce(sum(on_hand), 0)::float AS h, coalesce(sum(reserved), 0)::float AS r FROM stock_balances WHERE product_id = $1 AND location_id = $2', [p.id, where.id]))[0];
  /** 100 loaves: 50 kg flour (2% normal loss) and 100 bags. */
  const send = (by = musa, more: object = {}) => recipes.send(by, { productId: bread.id, makes: 100, allowance: 2, lines: [{ productId: flour.id, quantity: 50, waste: 2 }, { productId: bag.id, quantity: 100 }], ...more });
  const inUse = async (more: object = {}) => recipes.decide(kemi, (await send(musa, more)).id, true);
  const bake = (quantity: number, more: object = {}) => production.create(musa, { locationId: factory.id, productId: bread.id, quantity, ...more });
  const told = async (u: any) => (await repo(Notice).find({ where: { userId: u.userId }, order: { createdAt: 'ASC' } })).map((x: Notice) => x.title);

  describe('approving', () => {
    it('waits for somebody else; the author never approves their own, an owner may', async () => {
      const r = await send();
      expect(r).toMatchObject({ version: 1, status: 'waiting', canDecide: false, canTakeBack: true, waitingFor: ['Amaka Eze', 'Kemi Ade'], product: 'Bread' });
      expect((await recipes.needs(musa, bread.id, 10)).recipe).toBeNull(); // not used yet
      expect(await told(kemi)).toEqual(['The recipe of Bread waits for approval']);
      await expect(recipes.decide(musa, r.id, true)).rejects.toMatchObject(code('OWN_RECIPE'));
      await expect(recipes.decide(kemi, r.id, false)).rejects.toMatchObject(code('REASON_REQUIRED'));
      expect(await recipes.decide(kemi, r.id, true)).toMatchObject({ status: 'active', decidedBy: 'Kemi Ade' });
      expect(await told(musa)).toEqual(['Your recipe of Bread was approved']);
      const own = await send(amaka);
      expect(own).toMatchObject({ version: 2, canDecide: true, current: { version: 1 } });
      expect(await recipes.decide(amaka, own.id, true)).toMatchObject({ status: 'active' });
      expect((await recipes.get(kemi, r.id)).status).toBe('retired');
    });

    it('one version waits at a time; it can be taken back or refused, and what is in use stays', async () => {
      await inUse();
      const r = await send();
      await expect(send(kemi)).rejects.toMatchObject(code('RECIPE_WAITING'));
      await expect(recipes.takeBack(kemi, r.id)).rejects.toMatchObject(code('NOT_YOUR_RECIPE'));
      expect((await recipes.takeBack(musa, r.id)).status).toBe('taken_back');
      const next = await send();
      expect((await recipes.decide(kemi, next.id, false, 'Too much flour')).status).toBe('refused');
      await expect(recipes.decide(kemi, next.id, true)).rejects.toMatchObject(code('RECIPE_NOT_WAITING'));
      expect((await recipes.list(musa, { page: 1, limit: 20 })).data).toMatchObject([{ version: 1, status: 'active', materials: 2, by: 'Musa Bello' }]);
    });

    it('two people sending or approving at the same moment never leave two', async () => {
      const sent = await Promise.allSettled([send(), send(kemi), send(amaka)]);
      expect(sent.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      const id = (sent.find((x) => x.status === 'fulfilled') as any).value.id;
      const done = await Promise.allSettled([recipes.decide(amaka, id, true), recipes.decide(amaka, id, false, 'No')]);
      expect(done.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    });

    it('nothing can be made of itself, also not by a detour', async () => {
      await expect(send(musa, { lines: [{ productId: bread.id, quantity: 1 }] })).rejects.toMatchObject(code('RECIPE_CIRCLE'));
      await recipes.decide(kemi, (await recipes.send(musa, { productId: dough.id, makes: 10, lines: [{ productId: flour.id, quantity: 7 }] })).id, true);
      await inUse({ lines: [{ productId: dough.id, quantity: 60 }] });
      await expect(recipes.send(musa, { productId: flour.id, makes: 1, lines: [{ productId: bread.id, quantity: 1 }] })).rejects.toMatchObject(code('RECIPE_CIRCLE'));
      expect(await repo(Recipe).count({ where: { productId: flour.id } })).toBe(0);
    });

    it('belongs to one business, and the owners hear when one is no longer used', async () => {
      const r = await inUse();
      await expect(recipes.get({ ...amaka, tenantId: OTHER }, r.id)).rejects.toMatchObject(code('RECIPE_NOT_FOUND'));
      await expect(recipes.decide({ ...amaka, tenantId: OTHER }, r.id, true)).rejects.toMatchObject(code('RECIPE_NOT_FOUND'));
      await recipes.retire(kemi, r.id, 'We buy it now');
      expect(await told(amaka)).toContain('Bread has no recipe any more');
      await expect(recipes.retire(kemi, r.id, 'Again')).rejects.toMatchObject(code('RECIPE_NOT_IN_USE'));
      expect(await holdersOf(db, T, 'recipes.approve', IKEJA)).toHaveLength(2);
    });
  });

  describe('making', () => {
    it('takes the materials out as the recipe says, the batch that expires first going first', async () => {
      await inUse();
      await fill(flour, 60, factory, 'F-NEW', '2099-06-30'); await fill(flour, 20, factory, 'F-OLD', '2099-01-31'); await fill(flour, 500, factory, 'F-GONE', '2020-01-31'); await fill(bag, 150);
      expect(await recipes.needs(musa, bread.id, 101, factory.id)).toMatchObject({ canMake: 150, lines: [{ name: 'Flour', expected: 51.51, available: 80 }, { name: 'Bread bag', expected: 101, available: 150 }] });
      const r = await production.view(T, (await bake(100)).id);
      expect(r).toMatchObject({ recipeVersion: 1, quantity: 100, materials: [{ name: 'Flour', expected: 51, used: 51, off: false, batches: [{ batchNumber: 'F-OLD', quantity: 20 }, { batchNumber: 'F-NEW', quantity: 31 }] }, { name: 'Bread bag', used: 100 }] });
      expect([await left(flour), await left(bag), await left(bread)]).toEqual([{ h: 529, r: 0 }, { h: 50, r: 0 }, { h: 100, r: 0 }]);
      expect(jobs).toEqual([]);
      await production.void(amaka, r.id, 'Wrong day');
      expect([await left(flour), await left(bag), await left(bread)]).toEqual([{ h: 580, r: 0 }, { h: 150, r: 0 }, { h: 0, r: 0 }]);
    });

    it('nothing moves when a material is short', async () => {
      await inUse();
      await fill(flour, 80, factory, 'F1', '2099-06-30'); await fill(bag, 40);
      await expect(bake(100)).rejects.toMatchObject({ response: { code: 'MATERIAL_SHORT', message: 'Only 40 PCS of Bread bag at Factory; this needs 100.' } });
      expect([await left(flour), await left(bag), await left(bread)]).toEqual([{ h: 80, r: 0 }, { h: 40, r: 0 }, { h: 0, r: 0 }]);
    });

    it('two runs at once never use the same flour', async () => {
      await inUse();
      await fill(flour, 80, factory, 'F1', '2099-06-30'); await fill(bag, 1000);
      const both = await Promise.allSettled([bake(100), bake(100)]);
      expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(await left(flour)).toEqual({ h: 29, r: 0 });
    });

    it('materials can come from another warehouse', async () => {
      await inUse();
      await fill(flour, 80, store, 'F1', '2099-06-30'); await fill(bag, 100, store);
      await bake(100, { materialsLocationId: store.id });
      expect([await left(flour, store), await left(bread)]).toEqual([{ h: 29, r: 0 }, { h: 100, r: 0 }]);
    });

    it('use far from the recipe needs a reason, and whoever approves recipes hears it', async () => {
      await inUse();
      await fill(flour, 200, factory, 'F1', '2099-06-30'); await fill(bag, 300);
      expect((await bake(100, { materials: [{ productId: flour.id, quantity: 52 }] })).materials[0]).toMatchObject({ used: 52, off: false }); // 2% room
      await expect(bake(100, { materials: [{ productId: flour.id, quantity: 60 }] })).rejects.toMatchObject(code('MATERIAL_REASON_REQUIRED'));
      await expect(bake(100, { materials: [{ productId: flour.id, quantity: 40 }] })).rejects.toMatchObject(code('MATERIAL_REASON_REQUIRED')); // too little is odd too
      await expect(bake(100, { materials: [{ productId: bag.id, quantity: 100.5 }] })).rejects.toMatchObject(code('QUANTITY_INVALID'));
      await expect(bake(100, { materials: [{ productId: dough.id, quantity: 1 }] })).rejects.toMatchObject(code('MATERIAL_NOT_ON_RECIPE'));
      await expect(bake(100, { materials: [{ productId: flour.id, quantity: 0, reason: 'x' }, { productId: bag.id, quantity: 0, reason: 'x' }] })).rejects.toMatchObject(code('MATERIALS_REQUIRED'));
      const r = await bake(100, { materials: [{ productId: flour.id, quantity: 60, reason: 'Wet flour' }] });
      expect(jobs).toEqual([{ kind: 'production.used_differently', payload: { tenantId: T, id: r.id } }]);
      await recipes.tellDifference(T, r.id);
      expect(await told(kemi)).toContain(`${r.number} used other amounts than its recipe`);
      expect((await repo(Notice).findOneByOrFail({ userId: kemi.userId, href: `/production/${r.id}` })).detail).toBe('Flour: 60 KG used, 51 on the recipe');
    });

    it('with loss reports on, a loss can not hide in the recipe', async () => {
      await inUse();
      rules = { lossReports: true };
      await fill(flour, 200, factory, 'F1', '2099-06-30'); await fill(bag, 300);
      await expect(bake(100, { materials: [{ productId: flour.id, quantity: 60, reason: 'Wet flour' }] })).rejects.toMatchObject(code('REPORT_LOSS'));
      expect((await bake(100, { materials: [{ productId: flour.id, quantity: 45, reason: 'Finer flour' }] })).materials[0]).toMatchObject({ used: 45, off: true });
    });

    it('after two counts the counted figure stands: a difference is told, never refused, and the recipe is the one it started with', async () => {
      const first = await inUse();
      await fill(flour, 200, factory, 'F1', '2099-06-30'); await fill(bag, 300);
      const typed = { locationId: factory.id, productId: bread.id, quantity: 100, materials: [{ productId: flour.id, quantity: 51 }] };
      const recipeId = await production.checkMaterials(musa, typed, 'all');
      expect(recipeId).toBe(first.id);
      await inUse({ lines: [{ productId: dough.id, quantity: 60 }] }); // another recipe meanwhile
      rules = { lossReports: true };
      const r = await db.transaction((m) => production.createIn(m, musa, { ...typed, quantity: 90, recipeId })); // the counts agreed on 90
      expect(r).toMatchObject({ recipeId: first.id, materials: [{ expected: 45.9, used: 51, off: true }, { expected: 90, used: 90, off: false }] });
      expect(jobs).toHaveLength(1);
    });

    it('a product without a recipe is made as before', async () => {
      expect(await bake(10)).toMatchObject({ recipeId: null, materials: [] });
      expect(await recipes.needs(musa, bread.id, 10, factory.id)).toEqual({ recipe: null, lines: [], canMake: null });
    });
  });
});
