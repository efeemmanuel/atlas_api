/**
 * The fixed rules behind early warnings, over the last 30 days. No AI: the same records always give the same warnings, and each says its reason.
 * They look for patterns one record doesn't show: the same place again and again, goods taken out at night, money that was never asked for.
 * None of them says who did something, only what was recorded, where, and how often.
 *
 * Every rule is one question to the database, $1 the business, $2 today (its own day), $3 its timezone.
 */
import { DELIVERIES } from '../invoices/deliveries';
import { TRIP_FUEL } from '../trips/fuel';
import type { Area } from './warning.entity';

export interface Hit {
  key: string; tone: 'bad' | 'warn'; title: string; why: string; next: string; href: string; needs: string[]; branchId?: string | null; aboutUserId?: string | null;
}
type Say = { cash: (n: number) => string; num: (n: number) => string };
interface Rule { module: string; sql: string; hit: (r: any, say: Say) => Hit }

/** Whose warning it is, by the feature its records come from. */
export const AREA_OF: Record<string, Area> = { inventory: 'supply_chain', plans: 'supply_chain', shipments: 'logistics', costs: 'logistics', hires: 'logistics', passengers: 'logistics', cash: 'logistics', invoices: 'business' };

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
/** Somebody took goods out of stock alone, whatever reason they gave. Left out: what a second person approved in a process. */
const BY_HAND = `m.tenant_id = $1 AND m.type::text = 'adjustment' AND m.quantity < 0
  AND NOT EXISTS (SELECT 1 FROM process_counts a WHERE a.tenant_id = $1 AND a.record_id = m.source_id)`;

/** A step's usual time: what it took before in the same process, else what the process says. */
const STEP_USUAL = `coalesce((SELECT CASE WHEN count(*) >= 5 THEN percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM p.done_at - p.started_at) / 60) END FROM process_run_steps p JOIN process_runs q ON q.id = p.run_id
             WHERE q.tenant_id = $1 AND q.process_id = r.process_id AND p.name = s.name AND p.status = 'done' AND p.started_at IS NOT NULL), s.minutes, 1440)`;

export const RULES: Rule[] = [
  {
    // The same step of the same process comes up short, again and again.
    module: 'plans',
    sql: `SELECT x.kind, x.location_id AS id, l.name, l.branch_id AS branch, x.n, x.short FROM (
             SELECT c.kind, c.location_id, count(*)::int AS n, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(c.lines) i WHERE (i->>'counted')::numeric < (i->>'expected')::numeric))::int AS short
               FROM process_counts c WHERE c.tenant_id = $1 AND c.status = 'approved' AND c.kind IN ('in','count','arrive') AND c.approved_at > $2::date - 30 AND $3::text IS NOT NULL GROUP BY 1, 2) x
            JOIN locations l ON l.id = x.location_id AND l.tenant_id = $1 WHERE x.short >= 3 AND x.short >= x.n * 0.3`,
    hit: (r) => ({
      key: `gap:${r.kind}:${r.id}`, tone: 'bad', branchId: r.branch, title: `${{ in: 'Goods coming in', count: 'Counts', arrive: 'Goods arriving from other warehouses' }[r.kind as 'in']} keep coming up short at ${r.name}.`,
      why: `${r.short} of ${r.n} counts in the last 30 days found less than there should be. This does not say where the goods went.`,
      next: 'Open those processes and see whose hands the goods were in just before.', href: '/plans?show=done', needs: ['processes.view', 'chain.view'],
    }),
  },
  {
    // Counted, and nobody looks at it: stock is wrong until somebody does.
    module: 'plans',
    sql: `SELECT r.id, r.title, r.number, r.branch_id AS branch, floor(extract(epoch FROM now() - min(c.counted_at)) / 86400)::int AS days FROM process_counts c JOIN process_runs r ON r.id = c.run_id
           WHERE c.tenant_id = $1 AND c.status = 'counted' AND r.status = 'running' AND c.counted_at < now() - interval '1 day' AND $2::date IS NOT NULL AND $3::text IS NOT NULL GROUP BY r.id`,
    hit: (r) => ({
      key: `approve:${r.id}`, tone: 'warn', branchId: r.branch, title: `A count of ${r.title} waits for approval.`, why: `For ${r.days === 1 ? 'a day' : `${r.days} days`} already. Until then stock does not change and the next step can't start.`,
      next: 'Look at the count and approve it, or send it back.', href: `/plans/${r.id}`, needs: ['processes.view'],
    }),
  },
  {
    // A step that takes much longer than it does otherwise.
    module: 'plans',
    sql: `SELECT * FROM (SELECT r.id, r.title, r.branch_id AS branch, s.name AS step, extract(epoch FROM now() - s.started_at) / 60 AS took, ${STEP_USUAL}::float8 AS usual FROM process_run_steps s JOIN process_runs r ON r.id = s.run_id
             WHERE r.tenant_id = $1 AND r.has_goods AND r.status = 'running' AND s.status = 'active' AND s.started_at IS NOT NULL AND $2::date IS NOT NULL AND $3::text IS NOT NULL) x WHERE x.took > greatest(x.usual * 2, 1440)`,
    hit: (r, { num }) => ({
      key: `slow:${r.id}:${r.step}`.slice(0, 100), tone: 'warn', branchId: r.branch, title: `${r.title} is stuck at "${r.step}".`, why: `${num(Math.round(r.took / 144) / 10)} days at this step. It usually takes ${r.usual < 1440 ? `${num(Math.max(1, Math.round(r.usual / 60)))} hours` : `${num(Math.round(r.usual / 144) / 10)} days`}.`,
      next: 'Ask what holds it up, or write it down as a problem.', href: `/plans/${r.id}`, needs: ['processes.view'],
    }),
  },
  {
    // Goods of a closed process nobody took further.
    module: 'plans',
    sql: `SELECT r.id, r.title, r.number, r.branch_id AS branch, extract(day FROM now() - r.finished_at)::int AS days FROM process_runs r WHERE r.tenant_id = $1 AND r.has_goods AND r.status = 'done' AND r.finished_at < now() - interval '7 days' AND $2::date IS NOT NULL AND $3::text IS NOT NULL
             AND EXISTS (SELECT 1 FROM process_goods g WHERE g.run_id = r.id GROUP BY g.product_id HAVING sum(g.quantity) > 0)`,
    hit: (r) => ({
      key: `left:${r.id}`, tone: 'warn', branchId: r.branch, title: `Goods of ${r.title} are still in the warehouse.`, why: `It was closed ${r.days} days ago with goods left, and no other process has them. Nobody counts them any more.`,
      next: 'Join them to the next process, so they are counted and leave first.', href: `/plans/${r.id}`, needs: ['processes.view'],
    }),
  },
  {
    // The same warehouse, again and again.
    module: 'inventory',
    sql: `SELECT l.id, l.name, l.branch_id AS branch, count(DISTINCT t.day)::int AS days, sum(t.quantity)::float8 AS units, count(DISTINCT t.product_id)::int AS products FROM day_totals t JOIN locations l ON l.id = t.location_id AND l.tenant_id = $1
           WHERE t.tenant_id = $1 AND t.kind = 'flow.missing' AND t.quantity > 0 AND t.day > $2::date - 30 AND $3::text IS NOT NULL GROUP BY l.id HAVING count(DISTINCT t.day) >= 3`,
    hit: (r, { num }) => ({
      key: `again:${r.id}`, tone: 'bad', branchId: r.branch, title: `Goods keep going missing at ${r.name}.`, why: `On ${r.days} different days in the last 30: ${num(r.units)} units of ${r.products === 1 ? 'one product' : `${r.products} products`}.`,
      next: 'Look at the records, then let two people count what comes in and goes out there.', href: '/goods-matching', needs: ['chain.view'],
    }),
  },
  {
    // Short on arrival, more than chance.
    module: 'shipments',
    sql: `SELECT d.id, d.full_name AS name, d.branch_id AS branch, s.trips, s.units, n.all_trips AS "all" FROM (SELECT driver_id, count(DISTINCT day)::int AS trips, sum(quantity)::float8 AS units FROM day_totals WHERE tenant_id = $1 AND kind = 'goods.short' AND quantity > 0 AND day > $2::date - 30 AND driver_id IS NOT NULL GROUP BY 1) s
            JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = $1 JOIN LATERAL (SELECT count(DISTINCT day)::int AS all_trips FROM trip_facts WHERE tenant_id = $1 AND driver_id = s.driver_id AND day > $2::date - 30) n ON true
           WHERE s.trips >= 3 AND s.trips >= n.all_trips * 0.2 AND $3::text IS NOT NULL`,
    hit: (r, { num }) => ({
      key: `short:${r.id}`, tone: 'bad', branchId: r.branch, title: `Goods were short on arrival on ${r.trips} days with ${r.name}.`, why: `${num(r.units)} units in the last 30 days${r.all > r.trips ? `, on ${r.trips} of the ${r.all} days with deliveries` : ''}. This does not say where they went: it can also be the loading, or the count at the door.`,
      next: 'Count with two people when this vehicle is loaded. Then it is clear on which side they go missing.', href: `/drivers/${r.id}`, needs: ['shipments.view', 'drivers.view'],
    }),
  },
  {
    // At night, when hardly anybody is there.
    module: 'inventory',
    sql: `SELECT l.id, l.name, l.branch_id AS branch, count(*)::int AS n, sum(-m.quantity)::float8 AS units FROM stock_movements m JOIN locations l ON l.id = m.location_id AND l.tenant_id = $1
           WHERE ${BY_HAND} AND m.occurred_at > now() - interval '7 days' AND $2::date IS NOT NULL AND (extract(hour FROM m.occurred_at AT TIME ZONE $3) >= 22 OR extract(hour FROM m.occurred_at AT TIME ZONE $3) < 5) GROUP BY l.id`,
    hit: (r, { num }) => ({
      key: `night:${r.id}`, tone: 'bad', branchId: r.branch, title: `Goods were taken out of stock at night at ${r.name}.`, why: `${times(r.n)[0].toUpperCase()}${times(r.n).slice(1)} between 22:00 and 05:00 in the last 7 days, ${num(r.units)} units in all, written off by hand.`,
      next: 'Ask who was working then, and count those products today.', href: '/goods-matching', needs: ['chain.view'],
    }),
  },
  {
    // Nearly always the same person writes the losses down. That can be their job, so it says so.
    module: 'inventory',
    sql: `SELECT l.id, l.name, l.branch_id AS branch, x.all_n AS "all", x.n, x.created_by AS who FROM (
             SELECT location_id, created_by, count(*)::int AS n, sum(count(*)) OVER (PARTITION BY location_id)::int AS all_n FROM stock_movements m WHERE ${BY_HAND} AND m.created_by IS NOT NULL AND m.occurred_at > $2::date - 30 AND $3::text IS NOT NULL GROUP BY 1, 2) x
            JOIN locations l ON l.id = x.location_id AND l.tenant_id = $1 WHERE x.n >= 4 AND x.n >= x.all_n * 0.8`,
    hit: (r) => ({
      key: `one-hand:${r.id}`, tone: 'warn', branchId: r.branch, aboutUserId: r.who, title: `${r.n === r.all ? 'All' : r.n + ' of the'} ${r.all} losses at ${r.name} were written down by one person.`, why: 'In the last 30 days. That may simply be their job, but then nobody else has looked.',
      next: 'Let a second person look at every loss: count goods in a process.', href: '/goods-matching', needs: ['chain.view'],
    }),
  },
  {
    // Goods in, then the record taken back.
    module: 'inventory',
    sql: `SELECT l.id, l.name, l.branch_id AS branch, count(DISTINCT m.source_id)::int AS n FROM stock_movements m JOIN locations l ON l.id = m.location_id AND l.tenant_id = $1
           WHERE m.tenant_id = $1 AND m.type::text = 'reversal' AND m.quantity < 0 AND m.occurred_at > $2::date - 30 AND $3::text IS NOT NULL GROUP BY l.id HAVING count(DISTINCT m.source_id) >= 3`,
    hit: (r) => ({
      key: `voided:${r.id}`, tone: 'warn', branchId: r.branch, title: `${r.n} records of goods coming in were cancelled at ${r.name}.`, why: 'In the last 30 days. Each one took goods out of stock again after they were recorded.',
      next: 'Check that those goods really never came in.', href: '/goods-matching', needs: ['chain.view', 'inventory.view'],
    }),
  },
  {
    // Delivered, never charged for.
    module: 'invoices',
    sql: `SELECT count(*)::int AS n, sum(x.amount)::float8 AS amount FROM (
             SELECT o.id, sum(greatest(l.quantity_delivered - coalesce((SELECT sum(i.quantity) FROM sales_invoice_lines i JOIN sales_invoices s ON s.id = i.invoice_id AND s.status <> 'void' WHERE i.order_line_id = l.id), 0), 0) * l.unit_price) AS amount
               FROM orders o JOIN order_lines l ON l.order_id = o.id WHERE o.tenant_id = $1 AND o.status::text NOT IN ('draft', 'cancelled') AND l.quantity_delivered > 0 AND o.order_date < $2::date - 3 AND $3::text IS NOT NULL
                AND EXISTS (SELECT 1 FROM sales_invoices s WHERE s.tenant_id = $1) GROUP BY o.id
             UNION ALL
             SELECT d.id, d.left_over FROM (${DELIVERIES} AND s.status::text = 'delivered') d WHERE d.customer_partner_id IS NOT NULL AND d.day < $2::date - 3 AND EXISTS (SELECT 1 FROM sales_invoices s WHERE s.tenant_id = $1)) x WHERE x.amount > 0 HAVING count(*) > 0`,
    hit: (r, { cash, num }) => ({
      key: 'forgotten', tone: 'bad', title: `${cash(r.amount)} was delivered and never charged for.`, why: `${num(r.n)} ${r.n === 1 ? 'order or delivery' : 'orders and deliveries'} from more than 3 days ago, finished and without an invoice.`, next: 'Make the invoices: they are listed under Invoices, Not invoiced yet.', href: '/invoices?show=to-invoice', needs: ['invoices.view', 'private.prices'],
    }),
  },
  {
    module: 'cash',
    sql: `SELECT count(DISTINCT coalesce(driver_id::text, carrier))::int AS n, sum(collected)::float8 AS amount, extract(day FROM now() - min(created_at))::int AS days FROM cash_collections
          WHERE tenant_id = $1 AND status = 'driver' AND method = 'cash' AND created_at < $2::date - 1 AND $3::text IS NOT NULL HAVING count(*) > 0`,
    hit: (r, { cash }) => ({
      key: 'cash-held', tone: 'warn', title: `${cash(r.amount)} collected at the door is not given in yet.`, why: `${r.n === 1 ? 'One driver holds' : `${r.n} drivers hold`} it, the oldest for ${r.days} days.`, next: 'Ask for it when they are back, and count it.',
      href: '/today/cash', needs: ['cash.view', 'private.prices'],
    }),
  },
  {
    module: 'cash',
    sql: `SELECT count(DISTINCT customer_partner_id)::int AS n, sum(for_client)::float8 AS amount, extract(day FROM now() - min(created_at))::int AS days FROM cash_collections
          WHERE tenant_id = $1 AND status = 'office' AND payout_id IS NULL AND for_client > 0 AND created_at < $2::date - 7 AND $3::text IS NOT NULL HAVING count(*) > 0`,
    hit: (r, { cash }) => ({
      key: 'cash-clients', tone: 'warn', title: `${cash(r.amount)} that belongs to ${r.n === 1 ? 'a client' : `${r.n} clients`} is still in the office.`, why: `The oldest was collected ${r.days} days ago.`, next: 'Pay them, before they ask.',
      href: '/today/cash?tab=clients', needs: ['cash.view', 'private.prices'],
    }),
  },
  {
    // A bus long after its usual time: something happened on the way, or nobody wrote down that it arrived.
    module: 'passengers',
    sql: `SELECT id, number, branch_id AS branch, round(extract(epoch FROM now() - departed_at - minutes * interval '1 minute') / 3600)::int AS hours FROM bus_trips
          WHERE tenant_id = $1 AND status = 'departed' AND now() > departed_at + minutes * interval '1 minute' + greatest(minutes * 0.5, 120) * interval '1 minute' AND $2::date IS NOT NULL AND $3::text IS NOT NULL`,
    hit: (r) => ({
      key: `bus-late:${r.id}`, tone: 'bad', branchId: r.branch, title: `${r.number} should have arrived ${r.hours} hours ago.`, why: 'It left, and nobody wrote down that it arrived.', next: 'Call the driver, then write down that it arrived.',
      href: `/trips/${r.id}`, needs: ['passengers.view'],
    }),
  },
  {
    module: 'passengers',
    sql: `SELECT count(*)::int AS n, sum(k.fare)::float8 AS amount, min($2::date - (t.updated_at AT TIME ZONE $3)::date) AS days FROM bus_tickets k JOIN bus_trips t ON t.id = k.trip_id
          WHERE k.tenant_id = $1 AND t.status = 'cancelled' AND k.status <> 'cancelled' AND k.paid_at IS NOT NULL HAVING count(*) > 0`,
    hit: (r, { cash }) => ({
      key: 'bus-refunds', tone: 'warn', title: `${r.n === 1 ? 'One passenger' : `${r.n} passengers`} of a cancelled trip still ${r.n === 1 ? 'has' : 'have'} no money back.`, why: `They paid ${cash(r.amount)} together.`, next: 'Pay them back, or give them a seat on another trip.',
      href: '/trips?show=cancelled', needs: ['passengers.refund', 'private.prices'],
    }),
  },
  {
    // The same bus route leaves half empty again and again.
    module: 'passengers',
    sql: `SELECT * FROM (SELECT t.line_id AS id, a.name AS "from", b.name AS "to", a.branch_id AS branch, count(*)::int AS n, round(100.0 * sum((SELECT count(*) FROM bus_tickets k WHERE k.trip_id = t.id AND k.status = 'boarded')) / sum(t.seats))::int AS full_now
            FROM bus_trips t JOIN bus_lines l ON l.id = t.line_id JOIN terminals a ON a.id = l.from_id JOIN terminals b ON b.id = l.to_id
           WHERE t.tenant_id = $1 AND t.departed_at > $2::date - 30 AND $3::text IS NOT NULL GROUP BY 1, 2, 3, 4) x WHERE x.n >= 5 AND x.full_now < 50`,
    hit: (r) => ({
      key: `bus-empty:${r.id}`, tone: 'warn', branchId: r.branch, title: `Buses from ${r.from} to ${r.to} leave with most seats empty.`, why: `${r.n} trips in the last 30 days were ${r.full_now}% full on average.`, next: 'Plan fewer trips, a smaller bus, or another time.',
      href: '/trips?show=arrived', needs: ['passengers.view'],
    }),
  },
  {
    module: 'hires',
    sql: `SELECT count(DISTINCT h.id)::int AS n, sum(c.amount - c.paid)::float8 AS amount, $2::date - min(c.due_on) AS days FROM hire_charges c JOIN vehicle_hires h ON h.id = c.hire_id AND h.tenant_id = $1
          WHERE c.tenant_id = $1 AND c.status = 'open' AND c.due_on < $2::date - 7 AND $3::text IS NOT NULL HAVING count(*) > 0`,
    hit: (r, { cash }) => ({
      key: 'hires-late', tone: 'warn', title: `${cash(r.amount)} for vehicles given out is more than a week late.`, why: `It is owed by ${r.n === 1 ? 'one driver or client' : `${r.n} drivers and clients`}, the oldest since ${r.days} days.`, next: 'Call them, or take the vehicle back.',
      href: '/vehicles/given-out?show=late', needs: ['hires.view', 'private.prices'],
    }),
  },
  {
    module: 'hires',
    sql: `SELECT count(*)::int AS n, $2::date - min(ends_on) AS days FROM vehicle_hires WHERE tenant_id = $1 AND status = 'running' AND ends_on < $2::date AND $3::text IS NOT NULL HAVING count(*) > 0`,
    hit: (r) => ({
      key: 'hires-back', tone: 'warn', title: r.n === 1 ? 'A vehicle given out should have come back.' : `${r.n} vehicles given out should have come back.`, why: `The day agreed was ${r.days === 1 ? 'yesterday' : `${r.days} days ago`}, and nobody pays for the days since.`, next: 'Take it back, or agree on a new day.',
      href: '/vehicles/given-out?show=back', needs: ['hires.view', 'private.prices'],
    }),
  },
  {
    module: 'invoices',
    sql: `SELECT count(*)::int AS n, sum(amount)::float8 AS amount FROM sales_payments WHERE tenant_id = $1 AND reversed_at > $2::date - 30 AND $3::text IS NOT NULL HAVING count(*) >= 2`,
    hit: (r, { cash }) => ({
      key: 'reversed', tone: 'warn', title: `${r.n} payments were taken back in the last 30 days.`, why: `${cash(r.amount)} in all was recorded as paid, and then not.`, next: 'Compare them with your bank account.', href: '/invoices', needs: ['invoices.view', 'private.prices'],
    }),
  },
  {
    // A vehicle that costs more a km than it did: fuel, or something wrong with it.
    module: 'costs',
    sql: `SELECT v.id, v.registration_number AS name, v.branch_id AS branch, x.now, x.was FROM (
             SELECT f.vehicle_id, (sum(c.amount) FILTER (WHERE f.day > $2::date - 30) / nullif(sum(f.km) FILTER (WHERE f.day > $2::date - 30), 0))::float8 AS now, (sum(c.amount) FILTER (WHERE f.day <= $2::date - 30) / nullif(sum(f.km) FILTER (WHERE f.day <= $2::date - 30), 0))::float8 AS was,
                    count(*) FILTER (WHERE f.day > $2::date - 30) AS n1, count(*) FILTER (WHERE f.day <= $2::date - 30) AS n2, sum(f.km) FILTER (WHERE f.day > $2::date - 30) AS km1, sum(f.km) FILTER (WHERE f.day <= $2::date - 30) AS km2
               FROM trip_facts f JOIN (SELECT shipment_id, sum(amount) AS amount FROM delivery_costs WHERE tenant_id = $1 GROUP BY 1) c ON c.shipment_id = f.shipment_id WHERE f.tenant_id = $1 AND f.km > 0 AND f.day > $2::date - 120 AND $3::text IS NOT NULL GROUP BY 1) x
            JOIN vehicles v ON v.id = x.vehicle_id AND v.tenant_id = $1 WHERE x.n1 >= 5 AND x.n2 >= 5 AND x.km1 >= 50 AND x.km2 >= 50 AND x.now >= x.was * 1.3`,
    hit: (r, { cash }) => ({
      key: `km:${r.id}`, tone: 'warn', branchId: r.branch, title: `${r.name} costs ${Math.round((r.now / r.was - 1) * 100)}% more a km than before.`, why: `${cash(r.now)} a km in the last 30 days, ${cash(r.was)} in the 90 days before.`, next: 'Check the fuel receipts and have the vehicle looked at.', href: `/vehicles/${r.id}`, needs: ['analytics.costs', 'costs.view', 'vehicles.view'],
    }),
  },
  {
    // More fuel than the distance needs, over several trips: one trip says little, a tank can simply be fuller.
    module: 'costs',
    sql: `SELECT v.id, v.registration_number AS name, v.branch_id AS branch, x.trips, x.litres, x.km / v.km_per_litre::float8 AS should FROM (SELECT f.vehicle_id, count(*)::int AS trips, sum(f.km)::float8 AS km, sum(f.litres)::float8 AS litres FROM (${TRIP_FUEL}) f WHERE f.at > $2::date - 30 AND $3::text IS NOT NULL GROUP BY 1) x
            JOIN vehicles v ON v.id = x.vehicle_id AND v.tenant_id = $1 JOIN organisation_settings o ON o.tenant_id = $1
           WHERE x.trips >= 3 AND v.km_per_litre > 0 AND x.litres > x.km / v.km_per_litre::float8 * (1 + coalesce((o.settings->>'fuelExtraPercent')::float8, 25) / 100)`,
    hit: (r, { num }) => ({
      key: `fuel:${r.id}`, tone: 'bad', branchId: r.branch, title: `${r.name} was given more fuel than its distance needs.`, why: `${num(Math.round(r.litres))} litres on ${r.trips} trips in the last 30 days; the distance needs about ${num(Math.round(r.should))}. It can also be the engine, traffic or a wrong reading.`,
      next: 'Compare the receipts and the odometer with those trips, and have the vehicle looked at.', href: `/vehicles/${r.id}`, needs: ['vehicles.view', 'costs.view'],
    }),
  },
  {
    // Money for the road that nobody accounted for.
    module: 'costs',
    sql: `SELECT s.id, s.number, s.branch_id AS branch, x.open, x.waiting, ($2::date - coalesce(s.delivered_at, s.updated_at)::date)::int AS days FROM (
             SELECT (array_agg(m.shipment_id ORDER BY m.created_at))[1] AS shipment, sum(CASE WHEN m.kind = 'given' THEN m.amount ELSE -m.amount END)::float8 AS open, count(*) FILTER (WHERE m.kind = 'spent' AND m.status = 'waiting')::int AS waiting
               FROM trip_money m WHERE m.tenant_id = $1 AND m.status IN ('waiting','counted') AND $3::text IS NOT NULL GROUP BY coalesce(m.route_id, m.shipment_id)) x
            JOIN shipments s ON s.id = x.shipment AND s.tenant_id = $1 WHERE s.status IN ('delivered','returned') AND coalesce(s.delivered_at, s.updated_at)::date < $2::date - 3 AND coalesce(s.delivered_at, s.updated_at)::date > $2::date - 60 AND (x.open > 0 OR x.waiting > 0)
              AND NOT EXISTS (SELECT 1 FROM shipments o WHERE o.tenant_id = $1 AND o.route_id = s.route_id AND o.status IN ('assigned','ready','dispatched','in_transit')) ORDER BY x.open DESC LIMIT 10`,
    hit: (r, { cash }) => ({
      key: `trip-money:${r.id}`, tone: 'warn', branchId: r.branch, title: r.open > 0 ? `${cash(r.open)} of trip money for ${r.number} is still open.` : `Receipts for ${r.number} wait to be checked.`, why: `The trip ended ${r.days} days ago${r.open > 0 ? ', and there is no receipt or money back for that part yet' : ''}.`,
      next: 'Ask the driver for the receipts or the money, and write it down on the shipment.', href: `/shipments/${r.id}`, needs: ['shipments.view', 'costs.view'],
    }),
  },
];
