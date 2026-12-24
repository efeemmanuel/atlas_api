/**
 * Sector packs and plans: all of them can be made, changed, reordered, retired and deleted from the screen.
 *
 * Changing one that businesses already use asks who gets the change:
 *   all  their features are worked out again
 *   new  they stay exactly as they are; what differs is saved as their own changes
 */
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, EntityTarget, ILike, In, IsNull, Not, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { MODULES, OLD_PACKS, PACKS } from '../settings/catalog';
import { TenantModule } from '../settings/entities/tenant-module.entity';
import { extrasOf } from '../settings/extras';
import { SettingsService } from '../settings/settings.service';
import { CreatePackDto, CreatePlanDto, SetupDto, UpdatePackDto, UpdatePlanDto } from './dto/platform.dto';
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

  /** What a business would end up with, before anything is saved. */
  async preview(dto: SetupDto) {
    return resolveFeatures(await this.choice(this.db.manager, { packIds: dto.packIds, planId: dto.planId ?? null, features: dto.features ?? {}, limits: dto.limits ?? {} }));
  }

  async choice(m: EntityManager, { packIds, planId, features: own, limits }: Pick<TenantSetup, 'packIds' | 'planId' | 'features' | 'limits'>): Promise<FeatureChoice> {
    const packs = packIds.length ? await m.find(SectorPack, { where: { id: In(packIds) } }) : [];
    const plan = planId ? await m.findOneBy(Plan, { id: planId }) : null;
    return { packs: packs.map((p) => p.features), plan: plan?.features ?? null, own, extras: extrasOf(limits.extras, 'feature') };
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
    return packs.map((p) => ({ ...p, tenants: used.get(p.id) ?? 0 }));
  }

  async createPack(user: AuthUser, dto: CreatePackDto) {
    await this.nameFree(SectorPack, dto.name);
    const pack = await this.packs.save(this.packs.create({ ...dto, position: await this.packs.count() }));
    await this.record(user, 'platform.pack_created', pack.id, { name: pack.name });
    return pack;
  }

  async updatePack(user: AuthUser, id: string, { applyTo, ...dto }: UpdatePackDto) {
    const pack = await this.packs.findOneBy({ id });
    if (!pack) throw PlatformErrors.packNotFound();
    if (dto.name) await this.nameFree(SectorPack, dto.name, id);
    const changes = sent(dto);
    await this.db.transaction(async (m) => {
      const matters = !!dto.features && !sameSet(dto.features, pack.features);
      const users = matters ? await m.createQueryBuilder(TenantSetup, 's').where(':id = ANY(s.pack_ids)', { id }).setLock('pessimistic_write').getMany() : [];
      await this.carryOver(m, users, applyTo, user.userId, () => m.update(SectorPack, id, changes).then(() => undefined));
    });
    await this.record(user, 'platform.pack_changed', id, { name: pack.name, changed: Object.keys(changes), applyTo });
    return this.packs.findOneByOrFail({ id });
  }

  async deletePack(user: AuthUser, id: string) {
    const pack = await this.packs.findOneBy({ id });
    if (!pack) throw PlatformErrors.packNotFound();
    const n = (await this.usedBy('unnest(pack_ids)')).get(id) ?? 0;
    if (n) throw PlatformErrors.inUse(pack.name, n);
    await this.packs.delete(id);
    await this.record(user, 'platform.pack_deleted', id, { name: pack.name });
    return { message: `${pack.name} deleted.` };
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

  async reorder(user: AuthUser, what: 'packs' | 'plans', ids: string[]) {
    await this.db.transaction(async (m) => {
      for (const [position, id] of ids.entries()) await m.update(what === 'packs' ? SectorPack : Plan, id, { position });
    });
    await this.record(user, `platform.${what}_reordered`);
    return what === 'packs' ? this.listPacks() : this.listPlans();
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

  private async usedBy(column: 'unnest(pack_ids)' | 'plan_id'): Promise<Map<string, number>> {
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

  async onModuleInit() {
    await this.threePacks();
    // Businesses from before packs existed: a setup that keeps what they have.
    const old: { tenantId: string; preset: string | null; on: string[] }[] = await this.db.query(
      `SELECT t.id AS "tenantId", o.sector_preset::text AS preset,
              coalesce((SELECT array_agg(m.module_key::text) FROM tenant_modules m WHERE m.tenant_id = t.id AND m.enabled), '{}') AS on
         FROM tenants t LEFT JOIN organisation_settings o ON o.tenant_id = t.id
        WHERE NOT EXISTS (SELECT 1 FROM tenant_setups s WHERE s.tenant_id = t.id)`,
    );
    for (const { tenantId, preset, on } of old) {
      const packs = await this.packs.findBy({ key: In(OLD_PACKS.find((p) => p.preset === preset)?.now ?? []) });
      const features = keepOn(on, { packs: packs.map((p) => p.features), plan: null, own: {} });
      await this.db.getRepository(TenantSetup).save({ tenantId, packIds: packs.map((p) => p.id), planId: null, features, limits: {} });
    }
    if (old.length) this.logger.log(`Gave ${old.length} existing businesses a setup.`);
  }

  /**
   * Once: Atlas is sold as Logistics, Supply chain and Analytics. The four packs from before are retired, and the businesses that had one move over.
   * Features nobody has any more are switched off, never deleted: the Atlas team can give one back to a business in its setup.
   */
  private async threePacks() {
    await this.db.transaction(async (m) => {
      await m.query(`SELECT pg_advisory_xact_lock(hashtext('three-packs'))`); // two servers may start together
      if (await m.exists(SectorPack, { where: { key: Not(IsNull()) } })) return;

      // These were part of others until now, so everybody keeps them: businesses, plans, and packs the Atlas team made.
      const split: [added: string, of: string][] = [['analytics', 'reports'], ['assistant', 'reports'], ['warnings', 'reports'], ['plans', '']];
      for (const [added, of] of split) {
        for (const table of ['sector_packs', 'plans']) await m.query(`UPDATE ${table} SET features = array_append(features, $1) WHERE ($2 = '' OR $2 = ANY(features)) AND NOT $1 = ANY(features)`, [added, of]);
        await m.query(`INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT t.id, $1, true FROM tenants t WHERE $2 = '' OR EXISTS (SELECT 1 FROM tenant_modules x WHERE x.tenant_id = t.id AND x.module_key = $2 AND x.enabled) ON CONFLICT (tenant_id, module_key) DO NOTHING`, [added, of]);
      }

      const before = await m.find(SectorPack, { where: { name: In(OLD_PACKS.map((p) => p.name)) } });
      await m.query(`UPDATE sector_packs SET position = position + $1`, [PACKS.length]);
      const packs = new Map<string, string>();
      for (const [position, { key, name, ...p }] of PACKS.entries()) {
        const taken = await m.exists(SectorPack, { where: { name: ILike(name) } });
        packs.set(key, (await m.save(SectorPack, m.create(SectorPack, { ...p, key, name: taken ? `${name} (Atlas)` : name, position, status: CatalogStatus.ACTIVE }))).id);
      }
      if (before.length) await m.update(SectorPack, { id: In(before.map((p) => p.id)) }, { status: CatalogStatus.RETIRED });

      const oldIds = new Map(before.map((p) => [p.id, OLD_PACKS.find((o) => o.name === p.name)!.now]));
      let moved = 0;
      for (const s of await m.find(TenantSetup)) {
        if (!s.packIds.some((id) => oldIds.has(id))) {
          // No old pack: on exactly what it had. Only what was split off is noted down with it.
          const on = (await m.findBy(TenantModule, { tenantId: s.tenantId, enabled: true })).map((r) => r.moduleKey);
          s.features = keepOn(on, await this.choice(m, s));
          await m.save(TenantSetup, s);
          continue;
        }
        s.packIds = [...new Set(s.packIds.flatMap((id) => oldIds.get(id)?.map((k) => packs.get(k)!) ?? [id]))];
        await this.saveSetup(m, s, null);
        await this.audit.record({ tenantId: s.tenantId, action: 'platform.packs_replaced', entityType: 'tenant', entityId: s.tenantId }, m);
        moved++;
      }
      this.logger.log(`Three sector packs are in place. ${moved} businesses moved to them.`);
    });
  }
}

const sent = <T extends object>(dto: T) => Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)) as T;
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
