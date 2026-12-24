/**
 * SurpriseService: counts nobody can prepare for.
 *
 * At the start of a month Atlas draws the moments for each warehouse with goods in it (working hours, Monday to Saturday) and tells nobody, not even
 * the owners: there is no screen for them. When one comes, a blind count starts for a few products and one person, both picked by chance. Products that
 * lost goods lately, or weren't counted for long, come up more often. The owners hear it when nobody could count, when it isn't counted within
 * some hours, and when goods turn out to be missing.
 */
import { Injectable, Logger } from '@nestjs/common';
import { randomInt } from 'crypto';
import { DataSource } from 'typeorm';
import { Holder, holdersOf, ownersOf } from '../access/holders';
import { CountsService } from '../counts/counts.service';
import { CountersService } from '../custody/counters.service';
import { NoticesService } from '../notices/notices.service';
import { DEFAULT_OPERATIONAL_SETTINGS } from '../settings/entities/organisation-settings.entity';
import { SettingsService } from '../settings/settings.service';
import { SurpriseCount } from './protection.entity';

const FROM = 8, UNTIL = 16; // the last one starts before four, so there is time to count
const LATE_HOURS = 4;
interface Place { id: string; branchId: string; name: string }
interface Local { year: number; month: number; day: number; hour: number; weekday: number }

@Injectable()
export class SurpriseService {
  private readonly logger = new Logger(SurpriseService.name);

  constructor(
    private readonly db: DataSource,
    private readonly settings: SettingsService,
    private readonly counts: CountsService,
    private readonly counters: CountersService,
    private readonly notices: NoticesService,
  ) {}

  /** Every few minutes. */
  async tick(now = new Date()): Promise<void> {
    const tenants: { id: string; zone: string; per: number | null; products: number | null }[] = await this.db.query(
      `SELECT tenant_id AS id, timezone AS zone, (settings->>'surpriseCounts')::int AS per, (settings->>'surpriseProducts')::int AS products FROM organisation_settings
        WHERE (settings->>'surpriseCounts')::int > 0 AND EXISTS (SELECT 1 FROM tenants t WHERE t.id = tenant_id AND t.status::text = 'active')`);
    for (const t of tenants) {
      try {
        if (!(await this.settings.isModuleEnabled(t.id, 'counts'))) continue;
        await this.plan(t.id, t.zone, t.per!, now);
        await this.startDue(t.id, t.zone, t.products ?? DEFAULT_OPERATIONAL_SETTINGS.surpriseProducts, now);
      } catch (e) {
        this.logger.error(`Surprise counts of ${t.id}: ${(e as Error).message}`);
      }
    }
    await this.follow(now);
  }

  /** The rule changed: what is still to come this month is drawn again. */
  async redraw(tenantId: string) {
    await this.db.getRepository(SurpriseCount).delete({ tenantId, status: 'planned' });
  }

  private async plan(tenantId: string, zone: string, per: number, now: Date) {
    const here = local(now, zone), month = `${here.year}-${String(here.month).padStart(2, '0')}`;
    const places: { id: string }[] = await this.db.query(
      `SELECT l.id FROM locations l WHERE l.tenant_id = $1 AND l.status = 'active' AND EXISTS (SELECT 1 FROM stock_balances b WHERE b.tenant_id = $1 AND b.location_id = l.id AND b.on_hand > 0)
          AND NOT EXISTS (SELECT 1 FROM surprise_counts s WHERE s.tenant_id = $1 AND s.location_id = l.id AND s.month = $2)`, [tenantId, month]);
    if (!places.length) return;
    const days = new Date(Date.UTC(here.year, here.month, 0)).getUTCDate();
    const left = Array.from({ length: days - here.day + 1 }, (_, i) => here.day + i).filter((d) => new Date(Date.UTC(here.year, here.month - 1, d)).getUTCDay() !== 0 && (d > here.day || here.hour < UNTIL - 1));
    if (!left.length) return;
    const many = Math.max(1, Math.round((per * (days - here.day + 1)) / days));
    for (const l of places) {
      const free = [...left];
      for (let i = 0; i < many && free.length; i++) {
        const [day] = free.splice(randomInt(free.length), 1);
        const first = day === here.day ? Math.max(FROM, here.hour + 1) : FROM;
        await this.db.getRepository(SurpriseCount).save({ tenantId, locationId: l.id, month, dueAt: atLocal(here.year, here.month, day, first * 60 + randomInt((UNTIL - first) * 60), zone) });
      }
    }
  }

  private async startDue(tenantId: string, zone: string, products: number, now: Date) {
    const repo = this.db.getRepository(SurpriseCount);
    const due: SurpriseCount[] = await repo.createQueryBuilder('s').where(`s.tenantId = :tenantId AND s.status = 'planned' AND s.dueAt <= :now`, { tenantId, now }).orderBy('s.dueAt').getMany();
    const here = local(now, zone);
    // Atlas was down when it was due, and it is evening now: it waits for the next working hours.
    if (here.weekday === 0 || here.hour < FROM || here.hour >= UNTIL + 1) return;
    for (const s of due) {
      // Claimed first, so it can never start twice.
      if (!(await repo.update({ id: s.id, status: 'planned' }, { status: 'started' })).affected) continue;
      const why = await this.startOne(s, products);
      if (why) await repo.update({ id: s.id }, { status: 'skipped', note: why });
    }
  }

  /** Null, or why it couldn't. */
  private async startOne(s: SurpriseCount, products: number): Promise<string | null> {
    const [place]: Place[] = await this.db.query(`SELECT id, branch_id AS "branchId", name FROM locations WHERE id = $1 AND status = 'active'`, [s.locationId]);
    if (!place) return 'The warehouse is closed.';
    const picked: { id: string }[] = await this.db.query(
      `SELECT x.id FROM (
         SELECT p.id, 1 + 3 * least(1, coalesce((SELECT sum(-m.quantity) FROM stock_movements m WHERE m.tenant_id = $1 AND m.location_id = $2 AND m.product_id = p.id AND m.type::text = 'adjustment' AND m.quantity < 0 AND m.occurred_at > now() - interval '90 days'), 0))
                + least(3, extract(epoch FROM now() - coalesce((SELECT max(c.submitted_at) FROM stock_counts c JOIN stock_count_lines n ON n.count_id = c.id WHERE c.tenant_id = $1 AND c.location_id = $2 AND n.product_id = p.id), now() - interval '90 days')) / 2592000) AS weight
           FROM products p WHERE p.tenant_id = $1 AND EXISTS (SELECT 1 FROM stock_balances b WHERE b.tenant_id = $1 AND b.location_id = $2 AND b.product_id = p.id AND b.on_hand > 0)
            AND NOT EXISTS (SELECT 1 FROM stock_counts c JOIN stock_count_lines n ON n.count_id = c.id WHERE c.tenant_id = $1 AND c.location_id = $2 AND c.status IN ('counting', 'submitted') AND n.product_id = p.id)) x
        ORDER BY -ln(1 - random()) / x.weight LIMIT ${Number(products)}`, [s.tenantId, place.id]);
    if (!picked.length) return 'Nothing to count, or it is all being counted already.';
    const who = await this.pick(s.tenantId, place);
    if (!who) {
      await this.notices.tell(s.tenantId, await ownersOf(this.db, s.tenantId), { title: `A surprise count at ${place.name} could not start`, detail: 'Nobody here may count stock, or everyone who may is away.', href: '/settings?tab=protection', email: true });
      return 'Nobody could count.';
    }
    try {
      const c = await this.counts.startSurprise(s.tenantId, place, picked.map((p) => p.id), who.id);
      await this.db.getRepository(SurpriseCount).update({ id: s.id }, { countId: c.id });
      return null;
    } catch (e) {
      this.logger.warn(`Surprise count at ${place.id}: ${(e as Error).message}`);
      return (e as Error).message.slice(0, 200);
    }
  }

  /** By chance, but not whoever did the last one here, when somebody else can. */
  private async pick(tenantId: string, place: Place): Promise<Holder | null> {
    const away = await this.counters.away(this.db.manager, tenantId);
    let people = (await holdersOf(this.db, tenantId, 'counts.fill', place.branchId)).filter((p) => !away.has(p.id));
    const [last] = await this.db.query(`SELECT counter_ids[1] AS id FROM stock_counts WHERE tenant_id = $1 AND location_id = $2 AND surprise ORDER BY created_at DESC LIMIT 1`, [tenantId, place.id]);
    if (last && people.length > 1) people = people.filter((p) => p.id !== last.id);
    return people.length ? people[randomInt(people.length)] : null;
  }

  /** Not counted in time, or goods missing: each told once. */
  private async follow(now: Date) {
    const rows: { id: string; tenantId: string; countId: string; number: string; status: string; place: string; who: string | null; late: boolean; short: number }[] = await this.db.query(
      `SELECT s.id, s.tenant_id AS "tenantId", c.id AS "countId", c.number, c.status, l.name AS place, (SELECT string_agg(u.full_name, ', ') FROM users u WHERE u.id = ANY(c.counter_ids)) AS who,
              (c.status = 'counting' AND c.submitted_at IS NULL AND s.told_at IS NULL AND c.created_at < $1::timestamptz - interval '${LATE_HOURS} hours') AS late,
              CASE WHEN c.status IN ('submitted', 'approved') THEN (SELECT count(*)::int FROM stock_count_lines n WHERE n.count_id = c.id AND n.counted < n.expected) ELSE 0 END AS short
         FROM surprise_counts s JOIN stock_counts c ON c.id = s.count_id JOIN locations l ON l.id = c.location_id
        WHERE s.status = 'started' AND NOT s.short_told AND c.status <> 'cancelled' AND c.created_at > $1::timestamptz - interval '30 days'`, [now]);
    for (const r of rows.filter((x) => x.late || x.short)) {
      await this.db.getRepository(SurpriseCount).update({ id: r.id }, r.short ? { shortTold: true } : { toldAt: now });
      const owners = await ownersOf(this.db, r.tenantId), href = `/stock-counts/sheets/${r.countId}`;
      if (r.short) await this.notices.tell(r.tenantId, owners, { title: `Goods are missing in the surprise count at ${r.place}`, detail: `${r.number}: ${r.short} ${r.short === 1 ? 'line is' : 'lines are'} short.`, href, email: true });
      else await this.notices.tell(r.tenantId, owners, { title: `The surprise count at ${r.place} isn't done`, detail: `${r.who ?? 'Nobody'} was asked ${LATE_HOURS} hours ago to count ${r.number}.`, href, email: true });
    }
  }
}

/** The clock on the wall in that zone. */
function local(at: Date, timeZone: string): Local {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return { year: p.year, month: p.month, day: p.day, hour: p.hour, weekday: new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() };
}

/** The moment when that clock shows this day and minute. */
function atLocal(year: number, month: number, day: number, minute: number, zone: string): Date {
  const wanted = Date.UTC(year, month - 1, day, 0, minute), seen = local(new Date(wanted), zone);
  return new Date(wanted - (Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, minute % 60) - wanted));
}
