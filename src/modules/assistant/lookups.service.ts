/**
 * What Ask Atlas can look up. Atlas counts everything itself, with the asker's own rights and branches, and each lookup comes back as a small table of words.
 * The person sees the same table the AI is given, so an answer can always be checked. Nothing here changes anything.
 * No phone numbers, emails, street addresses, notes people typed or delivery codes are ever in a table: it goes to an AI service (consent.words.ts says so).
 */
import { isLate, ofBusiness } from '../shipments/late';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService, BranchScope } from '../access/access.service';
import { addDays, daysBetween, todayIn } from '../billing/days';
import { cash } from '../cash/collect';
import { openOf, ridersOf } from '../day/close';
import { EARNED } from '../rider-pay/earn';
import { WORDS as ROAD } from '../road/road.service';
import type { RoadKind } from '../road/road.entity';
import { holderOf } from '../shipments/holder';
import { Candidate, match } from './matcher';

export interface Found { name: string; title: string; period?: string; headers: string[]; rows: string[][]; note?: string; href?: string }
export type Args = Record<string, unknown>;
export interface Asker { user: AuthUser; access: Map<string, BranchScope>; branchId?: string; today: string; timezone: string; currency: string; /** Delivers its own goods: no clients, and the receiver is its customer. */ own: boolean }
interface Lookup { needs: string[]; help: (a: Asker) => string; run: (a: Asker, args: Args) => Promise<Found> }
interface Who { client: string | null; rider: string | null; branches: string[] | null; names: string }

const ROWS = 15, DAY = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD = `"from","to": "YYYY-MM-DD" (left out: today)`;
/** Which day of a delivery counts. */
const DAY_OF = { delivered: 's.delivered_at', sent: 's.dispatched_at', added: 's.created_at' } as const;
const SAID = { delivered: 'Deliveries done', sent: 'Deliveries sent out', added: 'Deliveries added' };
/** Groups of deliveries as people say them. */
const OPEN = `('draft','assigned','ready','dispatched','in_transit')`;
const GROUPS: Record<string, [title: string, sql: string]> = {
  open: ['Deliveries that are not finished', `s.status IN ${OPEN} OR s.status = 'delivery_failed'`],
  no_rider: ['Deliveries without a rider', `s.status = 'draft'`],
  waiting: ['Deliveries that have not left yet', `s.status IN ('draft','assigned','ready')`],
  on_road: ['Deliveries on the road', `s.status IN ('dispatched','in_transit')`],
  late: ['Late deliveries', isLate('s', ofBusiness('$1'))],
  failed: ['Failed deliveries, goods still with the rider', `s.status = 'delivery_failed'`],
  no_price: ['Deliveries done without a price', `s.status = 'delivered' AND s.charge IS NULL AND s.fee_from IS DISTINCT FROM 'paid'`],
};
const STATUS: Record<string, string> = { draft: 'waiting, no rider', assigned: 'has a rider, not left', ready: 'has a rider, not left', dispatched: 'on the road', in_transit: 'on the road', delivered: 'delivered', delivery_failed: 'failed, goods with the rider', returned: 'returned to the client', cancelled: 'cancelled' };
const RIDER = `coalesce(d.full_name, s.truck_driver, s.provider_name)`;
const num = (n: number) => new Intl.NumberFormat('en-NG', { maximumFractionDigits: 2 }).format(n);
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const like = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;
/** What the AI may ask for in a shop: nothing about clients. */
const shopHelp = (t: string) => t.replace(/"client"\||\|"client"|"client", /g, '').replace(/clients and riders/g, 'riders').replace(/, deliveries not invoiced yet or without a price/g, '').replace(/receiver/g, 'customer');
const word = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, 60) : null);

@Injectable()
export class LookupsService {
  constructor(private readonly db: DataSource, private readonly rights: AccessService) {}

  async asker(user: AuthUser, branchId?: string): Promise<Asker> {
    const [access, [o]] = await Promise.all([this.rights.getAccess(user.tenantId, user.userId), this.db.query(`SELECT currency, timezone, coalesce(settings->>'delivers', '') = 'own' AS own FROM organisation_settings WHERE tenant_id = $1`, [user.tenantId])]);
    return { own: o.own, user, access, branchId, today: todayIn(o.timezone), timezone: o.timezone, currency: o.currency };
  }

  names = (a: Asker) => Object.keys(this.all).filter((n) => !(a.own && ['owed', 'to_clients'].includes(n)) && this.all[n].needs.every((k) => a.access.has(k)));
  /** What the AI is told it may ask for: only what this person may see. */
  help = (a: Asker) => this.names(a).map((n) => `- {"name":"${n}"} ${a.own ? shopHelp(this.all[n].help(a)) : this.all[n].help(a)}`).join('\n');

  async run(a: Asker, name: string, args: Args = {}): Promise<Found> {
    if (!this.names(a).includes(name)) return { name: String(name).slice(0, 40), title: 'Not available', headers: [], rows: [], note: 'This person may not see that, or Atlas has no such figure.' };
    const f = await this.all[name].run(a, args);
    return { ...f, name, ...(!f.rows.length && !f.note && { note: 'Nothing found.' }) };
  }

  // ================================================================ each one

  private readonly all: Record<string, Lookup> = {
    deliveries: {
      needs: ['shipments.view'],
      help: (a) => `How many deliveries and items. "which": "delivered"|"sent" (left with a rider)|"added", ${PERIOD}, optional "by": "day"|"client"|"rider"|"town"|"item" (a list, the most first), optional "client", "rider", "branch" by name, "item" one word such as "bag"${a.access.has('private.prices') ? '. Also the price of those deliveries' : ''}. The total comes with the period before.`,
      run: async (a, args) => {
        const w = await this.about(a, args);
        if ('problem' in w) return w.problem;
        const which = args.which === 'sent' || args.which === 'added' ? args.which : 'delivered', c = this.period(a, args), item = word(args.item), prices = a.access.has('private.prices');
        const branches = this.within(a, w, 'shipments.view', ...(prices ? ['private.prices'] : []));
        const at = `(${DAY_OF[which]} AT TIME ZONE '${a.timezone.replace(/'/g, '')}')::date`;
        const p = (from: string, to: string) => [a.user.tenantId, branches, from, to, w.client, w.rider, item && like(item.replace(/s$/i, ''))];
        const base = `FROM shipments s LEFT JOIN partners k ON k.id = s.customer_partner_id LEFT JOIN drivers d ON d.id = s.driver_id
            LEFT JOIN LATERAL (SELECT coalesce(sum(l.quantity_planned), 0) AS items FROM shipment_lines l WHERE l.shipment_id = s.id AND ($7::text IS NULL OR l.description ILIKE $7)) i ON true
           WHERE s.tenant_id = $1 AND s.status <> 'cancelled' AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND ${at} BETWEEN $3::date AND $4::date AND ($5::uuid IS NULL OR s.customer_partner_id = $5) AND ($6::uuid IS NULL OR s.driver_id = $6) AND ($7::text IS NULL OR i.items > 0)`;
        const SUMS = `count(*)::int AS n, coalesce(sum(i.items), 0)::float8 AS items, count(*) FILTER (WHERE s.on_time = false)::int AS late, coalesce(sum(coalesce(s.charge, 0) + coalesce(s.waiting_charge, 0)), 0)::float8 AS price`;
        const title = `${SAID[which]}${item ? ` with "${item}"` : ''}${w.names && `: ${w.names}`}`, itemHead = item ? `Items with "${item}"` : 'Items';
        const by = { day: [`${at}::text`, 'Day'], client: ['k.name', 'Client'], rider: [RIDER, 'Rider'], town: [`s.destination_address->>'city'`, 'Town'], item: ['', 'Item'] }[String(args.by)];
        if (by && ((args.by === 'client' && (a.own || !a.access.has('partners.view'))) || (args.by === 'rider' && !a.access.has('fleet.view')))) return this.no(title, 'This person may not see that list.');
        if (args.by === 'item') {
          const rows = await this.db.query(`SELECT lower(l.description) AS name, sum(l.quantity_planned)::float8 AS items, count(DISTINCT s.id)::int AS n, count(*) OVER ()::int AS total ${base.replace('LEFT JOIN LATERAL', 'JOIN shipment_lines l ON l.shipment_id = s.id AND ($7::text IS NULL OR l.description ILIKE $7) LEFT JOIN LATERAL')} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${ROWS}`, p(c.from, c.to));
          return { name: '', title: `${title}, per item`, period: this.span(c), headers: ['Item', 'How many', 'Deliveries'], rows: rows.map((r: any) => [r.name ?? 'No description', num(r.items), num(r.n)]), href: '/shipments', ...this.first(rows) };
        }
        if (by) {
          const rows = await this.db.query(`SELECT ${by[0]} AS name, ${SUMS}, count(*) OVER ()::int AS total ${base} GROUP BY 1 ORDER BY ${args.by === 'day' ? '1 DESC' : 'n DESC, 1'} LIMIT ${args.by === 'day' ? 31 : ROWS}`, p(c.from, c.to));
          return {
            name: '', title: `${title}, per ${by[1].toLowerCase()}`, period: this.span(c), href: '/shipments', headers: [by[1], 'Deliveries', itemHead, ...(which === 'delivered' ? ['Late'] : []), ...(prices ? ['Price'] : [])],
            rows: rows.map((r: any) => [args.by === 'day' ? day(r.name) : (r.name ?? 'Not written down'), num(r.n), num(r.items), ...(which === 'delivered' ? [num(r.late)] : []), ...(prices ? [this.money(a, r.price)] : [])]), ...this.first(rows),
          };
        }
        const [[now], [was]] = await Promise.all([this.db.query(`SELECT ${SUMS} ${base}`, p(c.from, c.to)), this.db.query(`SELECT ${SUMS} ${base}`, p(c.before.from, c.before.to))]);
        const row = (name: string, k: string, say: (n: number) => string) => [name, say(now[k]), say(was[k])];
        return { name: '', title, period: this.span(c), href: '/shipments', headers: ['What', this.span(c), `Before that: ${this.span(c.before)}`], rows: [row('Deliveries', 'n', num), row(itemHead, 'items', num), ...(which === 'delivered' ? [row('Of those, late', 'late', num)] : []), ...(prices ? [row('Price of these deliveries', 'price', (n) => this.money(a, n))] : [])] };
      },
    },
    list: {
      needs: ['shipments.view'],
      help: () => `The deliveries themselves, one by one, as they are now. "group": ${Object.keys(GROUPS).map((g) => `"${g}"`).join('|')}, or "find": a delivery number or the name of the receiver. Optional "client", "rider", "branch" by name.`,
      run: async (a, args) => {
        const w = await this.about(a, args), find = word(args.find);
        if ('problem' in w) return w.problem;
        const [title, sql] = find ? [`Deliveries for "${find}"`, 'true'] : (Object.hasOwn(GROUPS, String(args.group)) ? GROUPS[String(args.group)] : GROUPS.open);
        const rows: any[] = await this.db.query(
          `SELECT s.id, s.number, k.name AS client, s.receiver_name AS receiver, s.destination_address->>'city' AS town, ${RIDER} AS rider, s.status::text AS status, s.expected_delivery_to::text AS due, ${isLate('s', ofBusiness('$1'))} AS late, count(*) OVER ()::int AS total
             FROM shipments s LEFT JOIN partners k ON k.id = s.customer_partner_id LEFT JOIN drivers d ON d.id = s.driver_id
            WHERE s.tenant_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND (${sql}) AND ($3::uuid IS NULL OR s.customer_partner_id = $3) AND ($4::uuid IS NULL OR s.driver_id = $4) AND ($5::text IS NULL OR s.number ILIKE $5 OR s.receiver_name ILIKE $5)
            ORDER BY ${find ? 's.created_at DESC' : 's.expected_delivery_to NULLS LAST, s.number'} LIMIT ${ROWS}`,
          [a.user.tenantId, this.within(a, w, 'shipments.view'), w.client, w.rider, find && like(find)]);
        const [clients, riders] = [!a.own && a.access.has('partners.view'), a.access.has('fleet.view')];
        return {
          name: '', title: `${title}${w.names && `: ${w.names}`}`, href: rows.length === 1 ? `/shipments/${rows[0].id}` : '/shipments', headers: ['Delivery', ...(clients ? ['Client'] : []), a.own ? 'Customer' : 'Receiver', 'Town', ...(riders ? ['Rider'] : []), 'Due', 'Where it stands'],
          rows: rows.map((r) => [r.number, ...(clients ? [r.client ?? ''] : []), r.receiver ?? '', r.town ?? '', ...(riders ? [r.rider ?? 'none'] : []), r.due ? day(r.due) : '', `${STATUS[r.status]}${r.late ? ', late' : ''}`]), note: rows.length ? `${num(rows[0].total)} in all.` : 'There are none.',
        };
      },
    },
    who_has: {
      needs: ['shipments.view'],
      help: () => 'Who has the goods, and the money collected for them, of one delivery now. "number": the delivery number.',
      run: async (a, args) => {
        const n = /\d+/.exec(String(args.number ?? ''))?.[0], title = 'Who has it now';
        const [x] = n ? await this.db.query(`SELECT id, number FROM shipments WHERE tenant_id = $1 AND ltrim(regexp_replace(number, '\\D', '', 'g'), '0') = ltrim($2, '0') LIMIT 1`, [a.user.tenantId, n]) : [];
        const scope = this.within(a, null, 'shipments.view');
        const h = x && (await holderOf(this.db, a.user.tenantId, x.id, scope ?? 'all', { money: a.access.has('cash.view') && a.access.has('private.prices'), riders: a.access.has('fleet.view'), clients: a.access.has('partners.view') }));
        if (!h) return this.no(title, 'There is no delivery with that number.');
        const WITH: Record<string, string> = { client: 'the client', office: 'the office', rider: 'the rider', receiver: a.own ? 'the customer' : 'the receiver', counting: 'the office, being counted a second time', bank: 'sent by transfer, not seen in the bank yet' };
        const at = (d: Date) => new Date(d).toLocaleString('en-GB', { timeZone: a.timezone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        return { name: '', title: `${title}: ${x.number}`, href: `/shipments/${x.id}`, headers: ['What', 'With', 'Name', 'Since', 'Amount'], rows: [...(h.goods ? [['Goods', WITH[h.goods.with], h.goods.name ?? '', h.goods.since ? at(h.goods.since) : '', '']] : []), ...(h.money ? [['Money', WITH[h.money.with], h.money.name ?? '', '', h.money.amount === null ? '' : this.money(a, h.money.amount)]] : [])], ...(h.goods?.sure === false && { note: 'The rider has not said on their page that they have the goods.' }) };
      },
    },
    riders: {
      needs: ['fleet.view', 'cash.view', 'private.prices'],
      help: (a) => `Every rider who carried something today or still has goods or cash: delivered today, on the road, failed goods still with them, cash they hold, cash that is missing${a.access.has('cash.payout') ? ', what they earned today and are owed' : ''}. Right now only, no dates.`,
      run: async (a) => {
        const pay = a.access.has('cash.payout'), rows = await ridersOf(this.db, a.user.tenantId, this.where(a, 'fleet.view', 'cash.view', 'private.prices', ...(pay ? ['cash.payout'] : [])));
        const sum = (k: 'cash' | 'short' | 'delivered') => rows.reduce((n, r) => n + r[k], 0);
        return {
          name: '', title: 'Riders now', href: '/today/close', headers: ['Rider', 'Cash with them', 'Missing', 'Delivered today', 'On the road', 'Failed, goods with them', ...(pay ? ['Earned today', 'Owed to them'] : [])],
          rows: rows.slice(0, 30).map((r) => [r.who, this.money(a, r.cash), this.money(a, r.short), num(r.delivered), num(r.road), num(r.back), ...(pay ? [this.money(a, r.earned ?? 0), this.money(a, r.owed ?? 0)] : [])]),
          note: rows.length ? `Together: ${num(sum('delivered'))} delivered today, ${this.money(a, sum('cash'))} in cash with riders, ${this.money(a, sum('short'))} missing.` : 'No rider carried anything today, and nobody holds goods or cash.',
        };
      },
    },
    waiting_money: {
      needs: ['cash.view', 'private.prices'],
      help: () => 'Money that waits for the office right now: cash counts, transfers to see in the bank, what clients and riders are to be paid, deliveries not invoiced yet or without a price.',
      run: async (a) => {
        const pay = a.access.has('cash.payout'), bills = !a.own && a.access.has('invoices.view');
        const o = await openOf(this.db, a.user.tenantId, this.where(a, 'cash.view', 'private.prices', ...(pay ? ['cash.payout'] : []), ...(bills ? ['invoices.view'] : [])));
        const all: [string, number, number | null][] = [...(a.own ? [] : [['To pay to clients', o.clients, o.clientSum] as [string, number, number]]), ...(pay ? [['To pay to riders', o.riders, o.riderSum] as [string, number, number]] : []), ['Transfers to see in the bank', o.transfers, o.transferSum], ['Cash counts waiting for a second person', o.counts, null], ...(bills ? [['Deliveries not on an invoice yet', o.bills, o.billSum], ['Deliveries done without a price', o.unpriced, null]] as [string, number, number | null][] : [])];
        return { name: '', title: 'Money that waits for you', href: '/today/close', headers: ['What', 'How many', 'Amount'], rows: all.filter((x) => x[1]).map(([t, n, m]) => [t, num(n), m === null ? '' : this.money(a, m)]), note: all.some((x) => x[1]) ? undefined : 'Nothing waits.' };
      },
    },
    money: {
      needs: ['shipments.view', 'private.prices'],
      help: () => `What was made in a period: the price of deliveries done, rider pay, what is left after it, money collected at the door, invoices paid. ${PERIOD}. Comes with the period before.`,
      run: async (a, args) => {
        const w = await this.about(a, { branch: args.branch });
        if ('problem' in w) return w.problem;
        const has = (k: string) => a.access.has(k), [pay, door, bills] = [has('cash.payout'), has('cash.view'), has('invoices.view')], c = this.period(a, args);
        const branches = this.within(a, w, 'shipments.view', 'private.prices', ...(pay ? ['cash.payout'] : []), ...(door ? ['cash.view'] : []), ...(bills ? ['invoices.view'] : []));
        const of = async (from: string, to: string) => (await this.db.query(
          `SELECT x.*, y.*, z.*, v.* FROM
             (SELECT count(*)::int AS n, coalesce(sum(coalesce(s.charge, 0) + coalesce(s.waiting_charge, 0)), 0)::float8 AS price, count(*) FILTER (WHERE s.charge IS NULL)::int AS unpriced FROM shipments s WHERE s.tenant_id = $1 AND s.status = 'delivered' AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND (s.delivered_at AT TIME ZONE $5)::date BETWEEN $3::date AND $4::date) x,
             (SELECT coalesce(sum(${EARNED}), 0)::float8 AS riders FROM rider_earnings e JOIN shipments s ON s.id = e.shipment_id WHERE e.tenant_id = $1 AND ($2::uuid[] IS NULL OR e.branch_id = ANY($2)) AND (s.delivered_at AT TIME ZONE $5)::date BETWEEN $3::date AND $4::date) y,
             (SELECT coalesce(sum(c.collected), 0)::float8 AS door, coalesce(sum(c.for_client), 0)::float8 AS clients FROM cash_collections c WHERE c.tenant_id = $1 AND ($2::uuid[] IS NULL OR c.branch_id = ANY($2)) AND (c.created_at AT TIME ZONE $5)::date BETWEEN $3::date AND $4::date) z,
             (SELECT coalesce(sum(p.amount), 0)::float8 AS paid FROM sales_payments p WHERE p.tenant_id = $1 AND p.reversed_at IS NULL AND ($2::uuid[] IS NULL OR p.branch_id = ANY($2)) AND p.paid_on BETWEEN $3::date AND $4::date) v`, [a.user.tenantId, branches, from, to, a.timezone]))[0];
        const [now, was] = await Promise.all([of(c.from, c.to), of(c.before.from, c.before.to)]);
        const row = (name: string, f: (x: any) => number, say = (n: number) => this.money(a, n)) => [name, say(f(now)), say(f(was))];
        return {
          name: '', title: 'What was made', period: this.span(c), href: '/reports', headers: ['What', this.span(c), `Before that: ${this.span(c.before)}`],
          rows: [row('Deliveries done', (x) => x.n, num), row('Price of those deliveries', (x) => x.price), ...(pay ? [row('Pay of riders for them', (x) => x.riders), row('Left after the pay of riders', (x) => x.price - x.riders)] : []), ...(door ? [row('Collected at the door', (x) => x.door), row('Of that, for clients', (x) => x.clients)] : []), ...(bills ? [row('Paid on invoices', (x) => x.paid)] : []), row('Deliveries without a price', (x) => x.unpriced, num)],
          note: 'Fuel, salaries, repairs and rent are not in Atlas, so this is not the profit.',
        };
      },
    },
    owed: {
      needs: ['invoices.view', 'private.prices', 'partners.view'],
      help: () => 'Which clients owe money on invoices now, how much of it is late, and since when.',
      run: async (a) => {
        const rows: any[] = await this.db.query(
          `SELECT k.name, sum(i.total - i.paid)::float8 AS owed, coalesce(sum(i.total - i.paid) FILTER (WHERE i.due_on < $3::date), 0)::float8 AS late, min(i.due_on) FILTER (WHERE i.due_on < $3::date)::text AS since, sum(sum(i.total - i.paid)) OVER ()::float8 AS sum, count(*) OVER ()::int AS total
             FROM sales_invoices i JOIN partners k ON k.id = i.customer_partner_id WHERE i.tenant_id = $1 AND i.status = 'open' AND i.total > i.paid AND ($2::uuid[] IS NULL OR i.branch_id = ANY($2)) GROUP BY k.id, k.name ORDER BY owed DESC, k.name LIMIT ${ROWS}`,
          [a.user.tenantId, this.within(a, null, 'invoices.view', 'private.prices', 'partners.view'), a.today]);
        return { name: '', title: 'Clients who owe you', href: '/invoices', headers: ['Client', 'Owes', 'Of that late', 'Late since'], rows: rows.map((r) => [r.name, this.money(a, r.owed), this.money(a, r.late), r.since ? day(r.since) : '']), note: rows.length ? `${this.money(a, rows[0].sum)} in all, from ${num(rows[0].total)} ${rows[0].total === 1 ? 'client' : 'clients'}. Only what is on an invoice counts here.` : 'No client owes anything on an invoice.' };
      },
    },
    to_clients: {
      needs: ['cash.view', 'private.prices', 'partners.view'],
      help: () => 'Clients whose money was collected at the door and is in the office, ready to be paid to them: how much, and for how many deliveries. Right now only.',
      run: async (a) => {
        const rows: any[] = await this.db.query(
          `SELECT k.name, sum(c.for_client)::float8 AS amount, count(*)::int AS n, sum(sum(c.for_client)) OVER ()::float8 AS sum, count(*) OVER ()::int AS total FROM cash_collections c JOIN partners k ON k.id = c.customer_partner_id
            WHERE c.tenant_id = $1 AND c.status = 'office' AND c.payout_id IS NULL AND c.for_client > 0 AND ($2::uuid[] IS NULL OR c.branch_id = ANY($2)) GROUP BY k.id, k.name ORDER BY amount DESC, k.name LIMIT ${ROWS}`, [a.user.tenantId, this.within(a, null, 'cash.view', 'private.prices', 'partners.view')]);
        return { name: '', title: 'Clients to be paid', href: '/today/cash?tab=clients', headers: ['Client', 'To pay', 'Deliveries'], rows: rows.map((r) => [r.name, this.money(a, r.amount), num(r.n)]), note: rows.length ? `${this.money(a, rows[0].sum)} in all. Money still with riders is not in it.` : 'Every client is paid what is in the office.' };
      },
    },
    failed_visits: {
      needs: ['shipments.view'],
      help: () => `Visits where the goods could not be delivered, and why, in a period. ${PERIOD}. "by": "reason"|"rider"|"client". Optional "client", "rider", "branch" by name.`,
      run: async (a, args) => {
        const w = await this.about(a, args), c = this.period(a, args);
        if ('problem' in w) return w.problem;
        const by = args.by === 'rider' && a.access.has('fleet.view') ? [RIDER, 'Rider'] : args.by === 'client' && !a.own && a.access.has('partners.view') ? ['k.name', 'Client'] : ['f.reason', 'Reason'];
        const rows = await this.db.query(
          `SELECT ${by[0]} AS name, count(*)::int AS n, count(*) FILTER (WHERE f.came = false)::int AS never, count(*) FILTER (WHERE s.status = 'delivered')::int AS later, sum(count(*)) OVER ()::int AS sum, count(*) OVER ()::int AS total
             FROM failed_visits f JOIN shipments s ON s.id = f.shipment_id LEFT JOIN partners k ON k.id = s.customer_partner_id LEFT JOIN drivers d ON d.id = f.driver_id
            WHERE f.tenant_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND (f.at AT TIME ZONE $5)::date BETWEEN $3::date AND $4::date AND ($6::uuid IS NULL OR s.customer_partner_id = $6) AND ($7::uuid IS NULL OR f.driver_id = $7) GROUP BY 1 ORDER BY n DESC, 1 LIMIT ${ROWS}`,
          [a.user.tenantId, this.within(a, w, 'shipments.view'), c.from, c.to, a.timezone, w.client, w.rider]);
        return { name: '', title: `Failed visits${w.names && `: ${w.names}`}`, period: this.span(c), href: '/shipments?status=delivery_failed', headers: [by[1], 'Failed visits', a.own ? 'Customer says nobody came' : 'Receiver says nobody came', 'Delivered later'], rows: rows.map((r: any) => [r.name ?? 'Not written down', num(r.n), num(r.never), num(r.later)]), note: rows.length ? `${num(rows[0].sum)} in all. What a receiver says is not proof: call them both.` : 'No visit failed.' };
      },
    },
    road: {
      needs: ['shipments.view', 'fleet.view'],
      help: () => 'What needs somebody on the road right now: SOS, breakdowns, long stops, wrong road, will arrive late.',
      run: async (a) => {
        const rows: any[] = await this.db.query(
          `SELECT s.number, ${RIDER} AS rider, e.kind, e.danger, e.started_at AS at, count(*) OVER ()::int AS total FROM road_events e JOIN shipments s ON s.id = e.shipment_id LEFT JOIN drivers d ON d.id = s.driver_id
            WHERE e.tenant_id = $1 AND e.ended_at IS NULL AND e.handled_at IS NULL AND (e.kind <> 'visit' OR e.danger) AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) ORDER BY e.kind = 'sos' DESC, e.started_at LIMIT ${ROWS}`, [a.user.tenantId, this.within(a, null, 'shipments.view', 'fleet.view')]);
        const riders = a.access.has('fleet.view');
        return { name: '', title: 'On the road, needs somebody', href: '/command-center', headers: ['What', 'Delivery', ...(riders ? ['Rider'] : []), 'Since'], rows: rows.map((r) => [r.kind === 'visit' ? 'In a danger area' : ROAD[r.kind as RoadKind], r.number, ...(riders ? [r.rider ?? ''] : []), new Date(r.at).toLocaleString('en-GB', { timeZone: a.timezone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })]), note: rows.length ? `${num(rows[0].total)} in all.` : 'Nothing on the road needs anybody.' };
      },
    },
  };

  // ================================================================ helpers

  private no = (title: string, note: string): Found => ({ name: '', title, headers: [], rows: [], note });
  private first = (rows: { total: number }[]) => (rows.length && rows[0].total > rows.length ? { note: `The first ${rows.length} of ${num(rows[0].total)}.` } : {});
  private money = (a: Asker, n: number) => cash(n, a.currency);
  private span = (c: { from: string; to: string }) => (c.from === c.to ? day(c.from) : `${day(c.from)} to ${day(c.to)}`);

  /** The branches all these permissions cover, narrowed to the one picked in the top bar and the one named. Null is all. */
  private within(a: Asker, w: Pick<Who, 'branches'> | null, ...permissions: string[]): string[] | null {
    const parts = [...permissions.map((p) => { const s = a.access.get(p) ?? []; return s === 'all' ? null : s; }), a.branchId ? [a.branchId] : null, w?.branches ?? null].filter((x): x is string[] => !!x);
    return parts.length ? parts.reduce((all, x) => all.filter((b) => x.includes(b))) : null;
  }
  private where = (a: Asker, ...permissions: string[]) => ({ scope: this.within(a, null, ...permissions) ?? ('all' as const) });

  /** The AI's dates when they are real ones, else today; and the same number of days before that. */
  private period(a: Asker, args: Args) {
    const real = (x: unknown): x is string => typeof x === 'string' && DAY.test(x) && !Number.isNaN(Date.parse(x)) && new Date(x).toISOString().slice(0, 10) === x;
    let to = real(args.to) && args.to <= a.today ? args.to : a.today, from = real(args.from) ? args.from : real(args.to) ? to : a.today;
    if (daysBetween(from, to) < 0 || daysBetween(from, to) > 1100) from = to = a.today;
    const days = daysBetween(from, to) + 1;
    return { from, to, before: { from: addDays(from, -days), to: addDays(from, -1) } };
  }

  /** The client, rider or branch named in a question. Not clearly one of them: says which it could be, and never picks. */
  private async about(a: Asker, args: Args): Promise<{ problem: Found } | Who> {
    const out: Who = { client: null, rider: null, branches: null, names: '' };
    const kinds = [
      ['client', 'partners.view', `SELECT id, code, name FROM partners WHERE tenant_id = $1`],
      ['rider', 'fleet.view', `SELECT id, code, full_name AS name FROM drivers WHERE tenant_id = $1`],
      ['branch', null, `SELECT id, code, name FROM branches WHERE tenant_id = $1`],
    ] as const;
    for (const [kind, permission, sql] of kinds) {
      const said = word(args[kind]);
      if (!said) continue;
      const no = (note: string) => ({ problem: this.no(`Looking for "${said}"`, note) });
      if (permission && !a.access.has(permission)) return no(`This person may not see ${kind}s.`);
      const all: Candidate[] = await this.db.query(sql, [a.user.tenantId]), m = match(said, all);
      if (!m.id) return no(m.suggestions.length ? `No single ${kind} is called that. It could be: ${m.suggestions.map((s) => s.name).join(', ')}.` : `There is no ${kind} called that.`);
      if (kind === 'branch') out.branches = [m.id];
      else out[kind] = m.id;
      out.names += `${out.names ? ', ' : ''}${all.find((x) => x.id === m.id)!.name}`;
    }
    return out;
  }
}
