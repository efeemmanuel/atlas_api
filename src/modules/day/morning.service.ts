/**
 * The morning message: what the owners should know before the day starts. "12 deliveries today, 3 have no rider, and Musa still has yesterday's cash."
 * In the app and by email, once a day from the hour the business chose until noon. Plain counts from the records, no AI, so it also comes without one. Ask Atlas shows the same lines.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { ownersOf } from '../access/holders';
import { plus } from '../billing/days';
import { cash } from '../cash/collect';
import { MessagingService } from '../integrations/senders.service';
import { NoticesService } from '../notices/notices.service';
import { escape } from '../templates/design';
import { mail } from '../templates/mail';
import { ridersOf } from './close';

export interface BriefLine { text: string; href: string; /** Something to do about it. */ act: boolean }

const many = (n: number, one: string, more: string) => `${n.toLocaleString('en-NG')} ${n === 1 ? one : more}`;

@Injectable()
export class MorningService {
  private readonly logger = new Logger(MorningService.name);

  constructor(private readonly db: DataSource, private readonly notices: NoticesService, private readonly messaging: MessagingService, private readonly config: ConfigService) {}

  async tellAll(): Promise<number> {
    const due: { id: string; day: string }[] = await this.db.query(
      `SELECT s.tenant_id AS id, (now() AT TIME ZONE s.timezone)::date::text AS day FROM organisation_settings s JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active' LEFT JOIN morning_messages e ON e.tenant_id = s.tenant_id
        WHERE coalesce((s.settings->>'morningMessage')::boolean, true) AND extract(hour FROM now() AT TIME ZONE s.timezone) BETWEEN coalesce((s.settings->>'morningAt')::int, 7) AND 11 AND (e.day IS NULL OR e.day < (now() AT TIME ZONE s.timezone)::date)`);
    let sent = 0;
    for (const x of due) {
      // Taken first: a server that stops now skips a day, but nobody reads it twice.
      const taken = await this.db.query(`INSERT INTO morning_messages (tenant_id, day) VALUES ($1, $2) ON CONFLICT (tenant_id) DO UPDATE SET day = excluded.day WHERE morning_messages.day < excluded.day RETURNING tenant_id`, [x.id, x.day]);
      if (taken.length && (await this.tell(x.id).catch((e) => void this.logger.error(`The morning message of ${x.id} failed: ${e}`)))) sent++;
    }
    return sent;
  }

  async tell(tenantId: string): Promise<boolean> {
    const lines = await this.lines(tenantId);
    if (!lines.length) return false;
    const owners = await ownersOf(this.db, tenantId);
    const [{ to }] = await this.db.query(`SELECT CASE WHEN coalesce((settings->>'askAtlas')::boolean, true) THEN '/ask' ELSE '/dashboard' END AS "to" FROM organisation_settings WHERE tenant_id = $1`, [tenantId]);
    await this.notices.tell(tenantId, owners, { title: `Good morning. ${lines[0].text}`, detail: lines.slice(1).map((l) => `${l.text}.`).join(' '), href: to });
    const web = (this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001').replace(/\/$/, '');
    const html = `<ul style="margin:0;padding-left:18px">${lines.map((l) => `<li style="margin:4px 0"><a href="${web}${l.href}">${escape(l.text)}</a></li>`).join('')}</ul>`;
    const people: { name: string; email: string }[] = await this.db.query(`SELECT full_name AS name, email FROM users WHERE tenant_id = $1 AND status = 'active' AND id = ANY($2::uuid[])`, [tenantId, owners]);
    for (const p of people) {
      const m = await mail(this.db, tenantId, 'morning', { name: p.name, lines: html, link: `${web}${to}` });
      await this.messaging.emailLater(tenantId, p.email, m.subject, m.html);
    }
    return true;
  }

  /** For the whole business, so only for its owners. */
  async lines(tenantId: string): Promise<BriefLine[]> {
    const out: BriefLine[] = [];
    const add = (n: number, text: string, href: string, act = true) => { if (n) out.push({ text, href, act }); };
    const [s] = await this.db.query(
      `SELECT o.currency, coalesce((o.settings->>'closeDay')::boolean, true) AS close, count(*) FILTER (WHERE s.expected_delivery_to = d.today AND s.status <> 'cancelled')::int AS today, count(*) FILTER (WHERE s.expected_delivery_to = d.today AND s.status = 'delivered')::int AS done,
              count(*) FILTER (WHERE s.status = 'draft' AND (s.expected_delivery_to IS NULL OR s.expected_delivery_to <= d.today))::int AS nobody, count(*) FILTER (WHERE s.expected_delivery_to < d.today AND s.status IN ('draft','assigned','ready','dispatched','in_transit'))::int AS late,
              count(*) FILTER (WHERE s.status = 'delivery_failed')::int AS failed, (SELECT count(*)::int FROM delivery_requests r WHERE r.tenant_id = $1 AND r.status = 'waiting') AS requests,
              (SELECT count(DISTINCT i.customer_partner_id)::int FROM sales_invoices i WHERE i.tenant_id = $1 AND i.status = 'open' AND i.total > i.paid AND i.due_on < d.today) AS debtors, (SELECT coalesce(sum(i.total - i.paid), 0)::float8 FROM sales_invoices i WHERE i.tenant_id = $1 AND i.status = 'open' AND i.due_on < d.today) AS debt
         FROM organisation_settings o CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE o.timezone)::date AS today) d LEFT JOIN shipments s ON s.tenant_id = o.tenant_id WHERE o.tenant_id = $1 GROUP BY o.currency, o.settings, d.today`, [tenantId]);
    if (!s) return out;
    const m = (n: number) => cash(n, s.currency), holders = (await ridersOf(this.db, tenantId)).filter((r) => r.cash > 0 || r.short > 0).map((r) => ({ who: r.who, has: plus(r.cash, r.short) })).sort((a, b) => b.has - a.has);
    add(s.today, `${many(s.today, 'delivery', 'deliveries')} for today${s.done ? `, ${s.done} done already` : ''}`, '/today', false);
    add(s.nobody, `${many(s.nobody, 'delivery has', 'deliveries have')} no rider yet`, '/today?show=unassigned');
    add(s.requests, `${many(s.requests, 'request of a client waits', 'requests of clients wait')} for your answer`, '/today/requests');
    add(s.late, `${many(s.late, 'delivery was', 'deliveries were')} due before today and not done`, '/today?show=late');
    add(s.failed, `${many(s.failed, 'failed delivery is', 'failed deliveries are')} still with a rider`, '/shipments?status=delivery_failed');
    // The three who hold most, by name; the rest as a number.
    add(holders.length, `${m(holders.reduce((n, r) => plus(n, r.has), 0))} in cash is not in the office: ${holders.slice(0, 3).map((r) => `${r.who} ${m(r.has)}`).join(', ')}${holders.length > 3 ? ` and ${holders.length - 3} more` : ''}`, s.close ? '/today/close' : '/today/cash');
    add(s.debtors, `${many(s.debtors, 'client is', 'clients are')} late to pay ${m(s.debt)}`, '/invoices');
    return out;
  }
}
