/**
 * PlansService: what a plan asks for, before and while it runs.
 *   Every figure is a sum over the business's own records, never a guess dressed up as one:
 *   - days to make goods: what this branch really made per working day, once there are three such days
 *   - other steps: how long they took before, once three jobs did them, else the time written in the process
 *   - materials: the recipe in use, against what is free in the branch
 *   - loads: the weight of the goods against what the branch's vehicles may carry
 *   Null means "not known" or "not yours to see"; the screen says so.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RecipesService } from '../production/recipes.service';
import { SettingsService } from '../settings/settings.service';
import { measureOf } from '../vehicles/capacity';
import { PlannedGoods, StepDef } from './process.entity';

const MINUTE = 60_000;
const DAY = 1440;
/** Fewer than this many times is luck, not a pattern. */
const ENOUGH = 3;
const round = (n: number, by = 1000) => Math.round(n * by) / by;

export interface TimedStep extends StepDef { from: 'output' | 'history' | 'process' | null; plannedAt: Date | null }
export interface Estimate {
  startsAt: Date; endsAt: Date | null; dueOn: string | null;
  /** Days between the last step and the day it has to be finished. Below zero: too late. */
  spareDays: number | null;
  steps: TimedStep[];
  /** The steps make the goods. Otherwise they have to be in stock. */
  makes: boolean;
  goods: (PlannedGoods & { free: number | null; short: number | null; hasRecipe: boolean | null; perDay: number | null; days: number | null })[];
  materials: { productId: string; name: string; unit: string; needed: number; free: number | null; short: number | null }[] | null;
  load: { kg: number; unweighed: number; vehicles: number | null; trips: number | null; fleet: number } | null;
  money: { cost: number | null; costUnknown: number; value: number | null; priceUnknown: number } | null;
}
export interface Ask { branchId: string; goods: PlannedGoods[]; steps: StepDef[]; versionId: string | null; startsOn: string | null; dueOn: string | null }

@Injectable()
export class PlansService {
  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly recipes: RecipesService,
  ) {}

  /** The business's own day. */
  async today(tenantId: string, db: DataSource | EntityManager = this.db): Promise<string> {
    return (await db.query(`SELECT (now() AT TIME ZONE timezone)::date::text AS day FROM organisation_settings WHERE tenant_id = $1`, [tenantId]))[0].day;
  }

  async estimate(user: AuthUser, ask: Ask): Promise<Estimate> {
    const t = user.tenantId;
    const held = await this.access.getAccess(t, user.userId);
    const [stock, production, shipments, fleet] = await Promise.all(['inventory', 'production', 'shipments', 'fleet'].map((m) => this.settings.isModuleEnabled(t, m)));
    const may = (permission: string) => { const s = held.get(permission); return !!s && (s === 'all' || s.includes(ask.branchId)); };
    const seesStock = stock && may('inventory.view');
    const makes = ask.steps.some((s) => s.doneWhen === 'goods_made');
    const moves = ask.steps.some((s) => s.doneWhen && ['driver_assigned', 'goods_left', 'transfer_sent'].includes(s.doneWhen));
    const ids = ask.goods.flatMap((g) => g.productId ?? []);

    const [facts, output, free, plans] = await Promise.all([
      this.products(t, ids),
      makes ? this.output(t, ask.branchId, ids) : new Map<string, number>(),
      seesStock ? this.free(t, ask.branchId, ids) : null,
      makes && production ? Promise.all(ask.goods.map((g) => (g.productId ? this.recipes.plan(this.db.manager, t, g.productId, g.planned) : null))) : [],
    ]);
    const goods = ask.goods.map((g, i) => {
      const id = g.productId ?? '';
      const perDay = output.get(id) ?? null, there = free && g.productId ? (free.get(id) ?? 0) : null;
      return { ...g, free: there, short: makes || there === null ? null : round(Math.max(0, g.planned - there)), hasRecipe: makes && g.productId ? !!plans[i] : null, perDay, days: perDay ? round(g.planned / perDay, 10) : null };
    });

    // Recipes can be a secret: only for whoever may open them.
    let materials: Estimate['materials'] = null;
    const needed = new Map<string, { name: string; unit: string; needed: number }>();
    for (const p of plans) for (const l of p?.lines ?? []) needed.set(l.productId, { name: l.name, unit: l.unitCode, needed: round((needed.get(l.productId)?.needed ?? 0) + l.expected) });
    if (needed.size && may('recipes.view')) {
      const there = seesStock ? await this.free(t, ask.branchId, [...needed.keys()]) : null;
      materials = [...needed].map(([productId, x]) => {
        const has = there ? (there.get(productId) ?? 0) : null;
        return { productId, ...x, free: has, short: has === null ? null : round(Math.max(0, x.needed - has)) };
      });
    }

    const steps = await this.timed(t, ask, goods);
    const { startsAt, timezone } = await this.starts(t, ask.startsOn);
    let at = +startsAt;
    for (const s of steps) if (s.minutes) s.plannedAt = new Date((at += s.minutes * MINUTE));
    const endsAt = at > +startsAt ? new Date(at) : null;
    const spare = endsAt && ask.dueOn ? await this.db.query(`SELECT $1::date - ($2::timestamptz AT TIME ZONE $3)::date AS days`, [ask.dueOn, endsAt, timezone]) : null;

    return {
      startsAt, endsAt, dueOn: ask.dueOn, spareDays: spare ? Number(spare[0].days) : null, steps, makes, goods, materials,
      load: moves && ids.length ? await this.load(t, ask, facts, shipments && fleet && may('vehicles.view')) : null,
      money: await this.money(t, ask, facts, makes ? needed : null, { costs: may('private.costs') && (!makes || may('recipes.view')), prices: may('private.prices') }, goods),
    };
  }

  // ===================================================================== parts

  private async products(tenantId: string, ids: string[]) {
    const rows: { id: string; kg: number | null; cost: number | null; price: number | null }[] = ids.length ? await this.db.query(`SELECT id, weight_kg::float8 AS kg, cost_price::float8 AS cost, price::float8 AS price FROM products WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenantId, ids]) : [];
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** What may be used now: in the branch's warehouses, not set aside, not expired or recalled. */
  private async free(tenantId: string, branchId: string, ids: string[]) {
    const rows: { id: string; free: number }[] = ids.length ? await this.db.query(
      `SELECT s.product_id AS id, sum(greatest(s.on_hand - s.reserved, 0))::float8 AS free FROM stock_balances s JOIN locations l ON l.id = s.location_id AND l.tenant_id = s.tenant_id LEFT JOIN batches b ON b.id = s.batch_id
        WHERE s.tenant_id = $1 AND l.branch_id = $2 AND s.product_id = ANY($3::uuid[]) AND (b.id IS NULL OR (b.status::text = 'active' AND (b.expires_at IS NULL OR b.expires_at >= current_date))) GROUP BY 1`,
      [tenantId, branchId, ids]) : [];
    return new Map(rows.map((r) => [r.id, r.free]));
  }

  /** What this branch makes of each product on a day it makes any, over the last half year. */
  private async output(tenantId: string, branchId: string, ids: string[]) {
    const rows: { id: string; perDay: number }[] = ids.length ? await this.db.query(
      `SELECT product_id AS id, (sum(quantity) / count(DISTINCT day))::float8 AS "perDay" FROM day_totals
        WHERE tenant_id = $1 AND branch_id = $2 AND kind = 'stock.production' AND product_id = ANY($3::uuid[]) AND day >= current_date - 180
        GROUP BY 1 HAVING count(DISTINCT day) >= ${ENOUGH} AND sum(quantity) > 0`,
      [tenantId, branchId, ids]) : [];
    return new Map(rows.map((r) => [r.id, round(r.perDay, 100)]));
  }

  private async timed(tenantId: string, ask: Ask, goods: Estimate['goods']): Promise<TimedStep[]> {
    const past: { position: number; minutes: number }[] = ask.versionId ? await this.db.query(
      `SELECT s.position, greatest(1, round(avg(extract(epoch FROM s.done_at - s.started_at) / 60)))::int AS minutes
         FROM process_run_steps s JOIN process_runs r ON r.id = s.run_id
        WHERE r.version_id = $1 AND r.tenant_id = $2 AND r.status <> 'cancelled' AND s.status = 'done' AND s.done_at > s.started_at GROUP BY s.position HAVING count(*) >= ${ENOUGH}`,
      [ask.versionId, tenantId]) : [];
    const known = new Map(past.map((p) => [p.position, p.minutes]));
    // One product after the other; without enough days for each of them there is no figure.
    const days = goods.length && goods.every((g) => g.days) ? Math.ceil(goods.reduce((n, g) => n + g.days!, 0) - 1e-6) : null;
    return ask.steps.map((s, i) => {
      if (s.doneWhen === 'goods_made' && days) return { ...s, minutes: days * DAY, from: 'output', plannedAt: null };
      if (known.has(i)) return { ...s, minutes: known.get(i)!, from: 'history', plannedAt: null };
      return { ...s, from: s.minutes ? 'process' : null, plannedAt: null };
    });
  }

  /** Eight in the morning of the day chosen; today or earlier means now. */
  private async starts(tenantId: string, startsOn: string | null): Promise<{ startsAt: Date; timezone: string }> {
    const [r] = await this.db.query(`SELECT timezone, CASE WHEN $2::date > (now() AT TIME ZONE timezone)::date THEN ($2::date + time '08:00') AT TIME ZONE timezone ELSE now() END AS at FROM organisation_settings WHERE tenant_id = $1`, [tenantId, startsOn]);
    return { startsAt: new Date(r.at), timezone: r.timezone };
  }

  private async load(tenantId: string, ask: Ask, facts: Map<string, { kg: number | null }>, seesFleet: boolean): Promise<Estimate['load']> {
    const weigh = ask.goods.map((g) => (g.productId ? facts.get(g.productId)?.kg : null));
    const kg = round(ask.goods.reduce((n, g, i) => n + g.planned * (weigh[i] ?? 0), 0), 10);
    const unweighed = weigh.filter((w) => !w).length;
    const rows: { capacity: number; unit: string | null }[] = seesFleet ? await this.db.query(`SELECT capacity::float8 AS capacity, capacity_unit AS unit FROM vehicles WHERE tenant_id = $1 AND branch_id = $2 AND status = 'active' AND capacity > 0`, [tenantId, ask.branchId]) : [];
    const carry = rows.flatMap((v) => { const m = measureOf(v.unit); return m?.kind === 'kg' ? [v.capacity * m.times] : []; }).sort((a, b) => b - a);
    const all = carry.reduce((n, c) => n + c, 0);
    if (!kg || !all) return { kg, unweighed, vehicles: null, trips: null, fleet: carry.length };
    // The fewest vehicles that carry it at once, biggest first; if all of them together can't, how often each has to go.
    let vehicles = 0;
    for (let left = kg; left > 0 && vehicles < carry.length; vehicles++) left -= carry[vehicles];
    return { kg, unweighed, vehicles, trips: Math.ceil(kg / all - 1e-9), fleet: carry.length };
  }

  /** What the goods cost (the materials, when they are still to be made) and what they sell for. */
  private async money(tenantId: string, ask: Ask, facts: Map<string, { cost: number | null; price: number | null }>, materials: Map<string, { needed: number }> | null, sees: { costs: boolean; prices: boolean }, goods: Estimate['goods']): Promise<Estimate['money']> {
    if ((!sees.costs && !sees.prices) || !ask.goods.length) return null;
    const total = (rows: { n: number; each: number | null | undefined }[]) => {
      const known = rows.filter((r) => r.each);
      return { sum: known.length ? round(known.reduce((t, r) => t + r.n * r.each!, 0), 100) : null, unknown: rows.length - known.length };
    };
    let cost: { sum: number | null; unknown: number } = { sum: null, unknown: 0 };
    if (sees.costs) {
      const of = materials ? await this.products(tenantId, [...materials.keys()]) : null;
      cost = of ? total([...materials!].map(([id, m]) => ({ n: m.needed, each: of.get(id)?.cost }))) : total(ask.goods.map((g) => ({ n: g.planned, each: g.productId ? facts.get(g.productId)?.cost : null })));
      if (materials) cost.unknown += goods.filter((g) => !g.hasRecipe).length;
    }
    const value = sees.prices ? total(ask.goods.map((g) => ({ n: g.planned, each: g.productId ? facts.get(g.productId)?.price : null }))) : { sum: null, unknown: 0 };
    return { cost: cost.sum, costUnknown: cost.unknown, value: value.sum, priceUnknown: value.unknown };
  }
}
