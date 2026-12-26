/**
 * The plans: made, changed, reordered, retired and deleted here.
 *
 * Changing one that businesses already have asks who gets the change:
 *   all  everybody on it
 *   new  those who have it keep their price and limits, saved as their own
 */
import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, ILike, Not, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { CreatePlanDto, UpdatePlanDto } from './dto/platform.dto';
import { Plan } from './entities/plan.entity';
import { TenantSetup } from './entities/tenant-setup.entity';
import { PlatformErrors } from './platform.errors';

const OWN = ['price', 'maxUsers', 'maxBranches', 'maxQuestions'] as const;

@Injectable()
export class PlatformCatalogService {
  constructor(
    @InjectRepository(Plan) private readonly plans: Repository<Plan>,
    @InjectDataSource() private readonly db: DataSource,
    private readonly audit: AuditService,
  ) {}

  async listPlans() {
    const plans = await this.plans.find({ order: { position: 'ASC', name: 'ASC' } });
    const used = await this.used();
    return plans.map((p) => ({ ...p, tenants: used.get(p.id) ?? 0 }));
  }

  async createPlan(user: AuthUser, dto: CreatePlanDto) {
    await this.nameFree(dto.name);
    const plan = await this.plans.save(this.plans.create({ ...dto, position: await this.plans.count() }));
    await this.record(user, 'platform.plan_created', plan.id, { name: plan.name });
    return plan;
  }

  async updatePlan(user: AuthUser, id: string, { applyTo, ...dto }: UpdatePlanDto) {
    const plan = await this.find(id);
    if (dto.name) await this.nameFree(dto.name, id);
    const changes = Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)) as typeof dto;
    const differs = (k: (typeof OWN)[number] | 'currency' | 'period') => changes[k] !== undefined && changes[k] !== plan[k];
    await this.db.transaction(async (m) => {
      const users = [...OWN, 'currency' as const, 'period' as const].some(differs) ? await m.find(TenantSetup, { where: { planId: id }, lock: { mode: 'pessimistic_write' } }) : [];
      if (users.length && !applyTo) throw PlatformErrors.chooseWho(users.length);
      if (users.length && applyTo === 'new') {
        if (differs('currency') || differs('period')) throw PlatformErrors.copyInstead();
        const kept = Object.fromEntries(OWN.filter(differs).map((k) => [k, plan[k]]));
        await m.save(users.map((s) => Object.assign(s, { limits: { ...kept, ...s.limits } })));
      }
      if (Object.keys(changes).length) await m.update(Plan, id, changes);
    });
    await this.record(user, 'platform.plan_changed', id, { name: plan.name, changed: Object.keys(changes), applyTo });
    return this.find(id);
  }

  async deletePlan(user: AuthUser, id: string) {
    const plan = await this.find(id);
    const n = (await this.used()).get(id) ?? 0;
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

  private async find(id: string) {
    const plan = await this.plans.findOneBy({ id });
    if (!plan) throw PlatformErrors.planNotFound();
    return plan;
  }

  private async used(): Promise<Map<string, number>> {
    const rows: { id: string; n: number }[] = await this.db.query(`SELECT plan_id AS id, count(*)::int AS n FROM tenant_setups WHERE plan_id IS NOT NULL GROUP BY plan_id`);
    return new Map(rows.map((r) => [r.id, r.n]));
  }

  private async nameFree(name: string, except?: string) {
    if (await this.plans.exists({ where: { name: ILike(name.replace(/[\\%_]/g, (c) => `\\${c}`)), ...(except && { id: Not(except) }) } })) throw PlatformErrors.nameTaken(name);
  }

  private record(user: AuthUser, action: string, entityId?: string, details?: Record<string, unknown>) {
    return this.audit.record({ actorUserId: user.userId, action, entityType: 'platform', entityId, details });
  }
}
