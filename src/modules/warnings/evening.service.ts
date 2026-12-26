/**
 * The evening summary: once a day, at the hour the business chose, the owners read what went out, what is late or missing and what waits for a decision.
 * In the app and by email. Plain counts from the records, no AI; a line with nothing in it is left out, and on a day without anything at all nothing is sent.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Column, DataSource, Entity } from 'typeorm';
import { ownersOf } from '../access/holders';
import { findPermission } from '../access/permissions.catalog';
import { AnalyticsService } from '../analytics/analytics.service';
import { withFeatures } from '../analytics/rights';
import { MessagingService } from '../integrations/senders.service';
import { NoticesService } from '../notices/notices.service';
import { escape } from '../templates/design';
import { mail } from '../templates/mail';

/** The day a business got its last one, so two servers never send it twice. */
@Entity('evening_summaries')
export class EveningSummary {
  @Column({ name: 'tenant_id', type: 'uuid', primary: true }) tenantId: string;
  @Column({ type: 'date' }) day: string;
}
export interface Line { area: 'today' | 'look' | 'decide'; text: string; href: string }

const AREAS: Record<Line['area'], string> = { today: 'Today', look: 'Needs a look', decide: 'Waits for a decision' };
const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString('en-NG')} ${n === 1 ? one : more}`;

/** What waits for somebody, each with the feature it belongs to. $1 the business. */
const WAITING: { module: string; sql: string; say: (n: number) => string; href: string }[] = [
  { module: 'costs', sql: `SELECT count(*)::int AS n FROM trip_money WHERE tenant_id = $1 AND kind = 'spent' AND status = 'waiting'`, say: (n) => `${many(n, 'receipt')} of drivers to check`, href: '/shipments' },
  { module: 'plans', sql: `SELECT count(*)::int AS n FROM process_counts WHERE tenant_id = $1 AND status = 'counted'`, say: (n) => `${many(n, 'count')} in processes to approve`, href: '/plans' },
  { module: 'orders', sql: `SELECT count(*)::int AS n FROM orders WHERE tenant_id = $1 AND discount_status = 'waiting' AND status = 'draft'`, say: (n) => `${many(n, 'order')} below the price`, href: '/orders' },
  { module: 'plans', sql: `SELECT count(*)::int AS n FROM process_versions WHERE tenant_id = $1 AND status = 'waiting'`, say: (n) => `${many(n, 'process template')} to approve`, href: '/processes' },
  { module: 'production', sql: `SELECT count(*)::int AS n FROM recipes WHERE tenant_id = $1 AND status = 'waiting'`, say: (n) => `${many(n, 'recipe')} to approve`, href: '/recipes' },
];

@Injectable()
export class EveningService {
  private readonly logger = new Logger(EveningService.name);

  constructor(private readonly db: DataSource, private readonly analytics: AnalyticsService, private readonly notices: NoticesService, private readonly messaging: MessagingService, private readonly config: ConfigService) {}

  async tellAll(): Promise<number> {
    const due: { id: string; day: string }[] = await this.db.query(
      `SELECT s.tenant_id AS id, (now() AT TIME ZONE s.timezone)::date::text AS day FROM organisation_settings s JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active' LEFT JOIN evening_summaries e ON e.tenant_id = s.tenant_id
        WHERE (s.settings->>'eveningSummary')::boolean AND extract(hour FROM now() AT TIME ZONE s.timezone) >= coalesce((s.settings->>'eveningAt')::int, 19) AND (e.day IS NULL OR e.day < (now() AT TIME ZONE s.timezone)::date)`);
    let sent = 0;
    for (const x of due) {
      // Taken first: a server that stops now skips a day, but nobody reads it twice.
      const taken = await this.db.query(`INSERT INTO evening_summaries (tenant_id, day) VALUES ($1, $2) ON CONFLICT (tenant_id) DO UPDATE SET day = excluded.day WHERE evening_summaries.day < excluded.day RETURNING tenant_id`, [x.id, x.day]);
      if (taken.length && (await this.tell(x.id).catch((e) => void this.logger.error(`The evening summary of ${x.id} failed: ${e}`)))) sent++;
    }
    return sent;
  }

  async tell(tenantId: string): Promise<boolean> {
    const lines = await this.lines(tenantId);
    if (!lines.length) return false;
    const owners = await ownersOf(this.db, tenantId);
    await this.notices.tell(tenantId, owners, { title: 'Your day in short', detail: lines.map((l) => l.text).join('. ') + '.', href: '/dashboard' });
    const web = (this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001').replace(/\/$/, '');
    const html = (Object.keys(AREAS) as Line['area'][]).flatMap((a) => {
      const of = lines.filter((l) => l.area === a);
      return of.length ? [`<p style="margin:16px 0 4px"><strong>${AREAS[a]}</strong></p><ul style="margin:0;padding-left:18px">${of.map((l) => `<li style="margin:4px 0"><a href="${web}${l.href}">${escape(l.text)}</a></li>`).join('')}</ul>`] : [];
    }).join('');
    const people: { name: string; email: string }[] = await this.db.query(`SELECT full_name AS name, email FROM users WHERE tenant_id = $1 AND status = 'active' AND id = ANY($2::uuid[])`, [tenantId, owners]);
    for (const p of people) {
      const m = await mail(this.db, tenantId, 'evening', { name: p.name, lines: html, link: `${web}/dashboard` });
      await this.messaging.emailLater(tenantId, p.email, m.subject, m.html);
    }
    return true;
  }

  async lines(tenantId: string): Promise<Line[]> {
    const on = new Set<string>((await this.db.query(`SELECT module_key AS k FROM tenant_modules WHERE tenant_id = $1 AND enabled`, [tenantId])).map((r: { k: string }) => r.k));
    const out: Line[] = [];
    const add = (area: Line['area'], n: number, text: string, href: string) => { if (n) out.push({ area, text, href }); };
    if (on.has('shipments')) {
      const [s] = await this.db.query(
        `SELECT count(*) FILTER (WHERE (s.dispatched_at AT TIME ZONE o.timezone)::date = d.today)::int AS "left", count(*) FILTER (WHERE s.status = 'delivered' AND (s.delivered_at AT TIME ZONE o.timezone)::date = d.today)::int AS delivered,
                count(*) FILTER (WHERE s.status IN ('dispatched','in_transit'))::int AS road, count(*) FILTER (WHERE s.status = 'delivery_failed')::int AS failed,
                count(*) FILTER (WHERE s.expected_delivery_to < d.today + 1 AND s.status IN ('draft','assigned','ready','dispatched','in_transit'))::int AS late,
                count(*) FILTER (WHERE s.expected_delivery_to = d.today + 1 AND s.status IN ('draft','assigned','ready'))::int AS tomorrow, count(*) FILTER (WHERE s.expected_delivery_to = d.today + 1 AND s.status = 'draft')::int AS nobody
           FROM shipments s JOIN organisation_settings o ON o.tenant_id = s.tenant_id CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE o.timezone)::date AS today) d WHERE s.tenant_id = $1 AND s.status <> 'cancelled'`, [tenantId]);
      add('today', s.left, `${many(s.left, 'load')} left`, '/shipments');
      add('today', s.delivered, `${many(s.delivered, 'delivery', 'deliveries')} done`, '/shipments');
      add('today', s.road, `${many(s.road, 'load is', 'loads are')} still on the road`, '/command-center');
      add('today', s.tomorrow, `${many(s.tomorrow, 'delivery', 'deliveries')} for tomorrow${s.nobody ? `, ${s.nobody} without a driver yet` : ''}`, '/today');
      add('look', s.late, `${many(s.late, 'delivery', 'deliveries')} due by today and not done`, '/command-center');
      add('look', s.failed, `${many(s.failed, 'failed delivery', 'failed deliveries')} with the goods still on the vehicle`, '/command-center');
      const [r] = await this.db.query(`SELECT count(*)::int AS n FROM road_events e WHERE e.tenant_id = $1 AND e.kind NOT IN ('visit','stopped','late_ahead') AND e.ended_at IS NULL AND e.handled_at IS NULL`, [tenantId]);
      add('look', r.n, `${many(r.n, 'thing')} on the command center nobody handled`, '/command-center');
    }
    if (on.has('passengers')) {
      const [b] = await this.db.query(
        `SELECT count(*) FILTER (WHERE left_on = today)::int AS "left", coalesce(sum(on_it) FILTER (WHERE left_on = today), 0)::int AS people, coalesce(sum(seats) FILTER (WHERE left_on = today), 0)::int AS seats,
                count(*) FILTER (WHERE goes_on = today + 1 AND status = 'scheduled')::int AS tomorrow, count(*) FILTER (WHERE goes_on = today + 1 AND status = 'scheduled' AND (vehicle_id IS NULL OR driver_id IS NULL))::int AS nobody
           FROM (SELECT t.*, (t.departed_at AT TIME ZONE o.timezone)::date AS left_on, (t.departs_at AT TIME ZONE o.timezone)::date AS goes_on, (now() AT TIME ZONE o.timezone)::date AS today,
                        (SELECT count(*) FROM bus_tickets k WHERE k.trip_id = t.id AND k.status = 'boarded') AS on_it
                   FROM bus_trips t JOIN organisation_settings o ON o.tenant_id = t.tenant_id WHERE t.tenant_id = $1) x`, [tenantId]);
      add('today', b.left, `${many(b.left, 'bus', 'buses')} left with ${many(b.people, 'passenger')} on ${many(b.seats, 'seat')}`, '/trips');
      add('today', b.tomorrow, `${many(b.tomorrow, 'trip')} for tomorrow${b.nobody ? `, ${b.nobody} without a bus or driver yet` : ''}`, '/trips');
    }
    if (on.has('inventory')) {
      const c = await this.analytics.context(tenantId, 'all', {});
      const all = withFeatures({ has: () => true }, new Set([...on, 'analytics']), (k) => findPermission(k)?.module);
      const { now } = await this.analytics.figures(all, { ...c, period: { from: c.today, to: c.today } }, ['missing', 'damaged']);
      add('look', now.missing ?? 0, `${many(Math.round(now.missing ?? 0), 'unit')} written down as missing`, '/warnings');
      add('look', now.damaged ?? 0, `${many(Math.round(now.damaged ?? 0), 'unit')} written down as damaged`, '/warnings');
    }
    for (const w of WAITING) if (on.has(w.module)) {
      const [{ n }] = await this.db.query(w.sql, [tenantId]);
      add('decide', n, w.say(n), w.href);
    }
    return out;
  }
}
