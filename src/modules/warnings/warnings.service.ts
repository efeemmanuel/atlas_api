import { withFeatures } from '../analytics/rights';
/**
 * Early warnings: every morning Atlas looks at each business's own records with fixed rules (rules.ts, and "what stands out" from analytics) and lists what
 * somebody should look at. The owners are told when something serious is new. A warning closes when somebody writes what they found, or by itself when it is over.
 * Handled ones stay quiet for two weeks. Somebody a warning is about doesn't see it, and can't close it.
 */
import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { findPermission } from '../access/permissions.catalog';
import { ownersOf } from '../access/holders';
import { AnalyticsService } from '../analytics/analytics.service';
import { InsightsService } from '../analytics/insights.service';
import { NoticesService } from '../notices/notices.service';
import { AREA_OF, Hit, RULES } from './rules';
import { Area, EarlyWarning, WarningLook } from './warning.entity';
import { WarningErrors } from './warnings.errors';

const QUIET_DAYS = 14;
/** From this hour in the business's own day. */
const FROM_HOUR = 5;
const HISTORY = 100;

/**
 * "What stands out" from analytics as warnings: whose pack it belongs to, what somebody must be allowed to see, where the records are, and what to do about it.
 * Those of Logistics and Supply chain work without the Analytics pack, so they never point there.
 */
const STANDS_OUT: Record<string, { area: Area; module: string; href?: string; needs: string[]; next: string }> = {
  sales: { area: 'business', module: 'orders', needs: ['analytics.view', 'analytics.sales', 'private.prices', 'products.view', 'partners.view'], next: 'Call the customers who order less.' },
  quiet: { area: 'business', module: 'orders', needs: ['analytics.view', 'analytics.sales', 'partners.view'], next: 'Call them and ask why.' },
  margin: { area: 'business', module: 'invoices', needs: ['analytics.view', 'analytics.sales', 'private.prices', 'private.costs'], next: 'Look at your prices, and at what suppliers charge now.' },
  'below-cost': { area: 'business', module: 'invoices', needs: ['analytics.view', 'analytics.sales', 'private.prices', 'private.costs', 'products.view'], next: 'Change the price before the next order.' },
  owed: { area: 'business', module: 'invoices', needs: ['analytics.view', 'analytics.sales', 'private.prices'], next: 'Remind the customers who are late.' },
  materials: { area: 'supply_chain', module: 'production', href: '/production', needs: ['production.view', 'private.costs', 'private.prices'], next: 'Weigh the materials for one run with two people.' },
  counts: { area: 'supply_chain', module: 'counts', href: '/stock-counts', needs: ['counts.view', 'inventory.view'], next: 'See at which warehouse the counts differ.' },
  'runs-out': { area: 'supply_chain', module: 'inventory', href: '/stock', needs: ['inventory.view', 'products.view'], next: 'Order or produce more now.' },
  late: { area: 'logistics', module: 'shipments', href: '/shipments', needs: ['shipments.view'], next: 'Plan those deliveries for another hour.' },
  'per-delivery': { area: 'logistics', module: 'costs', href: '/routes', needs: ['costs.view', 'shipments.view'], next: 'Put more deliveries on one vehicle: Routes, Suggest routes.' },
};

@Injectable()
export class WarningsService {
  private readonly logger = new Logger(WarningsService.name);

  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly analytics: AnalyticsService,
    private readonly insights: InsightsService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================ looking

  /** Every business whose morning has come and that wasn't looked at today. One that fails doesn't stop the others. */
  async lookAtAll(): Promise<void> {
    const due: { id: string }[] = await this.db.query(
      `SELECT m.tenant_id AS id FROM tenant_modules m JOIN tenants t ON t.id = m.tenant_id AND t.status = 'active' JOIN organisation_settings s ON s.tenant_id = m.tenant_id LEFT JOIN early_warning_looks l ON l.tenant_id = m.tenant_id
        WHERE m.module_key = 'warnings' AND m.enabled AND extract(hour FROM now() AT TIME ZONE s.timezone) >= $1 AND (l.day IS NULL OR l.day < (now() AT TIME ZONE s.timezone)::date)`, [FROM_HOUR]);
    for (const { id } of due) await this.look(id).catch((e) => this.logger.error(`Early warnings for ${id} failed: ${e}`));
  }

  async look(tenantId: string): Promise<{ found: number; fresh: number }> {
    const c = await this.analytics.context(tenantId, 'all', {});
    const on = new Set((await this.db.query(`SELECT module_key AS k FROM tenant_modules WHERE tenant_id = $1 AND enabled`, [tenantId])).map((r: { k: string }) => r.k));
    const say = {
      cash: (n: number) => new Intl.NumberFormat('en-NG', { style: 'currency', currency: c.currency, maximumFractionDigits: 0 }).format(n),
      num: (n: number) => new Intl.NumberFormat('en-NG', { maximumFractionDigits: 1 }).format(n),
    };
    const hits: (Hit & { area: Area; feature: string })[] = [];
    for (const rule of RULES) if (on.has(rule.module)) hits.push(...(await this.db.query(rule.sql, [tenantId, c.today, c.timezone])).map((r: unknown) => ({ ...rule.hit(r, say), area: AREA_OF[rule.module], feature: rule.module })));
    // Looked at as somebody who may see everything the business uses; who may read each warning is decided when it is shown.
    // The analytics figures are worked out for every pack here; the Analytics pack is what opens their screens.
    const everything = withFeatures({ has: () => true }, new Set<string>([...(on as Set<string>), 'analytics']), (k) => findPermission(k)?.module);
    const f = await this.analytics.figures(everything, c);
    for (const i of await this.insights.of(everything, c, f.now, f.before)) {
      const w = STANDS_OUT[i.key];
      const routes = w?.href !== '/routes' || on.has('routes');
      // Goods missing has its own, sharper rules above.
      if (w && on.has(w.module) && (i.tone === 'bad' || i.tone === 'warn')) hits.push({ key: i.key, tone: i.tone, title: i.text, why: i.why, next: routes ? w.next : 'Give more deliveries to one driver.', area: w.area, href: !routes ? '/today' : w.href ?? `/analytics?tab=${i.tab}`, needs: w.needs, feature: w.module });
    }

    const fresh = await this.db.transaction(async (m) => {
      // One look at a time per business.
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`warnings:${tenantId}`]);
      const repo = m.getRepository(EarlyWarning), now = new Date();
      const open = await repo.findBy({ tenantId, status: 'open' });
      const quiet = new Set((await m.query(`SELECT key FROM early_warnings WHERE tenant_id = $1 AND status = 'handled' AND closed_at > now() - make_interval(days => $2)`, [tenantId, QUIET_DAYS])).map((r: { key: string }) => r.key));
      const added: typeof hits = [];
      for (const h of hits) {
        const was = open.find((o) => o.key === h.key);
        const what = { area: h.area, feature: h.feature, tone: h.tone, title: h.title.slice(0, 300), why: h.why.slice(0, 700), next: h.next, href: h.href, needs: h.needs, branchId: h.branchId ?? null, aboutUserId: h.aboutUserId ?? null, lastSeenAt: now };
        if (was) await repo.update(was.id, what);
        else if (!quiet.has(h.key)) { await repo.insert({ tenantId, key: h.key, ...what }); added.push(h); }
      }
      for (const o of open) if (!hits.some((h) => h.key === o.key)) await repo.update(o.id, { status: 'gone', closedAt: now });
      await m.getRepository(WarningLook).upsert({ tenantId, day: c.today, lookedAt: now }, ['tenantId']);
      return added;
    });
    const serious = fresh.filter((h) => h.tone === 'bad');
    if (serious.length) await this.notices.tell(tenantId, await ownersOf(this.db, tenantId), { title: serious.length === 1 ? serious[0].title : `${serious.length} new early warnings`, detail: serious.length === 1 ? serious[0].why : serious.map((h) => h.title).join(' '), href: '/warnings', email: true });
    return { found: hits.length, fresh: fresh.length };
  }

  // ================================================================ reading and closing

  async list(user: AuthUser, q: { status?: 'open' | 'closed'; branchId?: string }) {
    const { where, params } = await this.mine(user, q.branchId);
    const from = `FROM early_warnings w LEFT JOIN branches b ON b.id = w.branch_id AND b.tenant_id = w.tenant_id WHERE ${where}`;
    const [data, [counts], [look]] = await Promise.all([
      this.db.query(
        `SELECT w.id, w.area, w.tone, w.title, w.why, w.next, w.href, w.status, w.first_seen_at AS "firstSeenAt", w.closed_at AS "closedAt", w.note, b.name AS branch,
                coalesce((SELECT full_name FROM users WHERE id = w.handled_by AND tenant_id = w.tenant_id), (SELECT full_name FROM platform_admins WHERE id = w.handled_by)) AS "handledBy"
           ${from} AND w.status ${q.status === 'closed' ? `<> 'open' ORDER BY w.closed_at DESC` : `= 'open' ORDER BY w.tone, w.first_seen_at DESC`}, w.id LIMIT ${HISTORY}`, params),
      this.db.query(`SELECT count(*) FILTER (WHERE w.status = 'open')::int AS open, count(*) FILTER (WHERE w.status = 'open' AND w.tone = 'bad')::int AS bad, count(*) FILTER (WHERE w.status = 'handled' AND w.closed_at > now() - interval '30 days')::int AS handled ${from}`, params),
      this.db.query(`SELECT looked_at AS at FROM early_warning_looks WHERE tenant_id = $1`, [user.tenantId]),
    ]);
    return { data, counts, lookedAt: look?.at ?? null };
  }

  async handle(user: AuthUser, id: string, note: string) {
    const { where, params } = await this.mine(user);
    const [w]: { id: string; title: string; status: string }[] = await this.db.query(`SELECT w.id, w.title, w.status FROM early_warnings w WHERE ${where} AND w.id = $${params.push(id)}`, params);
    if (!w) throw WarningErrors.notFound();
    // Even somebody who runs the business can't close what is about their own records.
    const r = await this.db.getRepository(EarlyWarning).createQueryBuilder().update().set({ status: 'handled', closedAt: () => 'now()', handledBy: user.userId, note })
      .where(`id = :id AND tenant_id = :t AND status = 'open'`, { id, t: user.tenantId }).andWhere('(about_user_id IS NULL OR about_user_id <> :u)', { u: user.userId }).execute();
    if (!r.affected) throw w.status === 'open' ? WarningErrors.aboutYou() : WarningErrors.closed();
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'warning.handled', entityType: 'early_warning', entityId: id, details: { title: w.title, note } });
    return { id };
  }

  /** Only warnings whose figures this person may see, in their branches, and not about themselves. */
  private async mine(user: AuthUser, branchId?: string) {
    const access = await this.access.getAccess(user.tenantId, user.userId);
    const scope = access.get('warnings.view') ?? [];
    const owner = (await ownersOf(this.db, user.tenantId)).includes(user.userId);
    const all = [...access].filter(([, s]) => s === 'all').map(([k]) => k), some = [...access.keys()];
    const params: unknown[] = [user.tenantId, scope === 'all' ? null : scope, JSON.stringify(all), JSON.stringify(some), owner ? null : user.userId, branchId ?? null];
    // About the whole business: every permission it needs has to hold everywhere.
    // A pack that was switched off since the last look: its warnings don't show.
    const on = `EXISTS (SELECT 1 FROM tenant_modules x WHERE x.tenant_id = $1 AND x.enabled AND x.module_key = CASE w.area WHEN 'logistics' THEN 'shipments' WHEN 'supply_chain' THEN 'inventory' ELSE x.module_key END)`;
    // And the feature it comes from must be on.
    const fed = `(w.feature = '' OR EXISTS (SELECT 1 FROM tenant_modules f WHERE f.tenant_id = $1 AND f.enabled AND f.module_key = w.feature))`;
    const where = `${on} AND ${fed} AND w.tenant_id = $1 AND ($2::uuid[] IS NULL OR w.branch_id = ANY($2)) AND w.needs <@ (CASE WHEN w.branch_id IS NULL THEN $3::jsonb ELSE $4::jsonb END) AND ($5::uuid IS NULL OR w.about_user_id IS DISTINCT FROM $5) AND ($6::uuid IS NULL OR w.branch_id IS NULL OR w.branch_id = $6)`;
    return { where, params };
  }
}
