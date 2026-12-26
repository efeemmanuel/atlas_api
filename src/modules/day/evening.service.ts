/**
 * The evening summary: once a day, at the hour the business chose, the owners read what went out, what is late, who still has money and what needs a look.
 * In the app and by email. Plain counts from the records, no AI; a line with nothing in it is left out, and on a day without anything at all nothing is sent.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { plus } from '../billing/days';
import { ownersOf } from '../access/holders';
import { MessagingService } from '../integrations/senders.service';
import { NoticesService } from '../notices/notices.service';
import { escape } from '../templates/design';
import { mail } from '../templates/mail';
import { cash } from '../cash/collect';
import { openOf, ridersOf } from './close';

export interface Line { area: 'today' | 'money' | 'look'; text: string; href: string }

const AREAS: Record<Line['area'], string> = { today: 'Today', money: 'Money', look: 'Needs a look' };
const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString('en-NG')} ${n === 1 ? one : more}`;

@Injectable()
export class EveningService {
  private readonly logger = new Logger(EveningService.name);

  constructor(private readonly db: DataSource, private readonly notices: NoticesService, private readonly messaging: MessagingService, private readonly config: ConfigService) {}

  async tellAll(): Promise<number> {
    const due: { id: string; day: string }[] = await this.db.query(
      `SELECT s.tenant_id AS id, (now() AT TIME ZONE s.timezone)::date::text AS day FROM organisation_settings s JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active' LEFT JOIN evening_summaries e ON e.tenant_id = s.tenant_id
        WHERE coalesce((s.settings->>'eveningSummary')::boolean, true) AND extract(hour FROM now() AT TIME ZONE s.timezone) >= coalesce((s.settings->>'eveningAt')::int, 19) AND (e.day IS NULL OR e.day < (now() AT TIME ZONE s.timezone)::date)`);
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
    const out: Line[] = [];
    const add = (area: Line['area'], n: number, text: string, href: string) => { if (n) out.push({ area, text, href }); };
    const [s] = await this.db.query(
      `SELECT count(*) FILTER (WHERE (s.dispatched_at AT TIME ZONE o.timezone)::date = d.today)::int AS "left", count(*) FILTER (WHERE s.status = 'delivered' AND (s.delivered_at AT TIME ZONE o.timezone)::date = d.today)::int AS delivered,
              count(*) FILTER (WHERE s.status IN ('dispatched','in_transit'))::int AS road, count(*) FILTER (WHERE s.status = 'delivery_failed')::int AS failed,
              count(*) FILTER (WHERE s.expected_delivery_to < d.today + 1 AND s.status IN ('draft','assigned','ready','dispatched','in_transit'))::int AS late,
              count(*) FILTER (WHERE s.expected_delivery_to = d.today + 1 AND s.status IN ('draft','assigned','ready'))::int AS tomorrow, count(*) FILTER (WHERE s.expected_delivery_to = d.today + 1 AND s.status = 'draft')::int AS nobody
         FROM shipments s JOIN organisation_settings o ON o.tenant_id = s.tenant_id CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE o.timezone)::date AS today) d WHERE s.tenant_id = $1 AND s.status <> 'cancelled'`, [tenantId]);
    add('today', s.left, `${many(s.left, 'delivery', 'deliveries')} went out`, '/shipments');
    add('today', s.delivered, `${many(s.delivered, 'delivery', 'deliveries')} done`, '/shipments');
    add('today', s.road, `${many(s.road, 'delivery is', 'deliveries are')} still on the road`, '/command-center');
    add('today', s.tomorrow, `${many(s.tomorrow, 'delivery', 'deliveries')} for tomorrow${s.nobody ? `, ${s.nobody} without a rider yet` : ''}`, '/today');
    const [[{ currency, close }], riders, open] = await Promise.all([this.db.query(`SELECT currency, coalesce((settings->>'closeDay')::boolean, true) AS close FROM organisation_settings WHERE tenant_id = $1`, [tenantId]), ridersOf(this.db, tenantId), openOf(this.db, tenantId)]);
    const m = (n: number) => cash(n, currency), total = (k: 'cash' | 'short') => riders.reduce((n, r) => plus(n, r[k]), 0);
    // The three who hold most, by name; the rest as a number.
    const who = (k: 'cash' | 'short') => { const l = riders.filter((r) => r[k] > 0).sort((a, b) => b[k] - a[k]); return l.slice(0, 3).map((r) => `${r.who} ${m(r[k])}`).join(', ') + (l.length > 3 ? ` and ${l.length - 3} more` : ''); };
    add('money', open.collected, `${m(open.collected)} was collected at the door`, '/today/cash');
    add('money', total('cash'), `${m(total('cash'))} in cash is still with riders: ${who('cash')}`, close ? '/today/close' : '/today/cash');
    add('money', total('short'), `${m(total('short'))} is missing: ${who('short')}`, close ? '/today/close' : '/today/cash');
    add('money', open.counts, `${many(open.counts, 'cash count waits', 'cash counts wait')} for a second person`, '/today/cash?tab=counts');
    add('money', open.transfers, `${many(open.transfers, 'transfer')} of ${m(open.transferSum)} to look up in the bank`, '/today/cash?tab=transfers');
    add('money', open.clientSum, `${m(open.clientSum)} is ready to pay to ${many(open.clients, 'client')}`, '/today/cash?tab=clients');
    add('money', open.riderSum, `${m(open.riderSum)} is owed to ${many(open.riders, 'rider')}`, '/today/pay');
    add('money', open.billSum, `${m(open.billSum)} of ${many(open.bills, 'delivery', 'deliveries')} is not on an invoice yet`, '/invoices?show=to-invoice');
    add('money', open.unpriced, `${many(open.unpriced, 'delivery has', 'deliveries have')} no price yet`, close ? '/today/close' : '/shipments?status=delivered');
    add('look', s.late, `${many(s.late, 'delivery', 'deliveries')} due by today and not done`, '/command-center');
    add('look', s.failed, `${many(s.failed, 'failed delivery', 'failed deliveries')} with the goods still with the rider`, '/command-center');
    const [r] = await this.db.query(`SELECT count(*)::int AS n FROM road_events e WHERE e.tenant_id = $1 AND e.kind NOT IN ('visit','stopped','late_ahead','no_code') AND e.ended_at IS NULL AND e.handled_at IS NULL`, [tenantId]);
    const none: { number: string; rider: string }[] = await this.db.query(
      `SELECT s.number, split_part(coalesce(d.full_name, s.truck_driver, 'a rider'), ' ', 1) AS rider FROM road_events e JOIN shipments s ON s.id = e.shipment_id AND s.tenant_id = $1 JOIN organisation_settings o ON o.tenant_id = $1 LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = $1
        WHERE e.tenant_id = $1 AND e.kind = 'no_code' AND (e.started_at AT TIME ZONE o.timezone)::date = (now() AT TIME ZONE o.timezone)::date ORDER BY e.started_at`, [tenantId]);
    add('look', none.length, `${many(none.length, 'delivery', 'deliveries')} closed with a photo instead of the code: ${none.slice(0, 3).map((x) => `${x.number} by ${x.rider}`).join(', ')}${none.length > 3 ? ` and ${none.length - 3} more` : ''}`, '/command-center');
    add('look', r.n, `${many(r.n, 'thing')} on the command center nobody handled`, '/command-center');
    return out;
  }
}
