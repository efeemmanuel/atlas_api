/** PackRequestsService: a business asks for another sector pack, the Atlas team says yes or no. */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { ownersOf } from '../access/holders';
import { ATLAS } from '../notices/notice.entity';
import { NoticesService } from '../notices/notices.service';
import { findModel, findModule, modelFeatures, PACKS } from '../settings/catalog';
import { kindsNow } from '../settings/kinds';
import { TenantModule } from '../settings/entities/tenant-module.entity';
import { AskForPackDto } from './dto/platform.dto';
import { PackRequest } from './entities/pack-request.entity';
import { Plan } from './entities/plan.entity';
import { CatalogStatus, SectorPack } from './entities/sector-pack.entity';
import { TenantSetup } from './entities/tenant-setup.entity';
import { PlatformCatalogService } from './platform-catalog.service';
import { PlatformErrors } from './platform.errors';
import { PlatformTenantsService } from './platform-tenants.service';

const PG_UNIQUE_VIOLATION = '23505';
const packName = (key: string) => PACKS.find((p) => p.key === key)?.name ?? key;
/** "Supply chain, as a small business owner" */

@Injectable()
export class PackRequestsService {
  constructor(
    private readonly db: DataSource,
    private readonly tenants: PlatformTenantsService,
    private readonly catalog: PlatformCatalogService,
    private readonly access: AccessService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
  ) {}

  // ============================================================ the business

  /** Every pack: what it has, what it can ask for, what that brings and costs. */
  async options(tenantId: string) {
    const setup = await this.tenants.setupOf(this.db.manager, tenantId);
    const packs = await this.db.getRepository(SectorPack).find({ where: { status: CatalogStatus.ACTIVE }, order: { position: 'ASC' } });
    const plan = setup.planId ? await this.db.getRepository(Plan).findOneBy({ id: setup.planId }) : null;
    const on = new Set((await this.db.getRepository(TenantModule).findBy({ tenantId, enabled: true })).map((m) => m.moduleKey));
    const brings = (features: string[]) => features.filter((k) => !on.has(k)).map((k) => findModule(k)?.name ?? k);
    const waiting = await this.db.getRepository(PackRequest).findBy({ tenantId, status: 'waiting' });
    const kinds = await kindsNow(this.db);
    return {
      currency: plan?.currency ?? null,
      period: plan?.period ?? null,
      packs: packs.filter((p) => p.key).map((p) => ({
        key: p.key!, name: p.name, description: p.description, has: setup.packIds.includes(p.id), /** Has it with everything in it, so there is no other kind to ask for. */ whole: setup.packIds.includes(p.id) && !this.kindsIn(setup, p.key!).length,
        price: plan?.addOns[`pack:${p.key}`] ?? null,
        brings: brings(p.features),
        models: kinds.filter((m) => m.pack === p.key).map((m) => ({ key: m.key, name: m.name, description: m.description, on: setup.models.includes(m.key), price: plan?.addOns[`kind:${m.key}`] ?? null, brings: brings(modelFeatures(m)) })),
        waiting: waiting.find((r) => r.pack === p.key)?.id ?? null,
      })),
    };
  }

  async mine(tenantId: string) {
    return { data: await this.rows('r.tenant_id = $1', [tenantId]) };
  }

  async ask(user: AuthUser, dto: AskForPackDto) {
    const model = await this.kind(dto.model);
    if (model && model.pack !== dto.pack) throw PlatformErrors.modelNeedsPack(model.name, packName(model.pack));
    const setup = await this.tenants.setupOf(this.db.manager, user.tenantId);
    const pack = await this.packOf(this.db.manager, dto.pack);
    // In a pack it has, it can ask for another kind of business, unless that pack is there whole already.
    if (setup.packIds.includes(pack.id) && (!model || setup.models.includes(model.key) || !this.kindsIn(setup, dto.pack).length)) throw PlatformErrors.hasAlready(model && this.kindsIn(setup, dto.pack).length ? model.name : pack.name);
    // On an add-on alone there is nothing to look at.
    if (dto.pack === 'analytics' && !setup.packIds.length) throw PlatformErrors.analyticsAlone();
    const r = await this.db.getRepository(PackRequest).save({ tenantId: user.tenantId, pack: dto.pack, model: model?.key ?? null, note: dto.note || null, askedBy: user.userId }).catch((e) => {
      throw e.driverError?.code === PG_UNIQUE_VIOLATION ? PlatformErrors.requestWaiting(pack.name) : e;
    });
    await this.record(user, r, 'pack.requested');
    const [{ name }] = await this.db.query('SELECT name FROM tenants WHERE id = $1', [user.tenantId]);
    const team: { id: string }[] = await this.db.query(`SELECT DISTINCT a.id FROM platform_admins a JOIN platform_roles r ON r.id = ANY(a.role_ids) WHERE a.active AND (r.is_system OR r.permissions ? 'businesses.setup')`);
    await this.notices.tell(ATLAS, team.map((x) => x.id), { title: `${name} asks for ${await this.wanted(r)}`, detail: r.note ?? undefined, href: `/platform/tenants/${user.tenantId}`, email: true });
    return this.mine(user.tenantId);
  }

  async cancel(user: AuthUser, id: string) {
    const done = await this.db.getRepository(PackRequest).update({ id, tenantId: user.tenantId, status: 'waiting' }, { status: 'cancelled', decidedBy: user.userId, decidedAt: new Date() });
    if (!done.affected) throw PlatformErrors.requestDecided();
    await this.record(user, { ...(await this.db.getRepository(PackRequest).findOneByOrFail({ id })) }, 'pack.request_cancelled');
    return this.mine(user.tenantId);
  }

  // =========================================================== the Atlas team

  async waiting(tenantId?: string) {
    return { data: await this.rows(`r.status = 'waiting' AND ($1::uuid IS NULL OR r.tenant_id = $1)`, [tenantId ?? null]) };
  }

  /** Gives the pack beside what the business has. Its price goes on the next bill by itself. */
  async approve(user: AuthUser, id: string, price?: number) {
    const r = await this.db.transaction(async (m) => {
      const r = await this.take(m, id);
      const before = await this.tenants.setupOf(m, r.tenantId, true);
      const pack = await this.packOf(m, r.pack);
      const more = before.packIds.includes(pack.id); // another kind of business in a pack it has
      if (more && (!r.model || before.models.includes(r.model))) throw PlatformErrors.hasAlready((await this.kind(r.model))?.name ?? pack.name);
      const plan = before.planId ? await m.findOneBy(Plan, { id: before.planId }) : null;
      const key = more ? `kind:${r.model}` : `pack:${r.pack}`, listed = plan?.addOns[key];
      const agreed = plan ? (price ?? listed ?? 0) : null;
      const { prices = {}, ...limits } = before.limits;
      const kept = Object.fromEntries(Object.entries(prices).filter(([k]) => k !== key));
      if (agreed !== null && agreed !== listed) kept[key] = agreed;
      const after = m.create(TenantSetup, {
        ...before, packIds: more ? before.packIds : [...before.packIds, pack.id], models: [...before.models, ...(r.model ? [r.model] : [])],
        limits: { ...limits, extras: [...new Set([...(limits.extras ?? []), key])], ...(Object.keys(kept).length && { prices: kept }) },
      });
      const had = (await m.findBy(TenantModule, { tenantId: r.tenantId, enabled: true })).map((x) => x.moduleKey);
      await this.catalog.saveSetup(m, after, user.userId);
      const now = (await m.findBy(TenantModule, { tenantId: r.tenantId, enabled: true })).map((x) => x.moduleKey);
      await this.access.createStarterRoles(m, r.tenantId, now, had);
      Object.assign(r, { status: 'approved', decidedBy: user.userId, decidedAt: new Date(), price: agreed });
      await m.save(r);
      const pick = ({ packIds, models, planId, features, limits: l }: TenantSetup) => ({ packIds, models, planId, features, limits: l });
      await this.audit.record({ tenantId: r.tenantId, actorUserId: user.userId, action: 'platform.setup_changed', entityType: 'tenant', entityId: r.tenantId, details: { before: pick(before), after: pick(after), request: r.id } }, m);
      return r;
    });
    await this.answer(r, { title: `You have ${await this.wanted(r)} now`, detail: 'Reload the page to see the new screens. What you had is unchanged.' });
    return this.waiting();
  }

  async refuse(user: AuthUser, id: string, reason: string) {
    const r = await this.db.transaction(async (m) => {
      const r = await this.take(m, id);
      return m.save(Object.assign(r, { status: 'refused', decidedBy: user.userId, decidedAt: new Date(), answer: reason }));
    });
    await this.record(user, r, 'platform.request_refused');
    await this.answer(r, { title: `Atlas said no to ${await this.wanted(r)}`, detail: reason });
    return this.waiting();
  }

  // ================================================================= helpers

  /** By the name it has now. */
  private async kind(key: string | null | undefined) {
    return key ? (await kindsNow(this.db)).find((k) => k.key === key) : undefined;
  }

  private async wanted(r: Pick<PackRequest, 'pack' | 'model'>) {
    return [packName(r.pack), (await this.kind(r.model))?.name].filter(Boolean).join(': ');
  }

  private kindsIn(setup: TenantSetup, pack: string) {
    return setup.models.filter((k) => findModel(k)?.pack === pack);
  }

  private async take(m: EntityManager, id: string) {
    const r = await m.findOne(PackRequest, { where: { id }, lock: { mode: 'pessimistic_write' } });
    if (!r) throw PlatformErrors.requestNotFound();
    if (r.status !== 'waiting') throw PlatformErrors.requestDecided();
    return r;
  }

  private async packOf(m: EntityManager, key: PackRequest['pack']) {
    const pack = await m.findOneBy(SectorPack, { key });
    if (!pack) throw PlatformErrors.packNotFound();
    if (pack.status === CatalogStatus.RETIRED) throw PlatformErrors.retired(pack.name);
    return pack;
  }

  private async answer(r: PackRequest, what: { title: string; detail: string }) {
    await this.notices.tell(r.tenantId, [r.askedBy, ...(await ownersOf(this.db, r.tenantId))], { ...what, href: '/settings', email: true });
  }

  private async rows(where: string, params: unknown[]) {
    const rows: (PackRequest & { tenant: string; askedByName: string | null; listed: number | null; currency: string | null; period: string | null })[] = await this.db.query(
      `SELECT r.id, r.tenant_id AS "tenantId", t.name AS tenant, r.pack, r.model, r.note, r.status, r.answer, r.price::float8 AS price, r.created_at AS "createdAt", r.decided_at AS "decidedAt",
              coalesce((SELECT full_name FROM users WHERE id = r.asked_by), (SELECT full_name FROM platform_admins WHERE id = r.asked_by)) AS "askedByName",
              (l.add_ons->>CASE WHEN r.model IS NOT NULL AND EXISTS (SELECT 1 FROM sector_packs p WHERE p.id = ANY(s.pack_ids) AND p.key = r.pack) THEN 'kind:' || r.model ELSE 'pack:' || r.pack END)::float8 AS listed, l.currency, l.period
         FROM pack_requests r JOIN tenants t ON t.id = r.tenant_id LEFT JOIN tenant_setups s ON s.tenant_id = r.tenant_id LEFT JOIN plans l ON l.id = s.plan_id
        WHERE ${where} ORDER BY r.created_at DESC LIMIT 100`, params);
    const kinds = await kindsNow(this.db);
    return rows.map((r) => ({ ...r, packName: packName(r.pack), modelName: kinds.find((k) => k.key === r.model)?.name ?? null }));
  }

  private async record(user: AuthUser, r: PackRequest, action: string) {
    return this.audit.record({ tenantId: r.tenantId, actorUserId: user.userId, action, entityType: 'tenant', entityId: r.tenantId, details: { name: await this.wanted(r), ...(r.answer && { reason: r.answer }) } });
  }
}
