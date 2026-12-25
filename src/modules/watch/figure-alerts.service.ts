/**
 * Alerts people set themselves on any figure, their business's own ones included.
 *
 * Every 15 minutes each alert is worked out as the person who set it, so it never tells them more than they may see.
 * "Above" on today, this week or this month is told as soon as it is passed. "Below", "rise" and "fall" on those are
 * judged when the period is over (yesterday, last week, last month), since a day that has just begun is always low.
 * On the last 7 or 30 days, everything is judged as it is now. Each alert tells once per period.
 */
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService, BranchScope } from '../access/access.service';
import { findPermission } from '../access/permissions.catalog';
import { AnalyticsService } from '../analytics/analytics.service';
import { CustomFiguresService } from '../analytics/custom/custom-figures.service';
import { MeasureKey, MEASURES, maySee } from '../analytics/measures';
import { AccessMap, withFeatures } from '../analytics/rights';
import { MessagingService } from '../integrations/senders.service';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import { FigureAlert, FigureAlertHit, Test, Window } from './figure-alert.entity';
import { FigureAlertDto, UpdateFigureAlertDto } from './figure-alerts.dto';

const MAX_PER_PERSON = 30;
/** The figures' names, as the screens show them. */
const NAMES: Record<string, string> = { orders: 'Orders', cancelled: 'Cancelled orders', units: 'Units sold', orderValue: 'Order value', discounts: 'Discounts', invoiced: 'Charged', paid: 'Paid', goodsCost: 'Cost of goods', unknownCost: 'Charged, cost unknown', profit: 'Profit on goods', delivered: 'Deliveries', late: 'Late deliveries', failed: 'Failed deliveries', deliveryCosts: 'Delivery costs', service: 'Vehicle service', made: 'Units made', bought: 'Units received', missing: 'Units missing', damaged: 'Units damaged', found: 'Units found', missingValue: 'Missing, in money', damagedValue: 'Damaged, in money', foundValue: 'Found, in money', extraMaterials: 'Material above the recipe', unvalued: 'Units lost, cost unknown', counts: 'Counts by two people', countsDiffered: 'Counted differently' };
const MONEY = new Set(['orderValue', 'discounts', 'invoiced', 'paid', 'goodsCost', 'unknownCost', 'profit', 'deliveryCosts', 'service', 'missingValue', 'damagedValue', 'foundValue', 'extraMaterials']);
const WORDS: Record<Window, [string, string]> = { today: ['today', 'yesterday'], week: ['this week', 'last week'], month: ['this month', 'last month'], '7d': ['in the last 7 days', 'in the last 7 days'], '30d': ['in the last 30 days', 'in the last 30 days'] };

const day = (d: Date) => d.toISOString().slice(0, 10);
const add = (iso: string, days: number) => day(new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000));

/** The days an alert looks at, and the name of that period (so it tells once per period). */
export function periodOf(window: Window, test: Test, today: string): { from: string; to: string; key: string; done: boolean } {
  const live = test === 'above' || window === '7d' || window === '30d';
  if (window === '7d') return { from: add(today, -6), to: today, key: today, done: false };
  if (window === '30d') return { from: add(today, -29), to: today, key: today, done: false };
  if (window === 'today') return live ? { from: today, to: today, key: today, done: false } : { from: add(today, -1), to: add(today, -1), key: add(today, -1), done: true };
  if (window === 'week') {
    const monday = add(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
    return live ? { from: monday, to: today, key: `w${monday}`, done: false } : { from: add(monday, -7), to: add(monday, -1), key: `w${add(monday, -7)}`, done: true };
  }
  const first = `${today.slice(0, 7)}-01`;
  if (live) return { from: first, to: today, key: today.slice(0, 7), done: false };
  const lastFirst = `${add(first, -1).slice(0, 7)}-01`;
  return { from: lastFirst, to: add(first, -1), key: lastFirst.slice(0, 7), done: true };
}

/** Whether it fires. Rise and fall need something before to compare with. */
export function fires(test: Test, value: number, now: number | null, before: number | null): boolean {
  if (now === null) return false;
  if (test === 'above') return now > value;
  if (test === 'below') return now < value;
  if (!before) return false;
  const pct = ((now - before) / Math.abs(before)) * 100;
  return test === 'rise' ? pct >= value : -pct >= value;
}

@Injectable()
export class FigureAlertsService {
  private readonly logger = new Logger(FigureAlertsService.name);

  constructor(
    @InjectRepository(FigureAlert) private readonly repo: Repository<FigureAlert>,
    @InjectRepository(FigureAlertHit) private readonly hits: Repository<FigureAlertHit>,
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly analytics: AnalyticsService,
    private readonly custom: CustomFiguresService,
    private readonly notices: NoticesService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
  ) {}

  mine(user: AuthUser) {
    return this.repo.find({ where: { tenantId: user.tenantId, userId: user.userId }, order: { createdAt: 'DESC' } });
  }

  async history(user: AuthUser, id: string) {
    await this.get(user, id);
    return this.hits.find({ where: { tenantId: user.tenantId, alertId: id }, order: { firedAt: 'DESC' }, take: 50 });
  }

  async create(user: AuthUser, dto: FigureAlertDto) {
    if ((await this.repo.count({ where: { tenantId: user.tenantId, userId: user.userId } })) >= MAX_PER_PERSON) throw new BadRequestException({ code: 'TOO_MANY_ALERTS', message: `One person can have at most ${MAX_PER_PERSON} alerts.` });
    await this.mayWatch(user, dto.figure, dto.test, dto.value);
    const a = await this.repo.save(this.repo.create({ ...dto, branchId: dto.branchId ?? null, tenantId: user.tenantId, userId: user.userId }));
    await this.record(user, 'figure_alert.created', a);
    return { ...a, now: await this.reading(a).catch(() => null) };
  }

  async update(user: AuthUser, id: string, dto: UpdateFigureAlertDto) {
    const a = await this.get(user, id);
    const next = { ...a, ...Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)) } as FigureAlert;
    await this.mayWatch(user, next.figure, next.test, next.value);
    // A changed rule may tell again in this period.
    const changed = (['figure', 'window', 'test', 'value', 'branchId'] as const).some((k) => dto[k] !== undefined && dto[k] !== a[k]);
    await this.repo.save({ ...next, firedFor: changed ? null : a.firedFor });
    await this.record(user, 'figure_alert.updated', next);
    return this.get(user, id);
  }

  async remove(user: AuthUser, id: string) {
    const a = await this.get(user, id);
    await this.hits.delete({ tenantId: user.tenantId, alertId: a.id });
    await this.repo.delete(a.id);
    await this.record(user, 'figure_alert.removed', a);
  }

  /** What it sees now, without telling anybody. */
  async peek(user: AuthUser, id: string) {
    return this.reading(await this.get(user, id));
  }

  async checkMine(user: AuthUser, id: string) {
    return this.check(await this.get(user, id));
  }

  // ================================================================ the check

  async runAll() {
    const due: FigureAlert[] = await this.repo
      .createQueryBuilder('a')
      .innerJoin('tenants', 't', "t.id = a.tenant_id AND t.status = 'active'")
      .innerJoin('tenant_modules', 'm', "m.tenant_id = a.tenant_id AND m.module_key = 'analytics' AND m.enabled")
      .where('a.active')
      .getMany();
    for (const a of due) await this.check(a).catch((e) => this.logger.error(`Alert ${a.id} failed: ${e}`));
  }

  async check(a: FigureAlert) {
    const r = await this.reading(a);
    await this.repo.update(a.id, { checkedAt: new Date(), lastValue: r?.now ?? null });
    if (!r || !r.fires || a.firedFor === r.period.key) return false;
    const message = `${a.name}: ${r.say(r.now!)} ${WORDS[a.window][r.period.done ? 1 : 0]}${a.test === 'rise' || a.test === 'fall' ? `, against ${r.say(r.before ?? 0)} before` : ''}.`;
    // Claim the period first, so two checks at once tell only once.
    const claimed = await this.repo.createQueryBuilder().update().set({ firedFor: r.period.key, firedAt: new Date() }).where('id = :id AND (fired_for IS DISTINCT FROM :k)', { id: a.id, k: r.period.key }).execute();
    if (!claimed.affected) return false;
    await this.hits.insert({ tenantId: a.tenantId, alertId: a.id, period: r.period.key, value: r.now!, before: r.before, message: message.slice(0, 300) });
    await this.notices.tell(a.tenantId, [a.userId], { title: message.slice(0, 160), detail: `You asked to be told when ${r.figureName} ${this.rule(a, r.say)}.`, href: '/analytics?tab=alerts', email: a.email });
    if (a.sms) {
      const [u] = await this.db.query(`SELECT phone FROM users WHERE id = $1 AND tenant_id = $2 AND status = 'active'`, [a.userId, a.tenantId]);
      if (u?.phone) await this.messaging.sms(a.tenantId, u.phone, `Atlas: ${message}`.slice(0, 300));
    }
    return true;
  }

  /** The figure as the person who set it sees it, for the period it looks at. Null = they may no longer see it. */
  private async reading(a: FigureAlert) {
    const held = await this.held(a.tenantId, a.userId);
    if (!held) return null;
    const [s] = await this.db.query(`SELECT (now() AT TIME ZONE timezone)::date::text AS today FROM organisation_settings WHERE tenant_id = $1`, [a.tenantId]);
    const period = periodOf(a.window, a.test, s.today);
    const c = await this.analytics.context(a.tenantId, held.scope, { from: period.from, to: period.to, branchId: a.branchId ?? undefined, against: 'before' });
    const money = (n: number) => new Intl.NumberFormat('en-NG', { style: 'currency', currency: c.currency, currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0 }).format(n);
    const plain = (n: number) => new Intl.NumberFormat('en-NG', { maximumFractionDigits: 1 }).format(n);
    let got: { name: string; money: boolean; percent: boolean; now: number | null; before: number | null } | null = null;
    if (a.figure.startsWith('c:')) {
      const f = await this.custom.one(a.figure.slice(2), held.access, c);
      if (f) got = { name: f.name, money: f.kind === 'money', percent: f.kind === 'percent', now: f.now, before: f.before };
    } else if (a.figure in MEASURES && maySee(held.access, a.figure as MeasureKey)) {
      const key = a.figure as MeasureKey;
      const f = await this.analytics.figures(held.access, c, [key]);
      got = { name: (NAMES[key] ?? key).toLowerCase(), money: MONEY.has(key), percent: false, now: (f.now as Record<string, number>)[key] ?? 0, before: (f.before as Record<string, number>)[key] ?? 0 };
    }
    if (!got) return null;
    const say = (n: number) => (got!.money ? money(n) : got!.percent ? `${plain(n)}%` : plain(n));
    return { period, now: got.now, before: got.before, fires: fires(a.test, a.value, got.now, got.before), say, figureName: got.name };
  }

  private rule(a: FigureAlert, say: (n: number) => string) {
    return a.test === 'above' ? `goes above ${say(a.value)}` : a.test === 'below' ? `is below ${say(a.value)}` : a.test === 'rise' ? `rises by ${a.value}% or more` : `falls by ${a.value}% or more`;
  }

  /** What somebody may see, with the features that are on; null when they can't see analytics at all. */
  private async held(tenantId: string, userId: string): Promise<{ access: AccessMap; scope: BranchScope } | null> {
    const [map, on] = await Promise.all([this.access.getAccess(tenantId, userId), this.settings.enabledModules(tenantId)]);
    const access = withFeatures(map, new Set(on), (k) => findPermission(k)?.module);
    const scope = map.get('analytics.view');
    return scope && access.has('analytics.view') ? { access, scope } : null;
  }

  private async mayWatch(user: AuthUser, figure: string, test: Test, value: number) {
    if ((test === 'rise' || test === 'fall') && value <= 0) throw new BadRequestException({ code: 'ALERT_INVALID', message: 'Give the rise or fall as a percentage above 0.' });
    const held = await this.held(user.tenantId, user.userId);
    if (!held) throw new BadRequestException({ code: 'ALERT_INVALID', message: 'You need to see analytics to set an alert.' });
    const ok = figure.startsWith('c:') ? (await this.custom.list(user.tenantId, held.access)).some((f) => `c:${f.id}` === figure && f.visible) : figure in MEASURES && maySee(held.access, figure as MeasureKey);
    if (!ok) throw new BadRequestException({ code: 'ALERT_INVALID', message: 'That figure is hidden from you, its feature is switched off, or it no longer exists.' });
  }

  private async get(user: AuthUser, id: string) {
    const a = await this.repo.findOne({ where: { id, tenantId: user.tenantId, userId: user.userId } });
    if (!a) throw new NotFoundException({ code: 'ALERT_NOT_FOUND', message: 'That alert was not found.' });
    return a;
  }

  private record(user: AuthUser, action: string, a: FigureAlert) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'figure_alert', entityId: a.id, details: { name: a.name, figure: a.figure, window: a.window, test: a.test, value: a.value } });
  }
}
