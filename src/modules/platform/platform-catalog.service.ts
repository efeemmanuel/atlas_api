/**
 * Sector packs and plans. There are always the same three packs, whose name, look and features can be changed; plans can also be made, reordered, retired and deleted.
 *
 * Changing one that businesses already use asks who gets the change:
 *   all  their features are worked out again
 *   new  they stay exactly as they are; what differs is saved as their own changes
 */
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, EntityTarget, ILike, In, IsNull, Not, Raw, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { allowedIn, findModel, findModule, modelFeatures, MODULES, PackKey, PACKS } from '../settings/catalog';
import { TenantModule } from '../settings/entities/tenant-module.entity';
import { extrasOf } from '../settings/extras';
import { kindsNow } from '../settings/kinds';
import { SettingsService } from '../settings/settings.service';
import { CreatePlanDto, SetupDto, UpdateKindDto, UpdatePackDto, UpdatePlanDto } from './dto/platform.dto';
import { Plan } from './entities/plan.entity';
import { CatalogStatus, SectorPack } from './entities/sector-pack.entity';
import { TenantSetup } from './entities/tenant-setup.entity';
import { FeatureChoice, featuresOn, keepOn, resolveFeatures } from './features';
import { PlatformErrors } from './platform.errors';

@Injectable()
export class PlatformCatalogService implements OnModuleInit {
  private readonly logger = new Logger(PlatformCatalogService.name);

  constructor(
    @InjectRepository(SectorPack) private readonly packs: Repository<SectorPack>,
    @InjectRepository(Plan) private readonly plans: Repository<Plan>,
    @InjectDataSource() private readonly db: DataSource,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================ features

  /** Every feature, with what it needs. For the pack and plan forms. */
  features() {
    return MODULES.map(({ key, name, requires }) => ({ key, name, requires }));
  }

  /** The kinds of business, with what each can tick. For the setup form. */
  async models() {
    const kinds = await kindsNow(this.db);
    const used = await this.usedBy('unnest(models)');
    return kinds.map((m) => ({ ...m, /** Ticked in the catalog, to go back to. */ usual: findModel(m.key)!.features.filter((f) => f.on).map((f) => f.key), tenants: used.get(m.key) ?? 0 }));
  }

  /** What a kind of business is called, and what a business starts with when it is one. Ticks somebody set for one business stay. */
  async updateKind(user: AuthUser, key: string, { applyTo, features, name, description }: UpdateKindDto) {
    const kinds = await kindsNow(this.db);
    const kind = kinds.find((m) => m.key === key);
    if (!kind) throw PlatformErrors.kindNotFound();
    if (name && kinds.some((m) => m.key !== key && m.name.toLowerCase() === name.toLowerCase())) throw PlatformErrors.nameTaken(name);
    const foreign = features?.find((k) => !kind.always.includes(k) && !kind.features.some((f) => f.key === k));
    if (foreign) throw PlatformErrors.notForKind(findModule(foreign)?.name ?? foreign, kind.name);
    const changed = [...(name && name !== kind.name ? ['name'] : []), ...(description && description !== kind.description ? ['description'] : []), ...(features && kind.features.some((f) => f.on !== features.includes(f.key)) ? ['features'] : [])];
    await this.db.transaction(async (m) => {
      const pack = await m.findOne(SectorPack, { where: { key: kind.pack }, lock: { mode: 'pessimistic_write' } });
      if (!pack) throw PlatformErrors.packNotFound();
      const usual = findModel(key)!, before = pack.kinds[key] ?? {};
      const ticks = features ? Object.fromEntries(usual.features.filter((f) => f.on !== features.includes(f.key)).map((f) => [f.key, !f.on])) : before.features;
      const next = sent({ name: name ?? before.name, description: description ?? before.description, features: ticks });
      const users = changed.includes('features') ? await m.createQueryBuilder(TenantSetup, 's').where(':key = ANY(s.models)', { key }).setLock('pessimistic_write').getMany() : [];
      await this.carryOver(m, users, applyTo, user.userId, () => m.update(SectorPack, pack.id, { kinds: { ...pack.kinds, [key]: next } }).then(() => undefined));
    });
    if (changed.length) await this.record(user, 'platform.kind_changed', undefined, { name: name ?? kind.name, changed, applyTo });
    return (await this.models()).find((m) => m.key === key);
  }

  /** What a business would end up with, before anything is saved. */
  async preview(dto: SetupDto) {
    return resolveFeatures(await this.choice(this.db.manager, { packIds: dto.packIds, models: dto.models ?? [], planId: dto.planId ?? null, features: dto.features ?? {}, limits: dto.limits ?? {} }));
  }

  async choice(m: EntityManager, { packIds, models, planId, features: own, limits }: Pick<TenantSetup, 'packIds' | 'models' | 'planId' | 'features' | 'limits'>): Promise<FeatureChoice> {
    const packs = packIds.length ? await m.find(SectorPack, { where: { id: In(packIds) } }) : [];
    const plan = planId ? await m.findOneBy(Plan, { id: planId }) : null;
    const paid = extrasOf(limits.extras, 'pack'), paidKinds = extrasOf(limits.extras, 'kind');
    const chosen = models.length ? (await kindsNow(m)).filter((k) => models.includes(k.key)) : [];
    const featuresOf = (p: SectorPack) => {
      const kinds = chosen.filter((k) => k.pack === p.key);
      return kinds.length ? [...new Set(kinds.flatMap(modelFeatures))] : p.features;
    };
    const kinds = chosen.filter((k) => paidKinds.includes(k.key) && packs.some((p) => p.key === k.pack)).map(modelFeatures);
    return { packs: packs.map(featuresOf), paid: [...packs.filter((p) => p.key && paid.includes(p.key)).map(featuresOf), ...kinds], plan: plan?.features ?? null, own, extras: extrasOf(limits.extras, 'feature') };
  }

  /** Writes a business's setup, and the features that come out of it. */
  async saveSetup(m: EntityManager, setup: TenantSetup, by: string | null) {
    await m.save(TenantSetup, setup);
    await this.settings.setModules(m, setup.tenantId, featuresOn(await this.choice(m, setup)), by);
  }

  // =================================================================== packs

  async listPacks() {
    const packs = await this.packs.find({ order: { position: 'ASC', name: 'ASC' } });
    const used = await this.usedBy('unnest(pack_ids)');
    const setups: Pick<TenantSetup, 'packIds' | 'models'>[] = await this.db.getRepository(TenantSetup).find({ select: { tenantId: true, packIds: true, models: true } });
    /** Businesses with this pack that are none of its kinds: they get the pack's own list. */
    const without = (p: SectorPack) => setups.filter((s) => s.packIds.includes(p.id) && !s.models.some((k) => findModel(k)?.pack === p.key)).length;
    return packs.map(({ kinds: _, ...p }) => ({ ...p, withoutKind: without(p as SectorPack), tenants: used.get(p.id) ?? 0, standard: PACKS.find((x) => x.key === p.key)?.features ?? p.features, allowed: [...allowedIn([p.key])] }));
  }

  async updatePack(user: AuthUser, id: string, { applyTo, ...dto }: UpdatePackDto) {
    const pack = await this.packs.findOneBy({ id });
    if (!pack) throw PlatformErrors.packNotFound();
    if (dto.name) await this.nameFree(SectorPack, dto.name, id);
    const foreign = pack.key ? dto.features?.find((k) => !allowedIn([pack.key]).has(k)) : undefined; // one from before the three has no key
    if (foreign) throw PlatformErrors.otherPack(findModule(foreign)?.name ?? foreign);
    const changes = sent(dto);
    await this.db.transaction(async (m) => {
      const matters = !!dto.features && !sameSet(dto.features, pack.features);
      const users = matters ? await m.createQueryBuilder(TenantSetup, 's').where(':id = ANY(s.pack_ids)', { id }).setLock('pessimistic_write').getMany() : [];
      await this.carryOver(m, users, applyTo, user.userId, () => m.update(SectorPack, id, changes).then(() => undefined));
    });
    await this.record(user, 'platform.pack_changed', id, { name: pack.name, changed: Object.keys(changes), applyTo });
    return this.packs.findOneByOrFail({ id });
  }

  // =================================================================== plans

  async listPlans() {
    const plans = await this.plans.find({ order: { position: 'ASC', name: 'ASC' } });
    const used = await this.usedBy('plan_id');
    return plans.map((p) => ({ ...p, tenants: used.get(p.id) ?? 0 }));
  }

  async createPlan(user: AuthUser, dto: CreatePlanDto) {
    await this.nameFree(Plan, dto.name);
    const plan = await this.plans.save(this.plans.create({ ...dto, position: await this.plans.count() }));
    await this.record(user, 'platform.plan_created', plan.id, { name: plan.name });
    return plan;
  }

  async updatePlan(user: AuthUser, id: string, { applyTo, ...dto }: UpdatePlanDto) {
    const plan = await this.plans.findOneBy({ id });
    if (!plan) throw PlatformErrors.planNotFound();
    if (dto.name) await this.nameFree(Plan, dto.name, id);
    const changes = sent(dto);
    const differs = (k: 'price' | 'currency' | 'period' | 'maxUsers' | 'maxBranches') => changes[k] !== undefined && changes[k] !== plan[k];
    const listDiffers = (k: 'features' | 'themes' | 'scenePacks') => changes[k] !== undefined && !(changes[k] && plan[k] ? sameSet(changes[k], plan[k]) : changes[k] === plan[k]);
    const looks = (['themes', 'scenePacks'] as const).filter(listDiffers);
    const repriced = changes.addOns ? Object.keys(plan.addOns).filter((k) => changes.addOns![k] !== plan.addOns[k]) : [];
    const matters = listDiffers('features') || looks.length > 0 || repriced.length > 0 || (['price', 'currency', 'period', 'maxUsers', 'maxBranches'] as const).some(differs);
    await this.db.transaction(async (m) => {
      const users = matters ? await m.find(TenantSetup, { where: { planId: id }, lock: { mode: 'pessimistic_write' } }) : [];
      if (users.length && applyTo === 'new') {
        if (differs('currency') || differs('period')) throw PlatformErrors.copyInstead();
        // Their price, limits, themes and 3D packs stay too.
        for (const s of users) for (const k of looks) if (!(k in s.limits)) s.limits = { ...s.limits, [k]: plan[k] };
        for (const s of users) for (const k of ['price', 'maxUsers', 'maxBranches'] as const) if (differs(k) && !(k in s.limits)) s.limits = { ...s.limits, [k]: plan[k] };
      }
      // An extra keeps its old price if the change is for new businesses only, or if the plan no longer offers it.
      for (const s of users) {
        const kept = repriced.filter((k) => s.limits.extras?.includes(k) && s.limits.prices?.[k] === undefined && (applyTo === 'new' || changes.addOns![k] === undefined));
        if (kept.length) s.limits = { ...s.limits, prices: { ...s.limits.prices, ...Object.fromEntries(kept.map((k) => [k, plan.addOns[k]])) } };
      }
      await this.carryOver(m, users, applyTo, user.userId, () => m.update(Plan, id, changes).then(() => undefined));
    });
    await this.record(user, 'platform.plan_changed', id, { name: plan.name, changed: Object.keys(changes), applyTo });
    return this.plans.findOneByOrFail({ id });
  }

  async deletePlan(user: AuthUser, id: string) {
    const plan = await this.plans.findOneBy({ id });
    if (!plan) throw PlatformErrors.planNotFound();
    const n = (await this.usedBy('plan_id')).get(id) ?? 0;
    if (n) throw PlatformErrors.inUse(plan.name, n);
    await this.plans.delete(id);
    await this.record(user, 'platform.plan_deleted', id, { name: plan.name });
    return { message: `${plan.name} deleted.` };
  }

  async reorder(user: AuthUser, ids: string[]) {
    await this.db.transaction(async (m) => {
      for (const [position, id] of ids.entries()) await m.update(Plan, id, { position });
    });
    await this.record(user, 'platform.plans_reordered');
    return this.listPlans();
  }

  // ================================================================= helpers

  /** Makes the change, then either gives it to the businesses that use the thing or keeps them as they were. */
  private async carryOver(m: EntityManager, users: TenantSetup[], applyTo: 'all' | 'new' | undefined, by: string, change: () => Promise<void>) {
    if (users.length && !applyTo) throw PlatformErrors.chooseWho(users.length);
    const now = new Map<string, string[]>();
    for (const s of applyTo === 'new' ? users : []) {
      now.set(s.tenantId, (await m.findBy(TenantModule, { tenantId: s.tenantId, enabled: true })).map((r) => r.moduleKey));
    }
    await change();
    for (const s of users) {
      if (applyTo === 'new') s.features = keepOn(now.get(s.tenantId)!, await this.choice(m, s));
      await this.saveSetup(m, s, by);
    }
  }

  private async usedBy(column: 'unnest(pack_ids)' | 'unnest(models)' | 'plan_id'): Promise<Map<string, number>> {
    const rows: { id: string; n: number }[] = await this.db.query(`SELECT id, count(*)::int AS n FROM (SELECT ${column} AS id FROM tenant_setups) x GROUP BY id`);
    return new Map(rows.map((r) => [r.id, r.n]));
  }

  private async nameFree(entity: EntityTarget<SectorPack | Plan>, name: string, except?: string) {
    const taken = await this.db.getRepository(entity).exists({ where: { name: ILike(name.replace(/[\\%_]/g, (c) => `\\${c}`)), ...(except && { id: Not(except) }) } });
    if (taken) throw PlatformErrors.nameTaken(name);
  }

  private record(user: AuthUser, action: string, entityId?: string, details?: Record<string, unknown>) {
    return this.audit.record({ actorUserId: user.userId, action, entityType: 'platform', entityId, details });
  }

  // ================================================================= startup

  /** A feature that no longer exists. Left behind in a plan or a setup, it would be refused the next time somebody saves that. */
  private async forget(key: string) {
    await this.db.transaction(async (m) => {
      await m.query(`DELETE FROM tenant_modules WHERE module_key = $1`, [key]);
      await m.query(`UPDATE plans SET features = array_remove(features, $1) WHERE $1 = ANY(features)`, [key]);
      await m.query(`UPDATE sector_packs SET features = array_remove(features, $1) WHERE $1 = ANY(features)`, [key]);
      await m.query(`UPDATE tenant_setups SET features = features - $1::text WHERE jsonb_exists(features, $1::text)`, [key]);
    });
  }

  /** A feature that came after the businesses, or was part of another one until now: once, everybody with that other one gets it, and so do packs and plans. After that the Atlas team decides. */
  private async cameLater(key: string, beside: string) {
    const [{ n }] = await this.db.query('SELECT count(*)::int AS n FROM tenant_modules WHERE module_key = $1', [key]);
    if (n) return;
    await this.db.transaction(async (m) => {
      for (const table of ['plans', 'sector_packs']) await m.query(`UPDATE ${table} SET features = array_append(features, $1::text) WHERE $2::text = ANY(features) AND NOT $1::text = ANY(features)`, [key, beside]);
      await m.query(`UPDATE tenant_setups SET features = features || jsonb_build_object($1::text, true) WHERE features->>$2::text = 'true'`, [key, beside]);
      await m.query(`INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT tenant_id, $1, true FROM tenant_modules WHERE module_key = $2 AND enabled ON CONFLICT (tenant_id, module_key) DO NOTHING`, [key, beside]);
    });
  }

  async onModuleInit() {
    await this.db.query(`UPDATE tenant_setups SET models = ARRAY[model], model = NULL WHERE model IS NOT NULL`);
    for (const key of ['purchasing', 'counts', 'stock_records', 'transfers', 'ai_orders', 'ai_paperwork']) await this.forget(key);
    await this.cameLater('routes', 'shipments');
    await this.cameLater('hires', 'fleet');
    await this.cameLater('cash', 'shipments');
    await this.threePacks();
    await this.packsApart();
    // Businesses from before packs existed: a setup that keeps what they have.
    const old: { tenantId: string; on: string[] }[] = await this.db.query(
      `SELECT t.id AS "tenantId",
              coalesce((SELECT array_agg(m.module_key::text) FROM tenant_modules m WHERE m.tenant_id = t.id AND m.enabled), '{}') AS on
         FROM tenants t
        WHERE NOT EXISTS (SELECT 1 FROM tenant_setups s WHERE s.tenant_id = t.id)`,
    );
    for (const { tenantId, on } of old) {
      const packs = await this.packs.findBy({ key: In(packsFor(on)) });
      const features = keepOn(on, { packs: packs.map((p) => p.features), plan: null, own: {} });
      await this.db.getRepository(TenantSetup).save({ tenantId, packIds: packs.map((p) => p.id), models: [], planId: null, features, limits: {} });
    }
    if (old.length) this.logger.log(`Gave ${old.length} existing businesses a setup.`);
  }

  /**
   * Atlas is sold as Logistics, Supply chain and Analytics, and nothing else. The first start puts them in; every other pack is taken away, and its businesses move over.
   * Features nobody has any more are switched off, their records are never deleted: the Atlas team can give one back to a business in its setup.
   */
  private async threePacks() {
    await this.db.transaction(async (m) => {
      await m.query(`SELECT pg_advisory_xact_lock(hashtext('three-packs'))`); // two servers may start together
      if (!(await m.exists(SectorPack, { where: { key: Not(IsNull()) } }))) {
        // These were part of others until now, so everybody keeps them: businesses, and what plans allow.
        const split: [added: string, of: string][] = [['analytics', 'reports'], ['assistant', 'reports'], ['warnings', 'reports'], ['plans', '']];
        for (const [added, of] of split) {
          await m.query(`UPDATE plans SET features = array_append(features, $1) WHERE ($2 = '' OR $2 = ANY(features)) AND NOT $1 = ANY(features)`, [added, of]);
          await m.query(`INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT t.id, $1, true FROM tenants t WHERE $2 = '' OR EXISTS (SELECT 1 FROM tenant_modules x WHERE x.tenant_id = t.id AND x.module_key = $2 AND x.enabled) ON CONFLICT (tenant_id, module_key) DO NOTHING`, [added, of]);
        }
        await m.save(SectorPack, PACKS.map((p, position) => m.create(SectorPack, { ...p, position, status: CatalogStatus.ACTIVE })));
        // Businesses without a pack stay on exactly what they had.
        for (const s of await m.find(TenantSetup, { where: { packIds: Raw((c) => `cardinality(${c}) = 0`) } })) await this.keep(m, s);
      }

      const others = await m.find(SectorPack, { where: { key: IsNull() } });
      if (!others.length) return;
      const ids = new Map((await m.find(SectorPack, { where: { key: Not(IsNull()) } })).map((p) => [p.key!, p.id]));
      const now = new Map(others.map((p) => [p.id, packsFor(p.features).map((k) => ids.get(k)!)]));
      const setups = (await m.find(TenantSetup)).filter((s) => s.packIds.some((id) => now.has(id)));
      for (const s of setups) {
        const packIds = [...new Set(s.packIds.flatMap((id) => now.get(id) ?? [id]))];
        // Its pack fits none of the three: it keeps its features as its own.
        if (packIds.length) await this.saveSetup(m, Object.assign(s, { packIds }), null);
        else await this.keep(m, Object.assign(s, { packIds }));
        await this.audit.record({ tenantId: s.tenantId, action: 'platform.packs_replaced', entityType: 'tenant', entityId: s.tenantId }, m);
      }
      await m.delete(SectorPack, { id: In(others.map((p) => p.id)) });
      for (const p of others) await this.audit.record({ action: 'platform.pack_deleted', entityType: 'platform', entityId: p.id, details: { name: p.name, features: p.features } }, m);
      this.logger.log(`Only the three sector packs are left: ${others.length} others taken away, ${setups.length} businesses moved.`);
    });
  }

  /**
   * A pack never holds another pack's features, and neither does a business: a Supply chain screen can't show up for a business with only Logistics.
   * What was ticked before this rule goes off here. Nothing is deleted, so it is all there again when the business gets that pack.
   */
  private async packsApart() {
    await this.db.transaction(async (m) => {
      await m.query(`SELECT pg_advisory_xact_lock(hashtext('three-packs'))`);
      const packs = await m.find(SectorPack, { where: { key: Not(IsNull()) } });
      const changed: string[] = [];
      for (const p of packs) {
        const features = p.features.filter((k) => allowedIn([p.key]).has(k));
        if (features.length === p.features.length) continue;
        changed.push(p.id);
        await m.update(SectorPack, p.id, { features });
      }
      for (const s of await m.find(TenantSetup, { where: { packIds: Raw((c) => `cardinality(${c}) > 0`) }, lock: { mode: 'pessimistic_write' } })) {
        const may = allowedIn(packs.filter((p) => s.packIds.includes(p.id)).map((p) => p.key));
        const wrong = Object.keys(s.features).filter((k) => s.features[k] && !may.has(k));
        if (!wrong.length && !s.packIds.some((id) => changed.includes(id))) continue;
        for (const k of wrong) delete s.features[k];
        const had = (await m.findBy(TenantModule, { tenantId: s.tenantId, enabled: true })).map((r) => r.moduleKey);
        await this.saveSetup(m, s, null);
        const has = new Set((await m.findBy(TenantModule, { tenantId: s.tenantId, enabled: true })).map((r) => r.moduleKey));
        const off = had.filter((k) => !has.has(k)).map((k) => findModule(k)?.name ?? k);
        if (off.length) await this.audit.record({ tenantId: s.tenantId, action: 'platform.packs_apart', entityType: 'tenant', entityId: s.tenantId, details: { off } }, m);
      }
    });
  }

  /** On exactly the features it has now, whatever its packs and plan say. */
  private async keep(m: EntityManager, s: TenantSetup) {
    const on = (await m.findBy(TenantModule, { tenantId: s.tenantId, enabled: true })).map((r) => r.moduleKey);
    s.features = keepOn(on, await this.choice(m, s));
    await m.save(TenantSetup, s);
  }
}

/** Which of the three stand in for a pack from before, by what it held. */
function packsFor(features: string[]): PackKey[] {
  const has = (...keys: string[]) => keys.some((k) => features.includes(k));
  const base: PackKey[] = [...(has('fleet', 'shipments') ? ['logistics' as const] : []), ...(has('products', 'inventory', 'orders', 'production') ? ['supply_chain' as const] : [])];
  return base.length && has('reports') ? [...base, 'analytics'] : base;
}

const sent = <T extends object>(dto: T) => Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)) as T;
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
