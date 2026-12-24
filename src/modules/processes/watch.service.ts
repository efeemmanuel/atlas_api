/**
 * WatchService: what the past of a process says about this one. Plain sums, no AI: how long its steps usually take, so when it should be finished; what usually
 * goes missing, and at which step; and when the next batch should start. Every sentence has its reason. Too little past says nothing, or says that it is too little.
 * Whoever only counts gets times, never a number of goods.
 */
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService, BranchScope } from '../access/access.service';
import { AnalyticsService, Context } from '../analytics/analytics.service';
import type { AnalyticsQuery } from '../analytics/analytics.dto';
import { addDays, daysBetween, todayIn } from '../billing/days';
import { SettingsService } from '../settings/settings.service';
import { ProcessErrors } from './processes.errors';
import { RunsService } from './runs.service';

export interface Said { key: string; tone: 'bad' | 'warn' | 'info' | 'good'; text: string; why: string }
export interface NextBatch {
  productId: string; name: string; unit: string;
  /** In stock and free, and still to come with processes that are open or drafted. */
  free: number; coming: number;
  /** Null: too little went out in the last four weeks to say anything. */
  perWeek: number | null; runsOutOn: string | null; takesDays: number | null; startBy: string | null; quantity: number | null; lastsDays: number | null;
}
export interface Seen {
  finish: { at: Date | null; unknown: string[]; past: number } | null;
  steps: { id: string; usual: number | null; times: number }[];
  loss: { came: number; missing: number; share: number; usual: number | null; past: number } | null;
  next: NextBatch[] | null;
  says: Said[];
}
export interface ProcessFigures { closed: number; days: number | null; counts: number; recounted: number; approveHours: number | null; came?: number; missing?: number; short?: number; share?: number | null }

/** Fewer than this is chance, not a habit. */
const ENOUGH = 3;
const SPARE = 2;
const MINUTE = 60_000, DAY = 1440;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const long = (m: number) => (m < 90 ? plural(Math.max(1, Math.round(m)), 'minute') : m < 2 * DAY ? plural(Math.round(m / 60), 'hour') : `${Math.round(m / 144) / 10} days`);
const num = (n: number) => new Intl.NumberFormat('en-NG', { maximumFractionDigits: 1 }).format(n);
const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Goods of approved counts `c`: what came in, and what was missing afterwards. Short when it came in is the sender's, so it is counted apart. */
const GOODS = `coalesce(sum((i->>'counted')::numeric) FILTER (WHERE c.kind = 'in'), 0)::float8 AS came,
  coalesce(sum(greatest((i->>'expected')::numeric - (i->>'counted')::numeric, 0)) FILTER (WHERE c.kind IN ('count', 'arrive')), 0)::float8 AS missing,
  coalesce(sum(greatest((i->>'expected')::numeric - (i->>'counted')::numeric, 0)) FILTER (WHERE c.kind = 'in'), 0)::float8 AS short`;
const SHORT = `EXISTS (SELECT 1 FROM jsonb_array_elements(c.lines) i WHERE (i->>'counted')::numeric < (i->>'expected')::numeric)`;

@Injectable()
export class WatchService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly runs: RunsService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly analytics: AnalyticsService,
  ) {}

  // ============================================================ one process

  async of(user: AuthUser, id: string, scope: BranchScope): Promise<Seen> {
    const run = await this.runs.get(user, id, scope);
    const T = user.tenantId, says: Said[] = [], now = Date.now();
    const [{ timezone }] = await this.db.query(`SELECT timezone FROM organisation_settings WHERE tenant_id = $1`, [T]);
    const today = todayIn(timezone);
    const past: { name: string; minutes: number; times: number }[] = await this.db.query(
      `SELECT s.name, percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM s.done_at - s.started_at) / 60)::float8 AS minutes, count(*)::int AS times
         FROM process_run_steps s JOIN process_runs r ON r.id = s.run_id
        WHERE r.tenant_id = $1 AND r.process_id = $2 AND r.id <> $3 AND r.status <> 'cancelled' AND s.status = 'done' AND s.done_at > s.started_at GROUP BY s.name HAVING count(*) >= ${ENOUGH}`, [T, run.process.id, id]);
    const steps = run.steps.map((s) => { const p = past.find((x) => x.name === s.name); return { ...s, usual: p ? p.minutes : s.minutes, times: p?.times ?? 0 }; });

    // When it should be finished: what is left of the step it is at, and the usual time of those that follow.
    let finish: Seen['finish'] = null;
    const open = steps.filter((s) => s.status !== 'done' && s.status !== 'skipped');
    if (run.status === 'running' && open.length) {
      const unknown = open.filter((s) => s.usual === null).map((s) => s.name);
      const left = open.reduce((n, s) => n + Math.max(0, (s.usual ?? 0) - (s.startedAt ? (now - +s.startedAt) / MINUTE : 0)), 0);
      finish = { at: unknown.length ? null : new Date(now + left * MINUTE), unknown, past: Math.min(...open.map((s) => s.times)) };
      const ends = finish.at && todayIn(timezone, finish.at);
      if (run.dueOn && run.dueOn < today) says.push({ key: 'late', tone: 'bad', text: `It should have been finished on ${day(run.dueOn)}.`, why: `${plural(open.length, 'step')} still to go.` });
      else if (run.dueOn && ends && ends > run.dueOn) says.push({ key: 'late', tone: 'warn', text: `It will probably finish on ${day(ends)}, ${plural(daysBetween(run.dueOn, ends), 'day')} late.`, why: `The steps still to go usually take ${long(left)}, and it should be finished by ${day(run.dueOn)}.` });
    }
    for (const s of run.status === 'running' ? steps.filter((x) => (x.status === 'active' || x.status === 'checking') && x.startedAt) : []) {
      const took = (now - +s.startedAt!) / MINUTE;
      if (s.usual && took > s.usual * 1.5 && took - s.usual > 60) says.push({ key: `slow:${s.id}`, tone: 'warn', text: `"${s.name}" takes longer than usual.`, why: `${long(took)} so far. It ${s.times ? `usually takes ${long(s.usual)}, going by the last ${s.times}` : `should take ${long(s.usual)}, as the template says`}.` });
    }
    const waits = run.status === 'running' ? (run.counting?.sheets ?? []).filter((c) => c.status === 'counted' && c.countedAt && now - +c.countedAt > 2 * 60 * MINUTE) : [];
    if (waits.length) says.push({ key: 'approve', tone: 'warn', text: waits.length === 1 ? `The count at "${waits[0].step}" waits for approval.` : `${waits.length} counts wait for approval.`, why: `Counted ${long(Math.max(...waits.map((c) => (now - +c.countedAt!) / MINUTE)))} ago. Until somebody else agrees, stock doesn't change and the next step can't start.` });

    // From here on it is about amounts, which whoever still counts these goods isn't told.
    const flow = run.counting?.flow;
    let loss: Seen['loss'] = null, next: Seen['next'] = null;
    if (flow && run.status !== 'planned' && run.status !== 'cancelled') {
      const [came, missing] = [flow.reduce((n, f) => n + f.came + f.joined, 0), flow.reduce((n, f) => n + f.missing, 0)];
      const [p] = await this.db.query(
        `SELECT count(DISTINCT r.id)::int AS past, ${GOODS} FROM process_runs r JOIN process_counts c ON c.run_id = r.id AND c.status = 'approved' CROSS JOIN LATERAL jsonb_array_elements(c.lines) i
          WHERE r.tenant_id = $1 AND r.process_id = $2 AND r.id <> $3 AND r.status = 'done'`, [T, run.process.id, id]);
      const usual = p.past >= ENOUGH && p.came > 0 ? p.missing / p.came : null;
      if (came > 0) {
        loss = { came, missing, share: missing / came, usual, past: p.past };
        if (missing > 0 && usual !== null && loss.share > usual * 1.5 && loss.share - usual > 0.002) says.push({ key: 'loss', tone: 'bad', text: `More is missing than usual: ${pct(loss.share)} of what came in.`, why: `In the last ${p.past} of these it was ${pct(usual)}.` });
        else if (missing > 0 && usual === null) says.push({ key: 'loss', tone: 'warn', text: `${pct(loss.share)} of what came in is missing.`, why: `${num(missing)} of ${num(came)}. There are not enough earlier ones yet to say if that is usual.` });
      }
      if (run.status === 'running') {
        const often: { name: string; n: number; short: number }[] = await this.db.query(
          `SELECT s.name, count(*)::int AS n, count(*) FILTER (WHERE ${SHORT})::int AS short FROM process_counts c JOIN process_run_steps s ON s.id = c.step_id JOIN process_runs r ON r.id = c.run_id
            WHERE r.tenant_id = $1 AND r.process_id = $2 AND r.id <> $3 AND r.status = 'done' AND c.status = 'approved' AND c.kind IN ('in', 'count', 'arrive') GROUP BY s.name HAVING count(*) >= ${ENOUGH} ORDER BY 3 DESC`, [T, run.process.id, id]);
        const w = often.find((o) => o.short >= 2 && o.short / o.n >= 0.4 && open.some((s) => s.name === o.name));
        if (w) says.push({ key: 'watch', tone: 'warn', text: `Goods are often short at "${w.name}". Look closely there.`, why: `${w.short} of the last ${w.n} counts at that step found less than there should be. This does not say where the goods went.` });
      }
      const held = await this.access.getAccess(T, user.userId), sees = held.get('inventory.view');
      if (run.counting!.comesFrom !== 'stock' && (sees === 'all' || sees?.includes(run.branchId))) {
        next = await this.next(T, run.branchId, run.process.id, flow, today, steps);
        for (const n of next) if (n.startBy) says.push({
          key: `next:${n.productId}`, tone: n.startBy <= today ? 'warn' : 'info',
          text: n.startBy <= today ? `Start the next batch of ${n.name} now.` : `Start the next batch of ${n.name} by ${day(n.startBy)}.`,
          why: `${num(n.free)} ${n.unit} in stock${n.coming ? ` and ${num(n.coming)} on the way` : ''}, and about ${num(n.perWeek!)} go out a week, so it lasts until ${day(n.runsOutOn!)}. Goods usually come in ${n.takesDays! < 1 ? 'the same day' : `after ${plural(Math.ceil(n.takesDays!), 'day')}`}, and ${SPARE} days are kept spare. About ${num(n.quantity!)} ${n.unit} would last ${n.lastsDays} days.`,
        });
      }
    }
    const order = { bad: 0, warn: 1, info: 2, good: 3 };
    return { finish, steps: steps.map((s) => ({ id: s.id, usual: s.usual, times: s.times })), loss, next, says: says.sort((a, b) => order[a.tone] - order[b.tone]) };
  }

  /** When each product runs out in this branch, and so when the next process should be opened. */
  private async next(T: string, branch: string, processId: string, goods: { productId: string; name: string; unit: string }[], today: string, steps: { goods: string | null; usual: number | null }[]): Promise<NextBatch[]> {
    const ids = goods.map((g) => g.productId);
    if (!ids.length) return [];
    const [free, went, coming, [took], ins] = await Promise.all([
      this.runs.plans.free(T, branch, ids),
      this.db.query(`SELECT product_id AS id, (sum(-quantity) / 4.0)::float8 AS week FROM day_totals WHERE tenant_id = $1 AND branch_id = $2 AND product_id = ANY($3::uuid[]) AND kind IN ('stock.issue', 'stock.consumption') AND day >= $4::date - 28 AND day < $4::date
                      GROUP BY 1 HAVING count(DISTINCT day) >= ${ENOUGH} AND sum(-quantity) > 0`, [T, branch, ids, today]),
      this.db.query(`SELECT g->>'productId' AS id, sum((g->>'planned')::numeric)::float8 AS n FROM process_runs r CROSS JOIN LATERAL jsonb_array_elements(r.goods) g WHERE r.tenant_id = $1 AND r.branch_id = $2 AND r.has_goods AND r.status IN ('planned', 'running') AND r.comes_from <> 'stock'
                        AND g->>'productId' = ANY($3::text[]) AND NOT EXISTS (SELECT 1 FROM process_counts c WHERE c.run_id = r.id AND c.kind = 'in' AND c.status = 'approved') GROUP BY 1`, [T, branch, ids]),
      // From opening it until its goods are in stock.
      this.db.query(`SELECT count(*)::int AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM x.came - x.begun_at) / 86400)::float8 AS days FROM (SELECT r.begun_at, min(c.approved_at) AS came FROM process_runs r JOIN process_counts c ON c.run_id = r.id AND c.kind = 'in' AND c.status = 'approved'
                        WHERE r.tenant_id = $1 AND r.process_id = $2 AND r.begun_at IS NOT NULL GROUP BY r.id) x WHERE x.came >= x.begun_at`, [T, processId]),
      this.db.query(`SELECT i->>'productId' AS id, count(DISTINCT c.approved_at::date)::int AS n, (max(c.approved_at::date) - min(c.approved_at::date))::int AS days FROM process_counts c CROSS JOIN LATERAL jsonb_array_elements(c.lines) i
                      WHERE c.tenant_id = $1 AND c.branch_id = $2 AND c.kind = 'in' AND c.status = 'approved' AND i->>'productId' = ANY($3::text[]) GROUP BY 1`, [T, branch, ids]),
    ]);
    const upToIn = steps.slice(0, steps.findIndex((s) => s.goods === 'in') + 1);
    const takes: number | null = took.n >= ENOUGH ? took.days : upToIn.length && upToIn.every((s) => s.usual !== null) ? upToIn.reduce((n, s) => n + s.usual!, 0) / DAY : null;
    return goods.map((g) => {
      const at = { free: free.get(g.productId) ?? 0, coming: coming.find((x: any) => x.id === g.productId)?.n ?? 0 };
      const perWeek: number | null = went.find((x: any) => x.id === g.productId)?.week ?? null;
      const none = { ...g, ...at, perWeek, runsOutOn: null, takesDays: takes, startBy: null, quantity: null, lastsDays: null };
      if (!perWeek) return none;
      const days = Math.floor(((at.free + at.coming) / perWeek) * 7);
      if (days > 365) return none;
      const runsOutOn = addDays(today, days);
      if (takes === null) return { ...none, runsOutOn };
      // As often as it came before; without that, four weeks' worth.
      const came = ins.find((x: any) => x.id === g.productId);
      const lastsDays = came?.n >= ENOUGH ? Math.min(60, Math.max(7, Math.round(came.days / (came.n - 1)))) : 28;
      return { ...none, runsOutOn, startBy: addDays(runsOutOn, -Math.ceil(takes) - SPARE), quantity: Math.ceil((perWeek / 7) * lastsDays), lastsDays };
    }).map(({ productId, name, unit, ...rest }) => ({ productId, name, unit, ...rest }));
  }

  // ============================================================ all of them, for Analytics

  /** `within`: at most these branches, for a file somebody may only save of some. */
  async figures(user: AuthUser, q: AnalyticsQuery, within: BranchScope = 'all') {
    if (!(await this.settings.isModuleEnabled(user.tenantId, 'plans'))) throw ProcessErrors.notFound();
    const held = await this.access.getAccess(user.tenantId, user.userId);
    // Only branches where this person may see both analytics and processes.
    const scope = [held.get('analytics.view') ?? [], held.get('processes.view') ?? [], within].reduce<BranchScope>((a, b) => (a === 'all' ? b : b === 'all' ? a : a.filter((x) => b.includes(x))), 'all');
    return this.summary(await this.analytics.context(user.tenantId, scope, q), held.has('analytics.stock'));
  }

  async summary(c: Context, amounts: boolean) {
    const [now, before, templates, steps, places] = await Promise.all([this.totals(c, c.period, amounts), c.comparable ? this.totals(c, c.before, amounts) : null, this.templates(c, amounts), this.slowest(c), this.places(c, amounts)]);
    return { period: c.period, against: c.before, comparable: c.comparable, amounts, now, before, templates, steps, places };
  }

  /** $1 business, $2 and $3 the days, $4 its timezone, $5 the branches. Closed ones only: until then somebody may still be counting blind. */
  private args = (c: Context, w: { from: string; to: string }) => [c.tenantId, w.from, w.to, c.timezone, c.branches];
  private closed = `r.tenant_id = $1 AND r.status = 'done' AND (r.finished_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date AND ($5::uuid[] IS NULL OR r.branch_id = ANY($5))`;
  private DAYS = `percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.finished_at - coalesce(r.begun_at, r.created_at)) / 86400)::float8`;
  private share = <R extends { came: number; missing: number }>(r: R) => ({ ...r, share: r.came > 0 ? r.missing / r.came : null });

  private async totals(c: Context, w: { from: string; to: string }, amounts: boolean): Promise<ProcessFigures> {
    const args = this.args(c, w);
    const [[r], [k], [g]] = await Promise.all([
      this.db.query(`SELECT count(*)::int AS closed, ${this.DAYS} AS days FROM process_runs r WHERE ${this.closed}`, args),
      this.db.query(`SELECT count(*)::int AS counts, count(*) FILTER (WHERE jsonb_array_length(c.rounds) > 0)::int AS recounted, percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM c.approved_at - c.counted_at) / 3600)::float8 AS "approveHours"
                       FROM process_runs r JOIN process_counts c ON c.run_id = r.id AND c.status = 'approved' WHERE ${this.closed}`, args),
      amounts ? this.db.query(`SELECT ${GOODS} FROM process_runs r JOIN process_counts c ON c.run_id = r.id AND c.status = 'approved' CROSS JOIN LATERAL jsonb_array_elements(c.lines) i WHERE ${this.closed}`, args) : [null],
    ]);
    return { ...r, ...k, ...(g && this.share(g)) };
  }

  private async templates(c: Context, amounts: boolean): Promise<{ id: string; name: string; closed: number; days: number | null; came?: number; missing?: number; short?: number; share?: number | null }[]> {
    const args = this.args(c, c.period);
    const [rows, goods] = await Promise.all([
      this.db.query(`SELECT p.id, p.name, count(*)::int AS closed, ${this.DAYS} AS days FROM process_runs r JOIN processes p ON p.id = r.process_id WHERE ${this.closed} GROUP BY p.id ORDER BY 3 DESC, 2 LIMIT 50`, args),
      amounts ? this.db.query(`SELECT r.process_id AS id, ${GOODS} FROM process_runs r JOIN process_counts c ON c.run_id = r.id AND c.status = 'approved' CROSS JOIN LATERAL jsonb_array_elements(c.lines) i WHERE ${this.closed} GROUP BY 1`, args) : [],
    ]);
    return rows.map((r: any) => { const { id: _, ...g } = goods.find((x: any) => x.id === r.id) ?? { id: '', came: 0, missing: 0, short: 0 }; return { ...r, ...(amounts && this.share(g)) }; });
  }

  /** Where the time goes: steps by how long they usually took. */
  private slowest(c: Context): Promise<{ process: string; processId: string; step: string; times: number; minutes: number; planned: number | null }[]> {
    return this.db.query(
      `SELECT p.name AS process, p.id AS "processId", s.name AS step, count(*)::int AS times, percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM s.done_at - s.started_at) / 60)::float8 AS minutes, max(s.minutes) AS planned
         FROM process_runs r JOIN processes p ON p.id = r.process_id JOIN process_run_steps s ON s.run_id = r.id WHERE ${this.closed} AND s.status = 'done' AND s.done_at > s.started_at
        GROUP BY p.id, s.name HAVING count(*) >= ${ENOUGH} ORDER BY minutes DESC LIMIT 10`, this.args(c, c.period));
  }

  /** Which warehouses come up short. Goods coming in are left out: they were short before they got there. */
  private async places(c: Context, amounts: boolean): Promise<{ id: string; name: string; counts: number; short: number; missing: number }[] | null> {
    if (!amounts) return null;
    return this.db.query(
      `SELECT l.id, l.name, count(*)::int AS counts, count(*) FILTER (WHERE ${SHORT})::int AS short, sum((SELECT coalesce(sum(greatest((i->>'expected')::numeric - (i->>'counted')::numeric, 0)), 0) FROM jsonb_array_elements(c.lines) i))::float8 AS missing
         FROM process_runs r JOIN process_counts c ON c.run_id = r.id AND c.status = 'approved' AND c.kind IN ('count', 'arrive') JOIN locations l ON l.id = c.location_id AND l.tenant_id = $1 WHERE ${this.closed} GROUP BY l.id ORDER BY missing DESC, short DESC, l.name LIMIT 30`, this.args(c, c.period));
  }
}
