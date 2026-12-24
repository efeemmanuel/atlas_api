/**
 * What stands out in a period, by fixed rules: the same figures always give the same sentences. Each says what happened, why Atlas says so, and where to look.
 * A rule stays silent when there is too little to go by. It never says who is to blame, only what was recorded and where.
 */
import { Injectable } from '@nestjs/common';
import { AnalyticsService, Context, FEW_TRIPS, Figures } from './analytics.service';
import { maySee, MeasureKey } from './measures';
import { AccessMap } from './rights';

export type Tab = 'money' | 'sales' | 'stock' | 'fleet' | 'roads' | 'ahead';
export interface Insight { key: string; tone: 'good' | 'warn' | 'bad' | 'info'; text: string; why: string; tab: Tab }

/** A smaller change than this is an ordinary week. */
const CHANGE = 0.15;
const FEW_ORDERS = 5;
const SHOWN = 8;
const ORDER = { bad: 0, warn: 1, good: 2, info: 3 };

@Injectable()
export class InsightsService {
  constructor(private readonly figures: AnalyticsService) {}

  async of(access: AccessMap, c: Context, now: Figures, before: Figures): Promise<Insight[]> {
    const was: Figures = c.comparable ? before : {};
    const out: Insight[] = [];
    const say = (key: string, tone: Insight['tone'], tab: Tab, text: string, why: string) => out.push({ key, tone, tab, text, why });
    const cash = (n: number) => new Intl.NumberFormat('en-NG', { style: 'currency', currency: c.currency, maximumFractionDigits: 0 }).format(n);
    const pct = (n: number) => `${Math.round(Math.abs(n) * 100)}%`;
    const count = (n: number) => new Intl.NumberFormat('en-NG', { maximumFractionDigits: 1 }).format(n);
    /** Null when there was nothing before, or the change is an ordinary one. */
    const change = (k: MeasureKey) => { const a = now[k], b = was[k]; if (a === undefined || !b || b < 0) return null; const by = (a - b) / b; return Math.abs(by) >= CHANGE ? by : null; };
    const earlier = c.before.from.slice(0, 4) !== c.period.from.slice(0, 4) && c.before.from.slice(5) === c.period.from.slice(5) ? 'the same days last year' : 'the period before';

    // ---- sales: by invoices where the business makes them, else by orders
    const sold: MeasureKey = now.invoiced || was.invoiced ? 'invoiced' : now.orderValue !== undefined ? 'orderValue' : 'orders';
    const show = (n: number) => (sold === 'orders' ? `${count(n)} orders` : cash(n));
    const bySales = change(sold);
    if (bySales !== null && (now.orders ?? 0) + (was.orders ?? 0) >= FEW_ORDERS) {
      const up = bySales > 0, gap = now[sold]! - was[sold]!;
      const reasons = await Promise.all((['products', 'customers'] as const).map(async (d) => (sold === 'orders' && d === 'products' ? undefined : (await this.figures.movers(access, c, d, sold)).find((m) => (m.now - m.before > 0) === up))));
      const said = reasons.flatMap((m) => (m && Math.abs(m.now - m.before) >= Math.abs(gap) * 0.25 ? [`${m.name} went from ${show(m.before)} to ${show(m.now)}`] : []));
      say('sales', up ? 'good' : 'bad', 'sales', `Sales are ${up ? 'up' : 'down'} ${pct(bySales)}, to ${show(now[sold]!)}.`, `${said.length ? `Most of it: ${said.join('; ')}. ` : ''}It was ${show(was[sold]!)} in ${earlier}.`);
    }
    if (c.comparable && maySee(access, 'orders')) {
      // Regular ones only: three orders before, none now, in a period long enough to expect one.
      const gone = (await this.figures.movers(access, c, 'customers', 'orders')).filter((m) => m.before >= 3 && m.now === 0);
      if (gone.length) say('quiet', 'warn', 'sales', gone.length === 1 ? `${gone[0].name} stopped ordering.` : `${gone.length} regular customers stopped ordering.`, `${gone.slice(0, 3).map((m) => `${m.name} ordered ${m.before} times`).join(', ')} in ${earlier}, and not once now.`);
    }

    // ---- profit
    const margin = (f: Figures) => (f.profit !== undefined && f.invoiced && f.invoiced - (f.unknownCost ?? 0) > 0 ? f.profit / (f.invoiced - (f.unknownCost ?? 0)) : null);
    const m = margin(now), mw = margin(was);
    if (m !== null && mw !== null && Math.abs(m - mw) >= 0.03) say('margin', m > mw ? 'good' : 'bad', 'money', `You keep ${Math.round(m * 100)}% of what you sell, it was ${Math.round(mw * 100)}%.`, 'What was charged, less what those goods cost. A higher cost price or a lower selling price changes this.');
    if (maySee(access, 'profit')) {
      const lossy = (await this.figures.rank(access, c, { of: 'products', sort: 'profit', limit: 200 })).data.filter((r) => Number(r.profit) < 0);
      if (lossy.length) { const worst = lossy[lossy.length - 1]; say('below-cost', 'bad', 'money', lossy.length === 1 ? `${worst.name} was sold for less than it cost.` : `${lossy.length} products were sold for less than they cost.`, `${worst.name} lost ${cash(-Number(worst.profit))}. Look at its price or its cost price.`); }
    }
    if (now.invoiced && now.paid !== undefined && now.paid < now.invoiced * 0.7) say('owed', 'warn', 'money', `${cash(now.invoiced - now.paid)} more was charged than was paid.`, `You charged ${cash(now.invoiced)} and received ${cash(now.paid)} in this period.`);

    // ---- goods lost
    // In money where costs are known; with goods of unknown cost in it, the money would say too little, so units.
    const inMoney = now.missingValue !== undefined && !now.unvalued && !was.unvalued;
    const lost = inMoney ? now.missingValue! : 0, lostBefore = was.missingValue ?? 0;
    if ((now.missing ?? 0) > 0) {
      const places = await this.figures.rank(access, c, { of: 'warehouses', sort: lost ? 'missingValue' : 'missing', limit: 1 });
      const reasons = await this.figures.rank(access, c, { of: 'reasons', sort: lost ? 'missingValue' : 'missing', limit: 1 });
      const total = lost ? lost : now.missing!;
      const share = (r: { data: Record<string, unknown>[]; by: string | null }) => (r.data[0] && r.by ? Number(r.data[0][r.by]) / total : 0);
      const where = share(places) >= 0.4 ? `${pct(share(places))} of ${lost ? 'it' : 'them'} at ${places.data[0].name}. ` : '';
      const why = share(reasons) >= 0.4 ? `Written down mostly as "${reasons.data[0].name}". ` : '';
      const worse = c.comparable && (lost ? lost > lostBefore * (1 + CHANGE) : now.missing! > (was.missing ?? 0) * (1 + CHANGE));
      say('missing', worse ? 'bad' : 'warn', 'stock', lost ? `Goods worth ${cash(lost)} are missing.` : `${count(now.missing!)} units are missing.`, `${where}${why}${c.comparable ? `It was ${lost ? cash(lostBefore) : count(was.missing ?? 0)} in ${earlier}.` : ''}`.trim());
    }
    if (now.extraMaterials !== undefined && now.goodsCost !== undefined && now.extraMaterials > 0 && change('extraMaterials') !== null) say('materials', 'warn', 'stock', `Production used ${cash(now.extraMaterials)} more material than the recipes say.`, `It was ${cash(was.extraMaterials ?? 0)} in ${earlier}. Waste, a recipe that is wrong, or material that went elsewhere.`);
    if ((now.counts ?? 0) >= FEW_TRIPS && now.countsDiffered! / now.counts! >= 0.2) say('counts', 'warn', 'stock', `Two people counted differently in ${pct(now.countsDiffered! / now.counts!)} of the handovers.`, `${count(now.countsDiffered!)} of ${count(now.counts!)} had to be counted again.`);

    // ---- deliveries
    const lateRate = (f: Figures) => ((f.delivered ?? 0) >= FEW_TRIPS * 2 ? f.late! / f.delivered! : null);
    const l = lateRate(now), lw = lateRate(was);
    if (l !== null && ((lw !== null && Math.abs(l - lw) >= 0.05) || (lw === null && l >= 0.2))) {
      const slowest = l > (lw ?? 0) ? (await this.figures.trips(access, c, 'areas')).filter((a) => a.trips >= FEW_TRIPS && a.late > 0).sort((a, b) => b.late / b.trips - a.late / a.trips)[0] : undefined;
      say('late', l > (lw ?? 0) ? 'bad' : 'good', slowest ? 'roads' : 'fleet', `${pct(l)} of the deliveries came late${lw === null ? '' : `, it was ${pct(lw)}`}.`, slowest ? `${slowest.name} was the hardest: ${slowest.late} of ${slowest.trips} late.` : `${count(now.late!)} of ${count(now.delivered!)} deliveries.`);
    }
    const each = (f: Figures) => (f.deliveryCosts && (f.delivered ?? 0) >= FEW_TRIPS ? f.deliveryCosts / f.delivered! : null);
    const e = each(now), ew = each(was);
    if (e !== null && ew !== null && Math.abs(e - ew) / ew >= CHANGE) say('per-delivery', e > ew ? 'bad' : 'good', 'fleet', `A delivery costs ${cash(e)}, it was ${cash(ew)}.`, `${cash(now.deliveryCosts!)} for ${count(now.delivered!)} deliveries.`);
    if (access.has('analytics.deliveries')) {
      // Worth saying only where the hour makes a real difference.
      const a = (await this.figures.trips(access, c, 'areas')).filter((x) => x.bestHour !== null && x.bestHour !== x.worstHour && x.worstMinutes! >= x.bestMinutes! * 1.3 && x.worstMinutes! - x.bestMinutes! >= 15).sort((x, y) => (y.worstMinutes! - y.bestMinutes!) * y.trips - (x.worstMinutes! - x.bestMinutes!) * x.trips)[0];
      if (a) say('hour', 'info', 'roads', `Leave for ${a.name} at about ${a.bestHour}:00, not ${a.worstHour}:00.`, `It usually took ${a.bestMinutes} minutes then, and ${a.worstMinutes} minutes at ${a.worstHour}:00.`);
    }

    // ---- what runs out
    const out_ = (await this.figures.runsOut(access, c))?.filter((r) => r.days <= 7) ?? [];
    if (out_.length) say('runs-out', out_[0].days <= 2 ? 'bad' : 'warn', 'ahead', out_.length === 1 ? `${out_[0].name} runs out ${out_[0].days < 1 ? 'today' : `in about ${out_[0].days} ${out_[0].days === 1 ? 'day' : 'days'}`}.` : `${out_.length} products run out within a week.`, `${out_.slice(0, 3).map((r) => `${r.name}: ${count(r.free)} ${r.unit} free, ${count(r.perWeek)} leave each week`).join('; ')}.`);

    return out.sort((a, b) => ORDER[a.tone] - ORDER[b.tone]).slice(0, SHOWN);
  }
}
