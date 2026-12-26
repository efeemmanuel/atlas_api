/**
 * AlertsService: warns the right people early.
 *
 * How alerts appear:
 *   - when Proof of delivery records a shortage (raiseShortage)
 *   - the check (runChecks): late deliveries, vehicle services/documents due,
 *     driver licences due. It runs every hour for every business, and on demand.
 *
 * One open alert per condition (dedupe key, enforced by a partial unique index). When a check finds
 * the condition gone, the open alert closes itself as "resolved".
 * Nothing here can break the work that triggered it: every hook catches and logs its own errors.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Not, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { ListAlertsQuery, UpdateAlertRulesDto } from './dto/alert.dto';
import { Alert, AlertEvent, AlertRule, AlertRules, AlertRuleSettings, AlertSeverity, AlertStatus, DEFAULT_ALERT_RULES } from './alert.entity';
import { AlertErrors } from './alerts.errors';
import { displayDate } from '../drivers/drivers.errors';

const withoutUndefined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
const qty = (n: number) => Number(n.toFixed(3)).toLocaleString('en');
const addDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

export interface NewAlert {
  rule: AlertRule;
  severity?: AlertSeverity;
  title: string;
  message: string;
  entityType: string;
  entityId: string;
  branchId: string | null;
  dedupeKey: string;
}

@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Alert) private readonly alerts: Repository<Alert>,
    @InjectRepository(AlertEvent) private readonly events: Repository<AlertEvent>,
    @InjectRepository(AlertRuleSettings) private readonly ruleSettings: Repository<AlertRuleSettings>,
    private readonly audit: AuditService,
  ) {}

  // ================================================================== reads

  async list(tenantId: string, q: ListAlertsQuery, scope: BranchScope = 'all') {
    const status = q.status ? q.status : In([AlertStatus.OPEN, AlertStatus.ACKNOWLEDGED]);
    const base = { tenantId, status, ...(q.rule && { rule: q.rule }) };
    const where = scope === 'all' ? base : [{ ...base, branchId: In(scope) }, { ...base, branchId: IsNull() }];
    const [data, total] = await this.alerts.findAndCount({ where, order: { openedAt: 'DESC' }, skip: (q.page - 1) * q.limit, take: q.limit });
    return { data, total, page: q.page, limit: q.limit };
  }

  /** For the bell: open alerts in your branches. */
  async count(tenantId: string, scope: BranchScope = 'all') {
    const base = { tenantId, status: AlertStatus.OPEN };
    const open = await this.alerts.count({ where: scope === 'all' ? base : [{ ...base, branchId: In(scope) }, { ...base, branchId: IsNull() }] });
    return { open };
  }

  async get(tenantId: string, id: string, scope: BranchScope = 'all') {
    const alert = await this.find(tenantId, id, scope);
    const history = await this.events.find({ where: { tenantId, alertId: id }, order: { occurredAt: 'ASC' } });
    return { ...alert, history };
  }

  // ================================================================ actions

  async acknowledge(user: AuthUser, id: string, scope: BranchScope = 'all') {
    const alert = await this.find(user.tenantId, id, scope);
    if (alert.status === AlertStatus.CLOSED) throw AlertErrors.closed();
    if (alert.status === AlertStatus.OPEN) {
      await this.alerts.update({ id }, { status: AlertStatus.ACKNOWLEDGED, acknowledgedBy: user.userId, acknowledgedAt: new Date() });
      await this.addEvent(user.tenantId, id, 'acknowledged', user.userId);
    }
    return this.get(user.tenantId, id);
  }

  async close(user: AuthUser, id: string, note: string | undefined, scope: BranchScope = 'all') {
    if (!note) throw AlertErrors.noteRequired();
    const alert = await this.find(user.tenantId, id, scope);
    if (alert.status === AlertStatus.CLOSED) throw AlertErrors.closed();
    await this.alerts.update({ id }, { status: AlertStatus.CLOSED, closedBy: user.userId, closedAt: new Date(), closeNote: note });
    await this.addEvent(user.tenantId, id, 'closed', user.userId, note);
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'alert.closed', entityType: 'alert', entityId: id, details: { note } });
    return this.get(user.tenantId, id);
  }

  // ================================================================== rules

  async getRules(tenantId: string): Promise<AlertRules> {
    const row = await this.ruleSettings.findOne({ where: { tenantId } });
    const saved = row?.rules ?? {};
    return Object.fromEntries(Object.entries(DEFAULT_ALERT_RULES).map(([k, v]) => [k, { ...v, ...(saved as any)[k] }])) as unknown as AlertRules;
  }

  async updateRules(user: AuthUser, dto: UpdateAlertRulesDto) {
    const current = await this.getRules(user.tenantId);
    for (const [k, v] of Object.entries(dto)) if (v) (current as any)[k] = { ...(current as any)[k], ...withoutUndefined(v) };
    await this.ruleSettings.save({ tenantId: user.tenantId, rules: current });
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'alert_rules.updated', entityType: 'alert_rules', entityId: user.tenantId, details: { ...dto } });
    return current;
  }

  // ========================================================= raising alerts

  /** Opens the alert unless one with the same key is already open. Returns true if new. */
  async raise(tenantId: string, a: NewAlert): Promise<boolean> {
    const result = await this.alerts
      .createQueryBuilder()
      .insert()
      .values({ tenantId, severity: AlertSeverity.WARNING, ...a })
      .orIgnore()
      .returning(['id'])
      .execute();
    const id = result.raw?.[0]?.id as string | undefined;
    if (id) await this.addEvent(tenantId, id, 'opened', null);
    return !!id;
  }

  /** Closes open alerts of `rule` whose key isn't in `stillTrue` (limited to `keys` when given). */
  async resolve(tenantId: string, rule: AlertRule, stillTrue: Set<string>, keys?: string[]) {
    const open = await this.alerts.find({ where: { tenantId, rule, status: Not(AlertStatus.CLOSED), ...(keys && { dedupeKey: In(keys) }) } });
    for (const alert of open.filter((x) => !stillTrue.has(x.dedupeKey))) {
      await this.alerts.update({ id: alert.id }, { status: AlertStatus.CLOSED, closedAt: new Date(), closeNote: 'Resolved', autoResolved: true });
      await this.addEvent(tenantId, alert.id, 'resolved', null, 'The condition cleared');
    }
  }

  /** Proof of delivery: received less than loaded. */
  async raiseShortage(tenantId: string, s: { shipmentId: string; number: string; branchId: string }, lines: { lineNumber: number; loaded: number; received: number; reason?: string | null }[]) {
    try {
      if (!(await this.getRules(tenantId)).deliveryShortage.enabled) return;
      const short = lines.filter((l) => l.received < l.loaded);
      if (short.length === 0) return;
      const detail = short.map((l) => `line ${l.lineNumber}: ${qty(l.received)} of ${qty(l.loaded)}${l.reason ? ` (${l.reason})` : ''}`).join('; ');
      await this.raise(tenantId, {
        rule: AlertRule.DELIVERY_SHORTAGE,
        title: `${s.number}: received less than loaded`,
        message: `${s.number} was delivered short: ${detail}.`,
        entityType: 'shipment',
        entityId: s.shipmentId,
        branchId: s.branchId,
        dedupeKey: `delivery_shortage:${s.shipmentId}`,
      });
    } catch (err) {
      this.logger.error(`Shortage alert failed for ${s.number}: ${(err as Error).message}`);
    }
  }

  // ================================================================ checks

  /** All checks for one business. */
  async runChecks(tenantId: string) {
    const rules = await this.getRules(tenantId);
    if (rules.shipmentLate.enabled) await this.checkLate(tenantId);
    if (rules.vehicleDue.enabled) await this.checkVehicles(tenantId, rules.vehicleDue.days, rules.vehicleDue.km);
    if (rules.licenceDue.enabled) await this.checkLicences(tenantId, rules.licenceDue.days);
    return this.count(tenantId);
  }

  /** Hourly: every business. One failing business doesn't stop the others. */
  async runAll() {
    const rows: { tenant_id: string }[] = await this.dataSource.query(`SELECT id AS tenant_id FROM tenants WHERE status = 'active'`);
    for (const r of rows) {
      try {
        await this.runChecks(r.tenant_id);
      } catch (err) {
        this.logger.error(`Alert checks failed for tenant ${r.tenant_id}: ${(err as Error).message}`);
      }
    }
  }

  /** Open shipments past the end of their delivery window. */
  async checkLate(tenantId: string) {
    const rows: { id: string; number: string; branch_id: string; due: string }[] = await this.dataSource.query(
      `SELECT id, number, branch_id, expected_delivery_to::text AS due FROM shipments
        WHERE tenant_id = $1 AND status IN ('assigned','ready','dispatched','in_transit','delivery_failed') AND expected_delivery_to < $2::date`,
      [tenantId, addDays(0)],
    );
    const found = new Set<string>();
    for (const r of rows) {
      const key = `shipment_late:${r.id}`;
      found.add(key);
      await this.raise(tenantId, {
        rule: AlertRule.SHIPMENT_LATE,
        title: `${r.number} is late`,
        message: `${r.number} was due by ${displayDate(r.due)} and isn't delivered. Record a delay reason.`,
        entityType: 'shipment',
        entityId: r.id,
        branchId: r.branch_id,
        dedupeKey: key,
      });
    }
    await this.resolve(tenantId, AlertRule.SHIPMENT_LATE, found);
  }

  /** Current documents expiring within `days`; services due within `days` or `km`. Retired vehicles skipped. */
  async checkVehicles(tenantId: string, days: number, km: number) {
    const until = addDays(days);
    const today = addDays(0);
    const docs: { id: string; vehicle_id: string; reg: string; branch_id: string; type: string; expires: string }[] = await this.dataSource.query(
      `SELECT d.id, v.id AS vehicle_id, v.registration_number AS reg, v.branch_id, t.name AS type, d.expires_at::text AS expires
         FROM vehicle_documents d JOIN vehicles v ON v.id = d.vehicle_id JOIN vehicle_document_types t ON t.id = d.document_type_id
        WHERE d.tenant_id = $1 AND d.status = 'current' AND v.status <> 'retired' AND d.expires_at <= $2::date`,
      [tenantId, until],
    );
    const services: { id: string; vehicle_id: string; reg: string; branch_id: string; name: string; due_at: string | null; due_km: number | null; odometer: number }[] =
      await this.dataSource.query(
        `SELECT s.id, v.id AS vehicle_id, v.registration_number AS reg, v.branch_id, s.name, s.next_due_at::text AS due_at, s.next_due_km AS due_km, v.odometer_km AS odometer
           FROM vehicle_service_schedules s JOIN vehicles v ON v.id = s.vehicle_id
          WHERE s.tenant_id = $1 AND v.status <> 'retired'
            AND (s.next_due_at <= $2::date OR (s.next_due_km IS NOT NULL AND s.next_due_km - v.odometer_km <= $3))`,
        [tenantId, until, km],
      );
    const found = new Set<string>();
    for (const d of docs) {
      const key = `vehicle_due:document:${d.id}`;
      found.add(key);
      const overdue = d.expires < today;
      await this.raise(tenantId, {
        rule: AlertRule.VEHICLE_DUE,
        severity: overdue ? AlertSeverity.CRITICAL : AlertSeverity.WARNING,
        title: `${d.reg}: ${d.type} ${overdue ? 'expired' : 'expiring'}`,
        message: `${d.type} for ${d.reg} ${overdue ? 'expired on' : 'expires on'} ${displayDate(d.expires)}.${overdue ? ' The vehicle cannot be assigned until it is renewed.' : ''}`,
        entityType: 'vehicle',
        entityId: d.vehicle_id,
        branchId: d.branch_id,
        dedupeKey: key,
      });
    }
    for (const s of services) {
      const key = `vehicle_due:service:${s.id}`;
      found.add(key);
      const byKm = s.due_km != null ? `at ${qty(s.due_km)} km (now ${qty(s.odometer)} km)` : '';
      const byDate = s.due_at ? `on ${displayDate(s.due_at)}` : '';
      await this.raise(tenantId, {
        rule: AlertRule.VEHICLE_DUE,
        title: `${s.reg}: ${s.name} due`,
        message: `${s.name} for ${s.reg} is due ${[byDate, byKm].filter(Boolean).join(' or ')}.`,
        entityType: 'vehicle',
        entityId: s.vehicle_id,
        branchId: s.branch_id,
        dedupeKey: key,
      });
    }
    await this.resolve(tenantId, AlertRule.VEHICLE_DUE, found);
  }

  /** Active drivers whose licence expires within `days` (or has). */
  async checkLicences(tenantId: string, days: number) {
    const rows: { id: string; name: string; branch_id: string; expires: string }[] = await this.dataSource.query(
      `SELECT id, full_name AS name, branch_id, licence_expires_at::text AS expires FROM drivers
        WHERE tenant_id = $1 AND status = 'active' AND licence_expires_at <= $2::date`,
      [tenantId, addDays(days)],
    );
    const found = new Set<string>();
    const today = addDays(0);
    for (const r of rows) {
      const key = `licence_due:${r.id}:${r.expires}`;
      found.add(key);
      const expired = r.expires < today;
      await this.raise(tenantId, {
        rule: AlertRule.LICENCE_DUE,
        severity: expired ? AlertSeverity.CRITICAL : AlertSeverity.WARNING,
        title: `${r.name}: licence ${expired ? 'expired' : 'expiring'}`,
        message: `${r.name}'s driving licence ${expired ? 'expired on' : 'expires on'} ${displayDate(r.expires)}.${expired ? ' They cannot be assigned until it is renewed.' : ''}`,
        entityType: 'driver',
        entityId: r.id,
        branchId: r.branch_id,
        dedupeKey: key,
      });
    }
    await this.resolve(tenantId, AlertRule.LICENCE_DUE, found);
  }

  // ================================================================ helpers

  private async find(tenantId: string, id: string, scope: BranchScope) {
    const alert = await this.alerts.findOne({ where: { id, tenantId } });
    if (!alert || (scope !== 'all' && alert.branchId && !scope.includes(alert.branchId))) throw AlertErrors.notFound();
    return alert;
  }

  private addEvent(tenantId: string, alertId: string, action: string, actorId: string | null, note?: string) {
    return this.events.save(this.events.create({ tenantId, alertId, action, actorId, note: note ?? null }));
  }
}
