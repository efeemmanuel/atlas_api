/**
 * What Ask Atlas can look up. Each one is an ordinary Atlas figure, worked out with the asker's own rights and branches, and comes back as a small table
 * of words. The person sees the same table the AI is given, so an answer can always be checked. Nothing here changes anything.
 * No phone numbers, emails or addresses are ever in a table: what is in it goes to the business's own AI account.
 */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService, BranchScope } from '../access/access.service';
import { findPermission } from '../access/permissions.catalog';
import { Candidate, match } from './matcher';
import { AnalyticsService, Context, Dimension, Figures, Unit } from '../analytics/analytics.service';
import { InsightsService } from '../analytics/insights.service';
import { MeasureKey, MEASURE_KEYS, maySee } from '../analytics/measures';
import { AccessMap, withFeatures } from '../analytics/rights';
import { daysBetween } from '../billing/days';
import { CashService } from '../cash/cash.service';
import { HiresService } from '../hires/hires.service';
import { PassengersService } from '../passengers/passengers.service';
import { InvoicesService } from '../invoices/invoices.service';
import { MatchingService } from '../matching/matching.service';
import { WatchService } from '../processes/watch.service';
import { SettingsService } from '../settings/settings.service';

export interface Found { name: string; title: string; period?: string; headers: string[]; rows: string[][]; note?: string; href?: string }
export type Args = Record<string, unknown>;
export interface Asker { user: AuthUser; access: Map<string, BranchScope>; held: AccessMap; modules: Set<string>; branchId?: string; c: Context }

const MONEY: MeasureKey[] = ['orderValue', 'discounts', 'invoiced', 'paid', 'goodsCost', 'unknownCost', 'profit', 'orderProfit', 'deliveryCosts', 'deliveryIncome', 'deliveryProfit', 'service', 'hireCharged', 'hirePaid', 'ticketMoney', 'cashCollected', 'cashForClients', 'cashShort', 'missingValue', 'damagedValue', 'foundValue', 'extraMaterials'];
export const SAY: Record<MeasureKey, string> = {
  orders: 'Orders', cancelled: 'Cancelled orders', units: 'Units sold', orderValue: 'Order value', discounts: 'Discounts', invoiced: 'Charged to customers', paid: 'Paid by customers', goodsCost: 'Cost of the goods sold', unknownCost: 'Charged for goods without a cost price',
  profit: 'Profit on goods', orderProfit: 'Profit on orders', delivered: 'Deliveries', late: 'Late deliveries', failed: 'Failed deliveries', deliveryCosts: 'Delivery costs', deliveryIncome: 'Charged for deliveries', deliveryProfit: 'Profit on deliveries', fuel: 'Litres of fuel', waitingHours: 'Hours waiting at customers', service: 'Vehicle service', made: 'Units made', bought: 'Units received', missing: 'Units missing', damaged: 'Units damaged', found: 'Units found',
  hireCharged: 'Asked for vehicles given out', hirePaid: 'Paid for vehicles given out', ticketMoney: 'Ticket money, less what went back', passengers: 'Passengers who travelled', emptySeats: 'Seats that left empty', cashCollected: 'Cash collected at the door', cashForClients: 'Of that cash, for clients', cashShort: 'Cash missing when counted',
  missingValue: 'Missing goods in money', damagedValue: 'Damaged goods in money', foundValue: 'Found goods in money', unvalued: 'Lost units without a cost price', extraMaterials: 'Material used above the recipe',
};
const RANKS: Record<Dimension, string> = { products: 'Products', customers: 'Customers', branches: 'Branches', warehouses: 'Warehouses', reasons: 'Reasons goods were lost' };
const ROWS = 12;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HOUR = (h: number | null) => (h === null ? '' : `${String(h).padStart(2, '0')}:00`);
const PERIOD = `"from","to": "YYYY-MM-DD"`;

interface Lookup { needs: (a: Asker) => boolean; help: (a: Asker) => string; run: (a: Asker, args: Args) => Promise<Found> }

@Injectable()
export class LookupsService {
  constructor(
    private readonly db: DataSource,
    private readonly rights: AccessService,
    private readonly settings: SettingsService,
    private readonly analytics: AnalyticsService,
    private readonly insights: InsightsService,
    private readonly invoices: InvoicesService,
    private readonly matching: MatchingService,
    private readonly watch: WatchService,
    private readonly cash: CashService,
    private readonly hires: HiresService,
    private readonly bus: PassengersService,
  ) {}

  async asker(user: AuthUser, branchId?: string): Promise<Asker> {
    const [access, modules] = await Promise.all([this.rights.getAccess(user.tenantId, user.userId), this.settings.enabledModules(user.tenantId)]);
    // A part the business has switched off is not looked up either.
    const held: AccessMap = withFeatures(access, modules, (k) => findPermission(k)?.module);
    const c = await this.analytics.context(user.tenantId, access.get('analytics.view') ?? [], { branchId });
    return { user, access, held, modules, branchId, c };
  }

  names = (a: Asker) => Object.keys(this.all).filter((n) => this.all[n].needs(a));
  /** What the AI is told it may ask for: only what this person may see. */
  help = (a: Asker) => this.names(a).map((n) => `- {"name":"${n}"} ${this.all[n].help(a)}`).join('\n');

  async run(a: Asker, name: string, args: Args = {}): Promise<Found> {
    const l = Object.hasOwn(this.all, name) ? this.all[name] : undefined;
    if (!l || !l.needs(a)) return { name: String(name).slice(0, 40), title: 'Not available', headers: [], rows: [], note: 'This person may not see that, or Atlas has no such figure.' };
    const f = await l.run(a, args);
    return { ...f, rows: f.rows.slice(0, 40), ...(!f.rows.length && !f.note && { note: 'Nothing found.' }) };
  }

  // ================================================================ each one

  private readonly all: Record<string, Lookup> = {
    figures: {
      needs: (a) => a.held.has('analytics.view') && this.measures(a).length > 0,
      help: (a) => `Totals for a period next to the period before. ${PERIOD}, "against": "before"|"year" (same days last year), "by": "day"|"week"|"month"|"quarter" (only for a list over time), "measures": some of [${this.measures(a).join(', ')}], optional "product", "customer", "branch" by name.`,
      run: async (a, args) => {
        const c = await this.period(a, args), who = await this.about(a, args);
        if ('problem' in who) return who.problem;
        const wanted = Array.isArray(args.measures) ? this.measures(a).filter((k) => (args.measures as unknown[]).includes(k)) : [];
        const about = who.product || who.partner;
        const keys = (wanted.length ? wanted : this.measures(a)).slice(0, 26);
        const where = { branches: who.branches ?? c.branches, product: who.product?.id, partner: who.partner?.id };
        const title = `Figures${who.names ? ` for ${who.names}` : ''}`;
        const by = ['day', 'week', 'month', 'quarter'].includes(String(args.by)) ? (args.by as Unit) : null;
        if (by) {
          const some = keys.slice(0, 5), rows = await this.analytics.series(a.user.tenantId, some, { ...c.period, ...where }, by);
          return { name: 'figures', title: `${title}, per ${by}`, period: this.span(c), headers: ['From', ...some.map((k) => SAY[k])], rows: rows.slice(-40).map((r) => [this.day(r.date), ...some.map((k) => this.say(a, k, r[k]!))]), href: '/analytics' };
        }
        const [now, was] = await Promise.all([this.analytics.sum(a.user.tenantId, keys, { ...c.period, ...where }), c.comparable ? this.analytics.sum(a.user.tenantId, keys, { ...c.before, ...where }) : null]);
        const rows = keys.filter((k) => wanted.includes(k) || now[k] || was?.[k]).map((k) => [SAY[k], this.say(a, k, now[k]!), ...(was ? [this.say(a, k, was[k]!), this.change(now[k]!, was[k]!)] : [])]);
        if (!about) rows.push(...this.shares(a, now, was));
        return { name: 'figures', title, period: this.span(c), headers: ['Figure', 'This period', ...(was ? [`Before (${this.span({ period: c.before })})`, 'Change'] : [])], rows, href: '/analytics', ...(!was && { note: 'There are no records for the whole period before, so nothing is compared.' }) };
      },
    },
    rank: {
      needs: (a) => a.held.has('analytics.view') && this.analytics.dimensions(a.held).length > 0,
      help: (a) => `Side by side, the biggest first. "of": one of [${this.analytics.dimensions(a.held).join(', ')}], "sort": one measure, ${PERIOD}, "limit" up to ${ROWS}.`,
      run: async (a, args) => {
        const of = this.analytics.dimensions(a.held).find((d) => d === args.of) ?? this.analytics.dimensions(a.held)[0];
        const c = await this.period(a, args);
        const r = await this.analytics.rank(a.held, c, { of, sort: MEASURE_KEYS.find((k) => k === (args.sort === 'profit' && !maySee(a.held, 'profit') ? 'orderProfit' : args.sort)), limit: Math.min(Math.max(1, Number(args.limit) || 10), ROWS) });
        const also = r.columns.filter((k) => k !== r.by && r.data.some((x) => x[k])).slice(0, 4);
        return {
          name: 'rank', title: `${RANKS[of]}${r.by ? ` by ${SAY[r.by].toLowerCase()}` : ''}`, period: this.span(c), href: '/analytics?tab=sales',
          headers: ['Name', ...(r.by ? [SAY[r.by], ...(c.comparable ? ['Before'] : [])] : []), ...also.map((k) => SAY[k])],
          rows: r.by ? r.data.filter((x) => x[r.by!]).map((x) => [x.name, this.say(a, r.by!, x[r.by!] as number), ...(c.comparable ? [this.say(a, r.by!, x.before ?? 0)] : []), ...also.map((k) => this.say(a, k, x[k] as number))]) : [],
        };
      },
    },
    processes: {
      needs: (a) => a.held.has('analytics.view') && a.held.has('processes.view') && a.modules.has('plans'),
      help: () => `Closed processes (goods in, counted, moved, sent out): how many, how many days they take, what went missing, per template and for the slowest steps. ${PERIOD}. "of": "templates"|"steps"|"warehouses".`,
      run: async (a, args) => {
        const c = await this.period(a, args), p = a.access.get('processes.view') ?? [], branches = p === 'all' ? c.branches : c.branches ? c.branches.filter((b) => p.includes(b)) : p;
        const f = await this.watch.summary({ ...c, branches }, a.held.has('analytics.stock'));
        const days = (n: number | null) => (n === null ? '' : `${this.num(Math.round(n * 10) / 10)} days`), share = (n?: number | null) => (n == null ? '' : `${Math.round(n * 1000) / 10}%`);
        const base = { name: 'processes', period: this.span(c), href: '/analytics?tab=processes' };
        if (args.of === 'steps') return { ...base, title: 'The slowest steps of processes', headers: ['Process', 'Step', 'Usually takes', 'Times'], rows: f.steps.map((s) => [s.process, s.step, `${this.num(Math.round(s.minutes / 6) / 10)} hours`, this.num(s.times)]) };
        if (args.of === 'warehouses' && f.places) return { ...base, title: 'Counts of processes by warehouse', headers: ['Warehouse', 'Counts', 'Came up short', 'Units missing'], rows: f.places.map((x) => [x.name, this.num(x.counts), this.num(x.short), this.num(x.missing)]) };
        return {
          ...base, title: 'Closed processes', headers: ['Template', 'Closed', 'Usually takes', ...(f.amounts ? ['Units in', 'Units missing', 'Share missing'] : [])],
          rows: [...f.templates.map((t) => [t.name, this.num(t.closed), days(t.days), ...(f.amounts ? [this.num(t.came!), this.num(t.missing!), share(t.share)] : [])]), ...(f.templates.length > 1 ? [['All together', this.num(f.now.closed), days(f.now.days), ...(f.amounts ? [this.num(f.now.came!), this.num(f.now.missing!), share(f.now.share)] : [])]] : [])].slice(0, 40),
        };
      },
    },
    stands_out: {
      needs: (a) => a.held.has('analytics.view'),
      help: () => `What is unusual: losses, sales, profit, late deliveries, stock running out. Each with its reason. ${PERIOD}. Good for "how are we doing" and "what should I look at".`,
      run: async (a, args) => {
        const c = await this.period(a, args);
        const f = await this.analytics.figures(a.held, c);
        const list = await this.insights.of(a.held, c, f.now, f.before);
        return { name: 'stands_out', title: 'What stands out', period: this.span(c), headers: ['What', 'Why Atlas says so'], rows: list.map((i) => [i.text, i.why]), href: '/analytics', ...(!list.length && { note: 'Nothing unusual in this period.' }) };
      },
    },
    missing_records: {
      needs: (a) => a.held.has('chain.view'),
      help: () => `The records behind missing goods, newest first: when, where, how many, the reason written, who recorded it and which driver. ${PERIOD}, optional "product" by name.`,
      run: async (a, args) => {
        const c = await this.period(a, args), who = await this.about(a, { product: args.product });
        if ('problem' in who) return who.problem;
        const r: any = await this.matching.records(a.user, { kind: 'missing', branchId: a.branchId, productId: who.product?.id, ...c.period, page: 1, limit: ROWS });
        return {
          name: 'missing_records', title: `Records of missing goods${who.names ? `: ${who.names}` : ''}`, period: this.span(c), headers: ['Day', 'Product', 'How many', 'Where', 'Reason written', 'Recorded by', 'Driver', 'Record'], href: '/goods-matching',
          rows: r.data.map((x: any) => [x.at ? this.day(new Date(x.at).toLocaleDateString('en-CA', { timeZone: a.c.timezone })) : '', x.product, `${this.num(x.quantity)} ${x.unitCode}`, x.location ?? '', x.reason ?? 'None', x.by ?? '', x.driver ?? '', x.docNumber ?? '']),
          note: `${this.num(r.total)} records in all. Whoever recorded a loss is not the one who caused it.`,
        };
      },
    },
    stock: {
      needs: (a) => a.held.has('inventory.view') && a.held.has('products.view'),
      help: () => `Stock now, per product and warehouse. Optional "product" by name.`,
      run: async (a, args) => {
        const who = await this.about(a, { product: args.product });
        if ('problem' in who) return who.problem;
        const rows: any[] = await this.db.query(
          `SELECT p.name, l.name AS place, sum(s.on_hand)::float8 AS stands, sum(s.reserved)::float8 AS promised, p.unit_code AS unit FROM stock_balances s JOIN products p ON p.id = s.product_id AND p.tenant_id = $1 JOIN locations l ON l.id = s.location_id AND l.tenant_id = $1
            WHERE s.tenant_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND ($3::uuid IS NULL OR s.product_id = $3) GROUP BY p.name, l.name, p.unit_code HAVING sum(s.on_hand) <> 0 ORDER BY stands DESC, p.name LIMIT 25`,
          [a.user.tenantId, this.within(a, 'inventory.view'), who.product?.id ?? null]);
        return { name: 'stock', title: `Stock now${who.names ? `: ${who.names}` : ''}`, headers: ['Product', 'Warehouse', 'There', 'Promised to orders', 'Free'], rows: rows.map((r) => [r.name, r.place, `${this.num(r.stands)} ${r.unit}`, this.num(r.promised), this.num(r.stands - r.promised)]), href: '/stock' };
      },
    },
    runs_out: {
      needs: (a) => a.held.has('analytics.stock') && a.held.has('inventory.view') && a.held.has('products.view'),
      help: () => 'Which stock runs out first, at the speed it left in the last four weeks.',
      run: async (a) => ({
        name: 'runs_out', title: 'Stock that runs out first', headers: ['Product', 'Free now', 'Leaves each week', 'Days left', 'Runs out'], href: '/analytics?tab=ahead',
        rows: ((await this.analytics.runsOut(a.held, a.c)) ?? []).slice(0, ROWS).map((r) => [r.name, `${this.num(r.free)} ${r.unit}`, this.num(Math.round(r.perWeek * 10) / 10), this.num(r.days), r.runsOutOn ? this.day(r.runsOutOn) : 'in over a year']),
      }),
    },
    ahead: {
      needs: (a) => a.held.has('analytics.view') && this.measures(a).length > 0,
      help: (a) => `A forecast per week from the business's own past. "measure": one of [${this.measures(a).join(', ')}], "weeks" 1 to 26, optional "product" by name.`,
      run: async (a, args) => {
        const who = await this.about(a, { product: args.product });
        if ('problem' in who) return who.problem;
        const of = this.measures(a).find((k) => k === args.measure) ?? this.measures(a).find((k) => k === 'orderValue') ?? this.measures(a)[0];
        const r = (await this.analytics.ahead(a.held, a.c, { of, productId: who.product?.id, weeks: Math.min(26, Math.max(1, Math.round(Number(args.weeks) || 8))) }))!;
        const title = `${SAY[of]} ahead${who.names ? `: ${who.names}` : ''}`, base = { name: 'ahead', title, href: '/analytics?tab=ahead' };
        if (!r.forecast.enough) return { ...base, headers: [], rows: [], note: `Not enough data yet: Atlas needs ${r.forecast.needed} whole weeks before it says anything about the future, and there are ${r.forecast.weeks}.` };
        const total = r.forecast.next.reduce((t, n) => t + n.value, 0), f = (n: number) => this.say(a, of, Math.round(n));
        return { ...base, headers: ['Week from', 'Expected', 'At least', 'At most'], rows: [...r.forecast.next.map((n) => [this.day(n.date), f(n.value), f(n.low), f(n.high)]), ['Together', f(total), '', '']], note: `Tried on past weeks, this was off by ${Math.round(r.forecast.offBy * 100)}% on average.` };
      },
    },
    trips: {
      needs: (a) => a.held.has('analytics.deliveries'),
      help: (a) => `How trips went. "of": one of [areas${a.held.has('drivers.view') ? ', drivers' : ''}${a.held.has('vehicles.view') ? ', vehicles' : ''}], ${PERIOD}. Areas also say the best and the slowest hour to leave.`,
      run: async (a, args) => {
        const of = args.of === 'drivers' || args.of === 'vehicles' ? args.of : 'areas', c = await this.period(a, args);
        const rows = (await this.analytics.trips(a.held, c, of)).slice(0, ROWS);
        const cost = rows.some((r) => r.deliveryCosts);
        return {
          name: 'trips', title: { areas: 'Areas you deliver to', drivers: 'Drivers by their trips', vehicles: 'Vehicles by their trips' }[of], period: this.span(c), href: `/analytics?tab=${of === 'areas' ? 'roads' : 'fleet'}`,
          headers: ['Name', 'Trips', 'On time', 'Late', 'Failed', 'Usual minutes', ...(of === 'areas' ? ['Best hour to leave', 'Minutes then', 'Slowest hour to leave', 'Minutes then'] : ['Km', 'Km an hour', ...(cost ? ['Costs'] : [])])],
          rows: rows.map((r) => [r.name, this.num(r.trips), this.num(r.onTime), this.num(r.late), this.num(r.failed), r.minutes === null ? '' : this.num(r.minutes),
            ...(of === 'areas' ? (r.bestHour === r.worstHour ? ['too few trips', '', '', ''] : [HOUR(r.bestHour), this.num(r.bestMinutes ?? 0), HOUR(r.worstHour), this.num(r.worstMinutes ?? 0)]) : [r.km === null ? '' : this.num(r.km), r.kmh === null ? '' : this.num(Math.round(r.kmh)), ...(cost ? [this.money(a, r.deliveryCosts ?? 0)] : [])])]),
        };
      },
    },
    on_the_road: {
      needs: (a) => a.held.has('shipments.view'),
      help: () => 'Deliveries that are not finished, right now: which are late, where they go, and who drives.',
      run: async (a) => {
        const rows: any[] = await this.db.query(
          `SELECT s.number, s.status::text AS status, coalesce(s.receiver_name, t.name, '') AS receiver, coalesce(s.destination_address->>'city', '') AS city, s.expected_delivery_to::text AS due, d.full_name AS driver, (SELECT g.name FROM checkpoints g WHERE g.tenant_id = $1 AND g.shipment_id = s.id AND g.passed_at IS NOT NULL ORDER BY g.passed_at DESC LIMIT 1) AS passed, s.expected_delivery_to < $3::date AS late, count(*) OVER ()::int AS total, count(*) FILTER (WHERE s.expected_delivery_to < $3::date) OVER ()::int AS "lateTotal"
             FROM shipments s LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = $1 LEFT JOIN locations t ON t.id = s.destination_location_id AND t.tenant_id = $1
            WHERE s.tenant_id = $1 AND s.status::text NOT IN ('delivered', 'returned', 'cancelled') AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) ORDER BY late DESC NULLS LAST, s.expected_delivery_to NULLS LAST, s.number LIMIT 20`,
          [a.user.tenantId, this.within(a, 'shipments.view'), a.c.today]);
        const drivers = a.held.has('drivers.view');
        const WORDS: Record<string, string> = { draft: 'not given to a driver', assigned: 'given to a driver', ready: 'ready to leave', dispatched: 'on the road', in_transit: 'on the road', delivery_failed: 'delivery failed' };
        return {
          name: 'on_the_road', title: 'Deliveries that are not finished', headers: ['Shipment', 'For', 'City', 'Due', 'Late', 'Where it is', ...(drivers ? ['Driver'] : [])], href: '/shipments', rows: rows.map((r) => [r.number, r.receiver, r.city, r.due ? this.day(r.due) : 'no date', r.late ? 'yes' : 'no', `${WORDS[r.status] ?? r.status}${r.passed && WORDS[r.status] === 'on the road' ? `, passed ${r.passed}` : ''}`, ...(drivers ? [r.driver ?? 'none'] : [])]),
          note: rows.length ? `${rows[0].total} in all, ${rows[0].lateTotal} late.` : 'Nothing is waiting or on the road.',
        };
      },
    },
    owed: {
      needs: (a) => a.held.has('invoices.view') && a.held.has('private.prices') && a.held.has('partners.view'),
      help: () => 'Which customers owe money now, how much of it is late, and since when.',
      run: async (a) => {
        const rows: any[] = await this.db.query(
          `SELECT c.name, sum(i.total - i.paid)::float8 AS owed, coalesce(sum(i.total - i.paid) FILTER (WHERE i.due_on < $3::date), 0)::float8 AS late, count(*)::int AS n, min(i.due_on) FILTER (WHERE i.due_on < $3::date)::text AS since, sum(sum(i.total - i.paid)) OVER ()::float8 AS total, count(*) OVER ()::int AS customers
             FROM sales_invoices i JOIN partners c ON c.id = i.customer_partner_id AND c.tenant_id = $1 WHERE i.tenant_id = $1 AND i.status = 'open' AND ($2::uuid[] IS NULL OR i.branch_id = ANY($2)) GROUP BY c.id, c.name ORDER BY owed DESC LIMIT ${ROWS}`,
          [a.user.tenantId, this.within(a, 'invoices.view'), a.c.today]);
        return { name: 'owed', title: 'Who owes you money', headers: ['Customer', 'Owes', 'Of that late', 'Invoices', 'Late since'], rows: rows.map((r) => [r.name, this.money(a, r.owed), this.money(a, r.late), this.num(r.n), r.since ? this.day(r.since) : '']), href: '/invoices', note: rows.length ? `${this.money(a, rows[0].total)} in all, from ${rows[0].customers} customers.` : 'Nobody owes you money.' };
      },
    },
    cash_held: {
      needs: (a) => a.held.has('cash.view') && a.held.has('private.prices'),
      help: () => 'Cash on delivery right now: which driver still holds how much and since when, what was missing, and which client is still to be paid.',
      run: async (a) => {
        const scope = a.access.get('cash.view')!, q = { branchId: a.branchId, page: 1, limit: ROWS };
        const [holders, clients] = await Promise.all([this.cash.holders(a.user.tenantId, q, scope), this.cash.clients(a.user.tenantId, q, scope)]);
        const when = (d: Date | string | null) => (d ? this.day(new Date(d).toLocaleDateString('en-CA', { timeZone: a.c.timezone })) : '');
        const rows = [...holders.data.map((h: any) => [h.who ?? '', 'holds it', this.money(a, h.cash + h.transfers), h.short ? this.money(a, h.short) : '', when(h.since)]), ...clients.data.filter((c: any) => c.ready).map((c: any) => [c.client, 'client, to be paid', this.money(a, c.ready), '', when(c.since)])];
        return { name: 'cash_held', title: 'Cash on delivery now', headers: ['Name', 'What', 'Amount', 'Missing', 'Since'], rows, href: '/today/cash', ...(!rows.length && { note: 'No driver holds cash, and every client is paid.' }) };
      },
    },
    given_out: {
      needs: (a) => a.held.has('hires.view') && a.held.has('private.prices'),
      help: () => 'Vehicles given out: who has which one, what they pay, what they owe and since when they are late. Also those that came back and are not paid yet.',
      run: async (a) => {
        const scope = a.access.get('hires.view')!;
        const [r, t] = await Promise.all([this.hires.list(a.user.tenantId, { branchId: a.branchId, page: 1, limit: ROWS }, scope), this.hires.summary(a.user.tenantId, { branchId: a.branchId }, scope)]);
        return {
          name: 'given_out', title: 'Vehicles given out', headers: ['Who', 'Vehicle', 'Pays', 'Owes', 'Of that late', 'Late since'], href: '/vehicles/given-out', rows: r.data.filter((h) => h.status === 'running' || h.owed).map((h) => [h.who ?? '', h.status === 'running' ? h.vehicle : `${h.vehicle} (came back)`, `${this.money(a, h.amount)} a ${h.every}`, this.money(a, h.owed), this.money(a, h.late), h.lateSince ? this.day(h.lateSince) : '']),
          note: r.total ? `${t.running} out now. ${this.money(a, t.owed)} owed in all, ${this.money(a, t.late)} of it late.` : 'No vehicle is given out.',
        };
      },
    },
    bus_trips: {
      needs: (a) => a.held.has('passengers.view'),
      help: () => 'Passenger trips of today and the next days: when each bus leaves, how many seats are sold and free, the bus, the driver, and whether it is late or on the way.',
      run: async (a) => {
        const r = await this.bus.list(a.user, { branchId: a.branchId, from: a.c.today, page: 1, limit: ROWS }, a.access.get('passengers.view')!);
        const vehicles = a.held.has('vehicles.view'), drivers = a.held.has('drivers.view');
        const WORDS: Record<string, string> = { scheduled: 'planned', boarding: 'boarding', departed: 'on the way', arrived: 'arrived', cancelled: 'cancelled' };
        const at = (d: string | Date) => new Date(d).toLocaleString('en-GB', { timeZone: a.c.timezone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        return {
          name: 'bus_trips', title: 'Trips from today', headers: ['Trip', 'From', 'To', 'Leaves', 'Seats sold', 'Seats free', 'Status', ...(vehicles ? ['Bus'] : []), ...(drivers ? ['Driver'] : [])], href: '/trips',
          rows: r.data.map((t: any) => [t.number, t.from.name, t.to.name, at(t.departsAt), t.sold, t.seats - t.sold, t.late ? 'should have left' : WORDS[t.status], ...(vehicles ? [t.vehicle?.registration ?? 'none yet'] : []), ...(drivers ? [t.driver?.name ?? 'none yet'] : [])]),
          note: r.total ? `${r.total} from today on.` : 'No trip is planned from today on.',
        };
      },
    },
    not_invoiced: {
      needs: (a) => a.held.has('invoices.view') && a.held.has('private.prices'),
      help: () => 'Delivered goods and finished deliveries nobody invoiced yet: money the business forgot to ask for.',
      run: async (a) => {
        const scope = a.access.get('invoices.view')!;
        const [r, s] = await Promise.all([this.invoices.toInvoice(a.user.tenantId, { branchId: a.branchId, page: 1, limit: ROWS } as any, scope), this.invoices.summary(a.user.tenantId, scope, { branchId: a.branchId })]);
        return { name: 'not_invoiced', title: 'Delivered, never invoiced', headers: ['What', 'Customer', 'Since', 'Not invoiced'], rows: r.data.map((x: any) => [x.number ?? `${x.count} deliveries`, x.customer, this.day(x.orderDate), this.money(a, x.amount)]), href: '/invoices?show=to-invoice', note: r.total ? `${this.money(a, s.toInvoice)} in all, on ${s.toInvoiceCount} orders and deliveries.` : 'Everything that was delivered has an invoice.' };
      },
    },
  };

  // ================================================================ helpers

  private measures = (a: Asker) => MEASURE_KEYS.filter((k) => maySee(a.held, k));
  /** The branches a permission covers, narrowed to the one picked in the top bar. Null is all. */
  private within(a: Asker, permission: string): string[] | null {
    const scope = a.access.get(permission) ?? [];
    if (!a.branchId) return scope === 'all' ? null : scope;
    return scope === 'all' || scope.includes(a.branchId) ? [a.branchId] : [];
  }

  /** The AI's dates when they are real ones, else the last 30 days. */
  private async period(a: Asker, args: Args): Promise<Context> {
    const real = (x: unknown): x is string => typeof x === 'string' && DAY.test(x) && !Number.isNaN(Date.parse(x)) && new Date(x).toISOString().slice(0, 10) === x;
    let from = real(args.from) ? args.from : undefined, to = real(args.to) ? args.to : undefined;
    if (to && to > a.c.today) to = a.c.today;
    if (from && (daysBetween(from, to ?? a.c.today) < 0 || daysBetween(from, to ?? a.c.today) > 1800)) from = to = undefined;
    return this.analytics.context(a.user.tenantId, a.access.get('analytics.view') ?? a.access.get('chain.view') ?? [], { branchId: a.branchId, from, to, against: args.against === 'year' ? 'year' : 'before' });
  }

  /** The product, customer or branch named in a question. Not clearly one of them: says which it could be, and never picks. */
  private async about(a: Asker, args: Args): Promise<{ problem: Found } | { product?: Candidate; partner?: Candidate; branches?: string[]; names: string }> {
    const out: { product?: Candidate; partner?: Candidate; branches?: string[]; names: string } = { names: '' };
    const kinds = [
      ['product', 'products.view', `SELECT id, sku AS code, name FROM products WHERE tenant_id = $1`],
      ['customer', 'partners.view', `SELECT id, code, name FROM partners WHERE tenant_id = $1 AND is_customer`],
      ['branch', null, `SELECT id, code, name FROM branches WHERE tenant_id = $1`],
    ] as const;
    for (const [kind, permission, sql] of kinds) {
      const text = args[kind];
      if (typeof text !== 'string' || !text.trim()) continue;
      const no = (note: string) => ({ problem: { name: 'figures', title: `Looking for "${text.slice(0, 60)}"`, headers: [], rows: [], note } });
      if (permission && !a.held.has(permission)) return no(`This person may not see ${kind}s.`);
      const m = match(text, await this.db.query(sql, [a.user.tenantId]));
      if (!m.id) return no(m.suggestions.length ? `No single ${kind} is called that. It could be: ${m.suggestions.map((s) => s.name).join(', ')}.` : `There is no ${kind} called that.`);
      const [hit]: Candidate[] = await this.db.query(`${sql} AND id = $2`, [a.user.tenantId, m.id]);
      if (kind === 'product') out.product = hit;
      else if (kind === 'customer') out.partner = hit;
      else out.branches = a.c.branches && !a.c.branches.includes(hit.id) ? [] : [hit.id];
      out.names += `${out.names ? ', ' : ''}${hit.name}`;
    }
    return out;
  }

  /** The parts people ask about, worked out here so the AI never has to. */
  private shares(a: Asker, now: Figures, was: Figures | null): string[][] {
    const row = (name: string, of: (f: Figures) => number | null, say: (n: number) => string) => { const x = of(now), y = was && of(was); return x === null ? [] : [[name, say(x), ...(was ? [y === null || y === undefined ? '' : say(y), ''] : [])]]; };
    const pct = (n: number) => `${Math.round(n * 100)}%`;
    const known = (f: Figures) => (f.invoiced ?? 0) - (f.unknownCost ?? 0);
    return [
      ...row('Kept of what was charged', (f) => (f.profit !== undefined && known(f) > 0 ? f.profit / known(f) : null), pct),
      ...row('Charged and not paid in this period', (f) => (f.invoiced && f.paid !== undefined ? Math.max(0, f.invoiced - f.paid) : null), (n) => this.money(a, n)),
      ...row('Late out of all deliveries', (f) => (f.delivered ? (f.late ?? 0) / f.delivered : null), pct),
      ...row('Cost of one delivery', (f) => (f.deliveryCosts && f.delivered ? f.deliveryCosts / f.delivered : null), (n) => this.money(a, n)),
      ...row('A usual order', (f) => (f.orderValue && f.orders ? f.orderValue / f.orders : null), (n) => this.money(a, n)),
    ];
  }

  private num = (n: number) => new Intl.NumberFormat('en-NG', { maximumFractionDigits: 2 }).format(n);
  private money = (a: Asker, n: number) => new Intl.NumberFormat('en-NG', { style: 'currency', currency: a.c.currency, maximumFractionDigits: 0 }).format(n);
  private say = (a: Asker, k: MeasureKey, n: number) => (MONEY.includes(k) ? this.money(a, n) : this.num(n));
  private change = (now: number, was: number) => (was > 0 ? `${now === was ? 'same' : `${now > was ? 'up' : 'down'} ${this.num(Math.round((Math.abs(now - was) / was) * 100))}%`}` : now ? 'new' : 'same');
  private day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  private span = (c: Pick<Context, 'period'>) => (c.period.from === c.period.to ? this.day(c.period.from) : `${this.day(c.period.from)} to ${this.day(c.period.to)}`);
}
