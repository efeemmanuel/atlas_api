/**
 * AlertsService: warns the right people early.
 *
 * How alerts appear:
 *   - right after a stock change commits (TypeORM afterTransactionCommit): low stock for the touched
 *     product/location pairs, and unusual adjustments
 *   - when Proof of delivery records a shortage (raiseShortage)
 *   - the check (runChecks): low stock, expiry risk, late shipments, vehicle services/documents due,
 *     driver licences due. It runs every hour for businesses with Alerts on, and on demand.
 *
 * One open alert per condition (dedupe key, enforced by a partial unique index). When a check finds
 * the condition gone, the open alert closes itself as "resolved".
 * Nothing here can break the work that triggered it: every hook catches and logs its own errors.
 */
import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntitySubscriberInterface, In, IsNull, Not, Repository, TransactionCommitEvent } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { MovementType } from '../inventory/entities/stock.entity';
import { StockChangedNote } from '../inventory/stock.service';
import { SettingsService } from '../settings/settings.service';
import { ListAlertsQuery, UpdateAlertRulesDto } from './dto/alert.dto';
import { Alert, AlertEvent, AlertRule, AlertRules, AlertRuleSettings, AlertSeverity, AlertStatus, DEFAULT_ALERT_RULES } from './alert.entity';
import { AlertErrors } from './alerts.errors';

const HOUR = 3600_000;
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
export class AlertsService implements EntitySubscriberInterface, OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AlertsService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Alert) private readonly alerts: Repository<Alert>,
    @InjectRepository(AlertEvent) private readonly events: Repository<AlertEvent>,
    @InjectRepository(AlertRuleSettings) private readonly ruleSettings: Repository<AlertRuleSettings>,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly config?: ConfigService,
  ) {
    // Listen for committed transactions (built into TypeORM; no extra package).
    dataSource.subscribers.push(this);
  }

  onModuleInit() {
    if (this.config?.get('NODE_ENV') === 'test') return;
    this.timer = setInterval(() => void this.runAll(), HOUR);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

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
      if (!(await this.isOn(tenantId)) || !(await this.getRules(tenantId)).deliveryShortage.enabled) return;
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

  // ======================================================== after a commit

  /** TypeORM calls this after every committed transaction. Only stock notes matter here. */
  afterTransactionCommit(event: TransactionCommitEvent) {
    const notes = (event.queryRunner.data as { stockChanged?: StockChangedNote[] })?.stockChanged;
    if (!notes?.length) return;
    (event.queryRunner.data as { stockChanged?: StockChangedNote[] }).stockChanged = [];
    // Runs after the request's own work; errors are logged, never thrown.
    setImmediate(() => void this.afterStockChange(notes));
  }

  async afterStockChange(notes: StockChangedNote[]) {
    for (const note of notes) {
      try {
        if (!(await this.isOn(note.tenantId))) continue;
        const rules = await this.getRules(note.tenantId);
        if (rules.lowStock.enabled) await this.checkLowStock(note.tenantId, note.pairs);
        if (rules.unusualAdjustment.enabled) await this.checkAdjustments(note.tenantId, note.movements, rules.unusualAdjustment);
      } catch (err) {
        this.logger.error(`Stock alert check failed: ${(err as Error).message}`);
      }
    }
  }

  // ================================================================ checks

  /** All checks for one business. */
  async runChecks(tenantId: string) {
    const rules = await this.getRules(tenantId);
    const [inventory, shipments, fleet] = await Promise.all(['inventory', 'shipments', 'fleet'].map((m) => this.settings.isModuleEnabled(tenantId, m)));
    if (inventory && rules.lowStock.enabled) await this.checkLowStock(tenantId);
    if (inventory && rules.expiryRisk.enabled) await this.checkExpiry(tenantId, rules.expiryRisk.days);
    if (shipments && rules.shipmentLate.enabled) await this.checkLate(tenantId);
    if (fleet && rules.vehicleDue.enabled) await this.checkVehicles(tenantId, rules.vehicleDue.days, rules.vehicleDue.km);
    if (fleet && rules.licenceDue.enabled) await this.checkLicences(tenantId, rules.licenceDue.days);
    return this.count(tenantId);
  }

  /** Hourly: every business with Alerts on. One failing business doesn't stop the others. */
  async runAll() {
    const rows: { tenant_id: string }[] = await this.dataSource.query(`SELECT tenant_id FROM tenant_modules WHERE module_key = 'alerts' AND enabled = true`);
    for (const r of rows) {
      try {
        await this.runChecks(r.tenant_id);
      } catch (err) {
        this.logger.error(`Alert checks failed for tenant ${r.tenant_id}: ${(err as Error).message}`);
      }
    }
  }

  /** Available (on hand − reserved) at or below the reorder level. `pairs` limits it to those product/locations. */
  async checkLowStock(tenantId: string, pairs?: { productId: string; locationId: string }[]) {
    if (pairs && pairs.length === 0) return;
    const params: unknown[] = [tenantId];
    let filter = '';
    if (pairs) {
      params.push(pairs.map((p) => p.productId), pairs.map((p) => p.locationId));
      filter = `AND (p.id, l.id) IN (SELECT * FROM unnest($2::uuid[], $3::uuid[]))`;
    }
    const rows: { product_id: string; location_id: string; branch_id: string; name: string; unit: string; location: string; available: string; reorder: string }[] =
      await this.dataSource.query(
        `SELECT p.id AS product_id, l.id AS location_id, l.branch_id, p.name, p.unit_code AS unit, l.name AS location,
                COALESCE(SUM(b.on_hand - b.reserved), 0)::text AS available, p.reorder_level::text AS reorder
           FROM products p
           JOIN locations l ON l.tenant_id = p.tenant_id
           LEFT JOIN stock_balances b ON b.product_id = p.id AND b.location_id = l.id AND b.tenant_id = p.tenant_id
          WHERE p.tenant_id = $1 AND p.reorder_level IS NOT NULL ${filter}
            AND EXISTS (SELECT 1 FROM stock_balances x WHERE x.product_id = p.id AND x.location_id = l.id)
          GROUP BY p.id, l.id
         HAVING COALESCE(SUM(b.on_hand - b.reserved), 0) <= p.reorder_level`,
        params,
      );
    const low = new Set<string>();
    for (const r of rows) {
      const key = `low_stock:${r.product_id}:${r.location_id}`;
      low.add(key);
      const available = Number(r.available);
      await this.raise(tenantId, {
        rule: AlertRule.LOW_STOCK,
        severity: available <= 0 ? AlertSeverity.CRITICAL : AlertSeverity.WARNING,
        title: `Low stock: ${r.name} at ${r.location}`,
        message: `${qty(available)} ${r.unit} available at ${r.location}; reorder level is ${qty(Number(r.reorder))}.`,
        entityType: 'product',
        entityId: r.product_id,
        branchId: r.branch_id,
        dedupeKey: key,
      });
    }
    await this.resolve(tenantId, AlertRule.LOW_STOCK, low, pairs?.map((p) => `low_stock:${p.productId}:${p.locationId}`));
  }

  /** Adjustments bigger than N units or N% of what was there. */
  private async checkAdjustments(tenantId: string, movements: StockChangedNote['movements'], rule: AlertRules['unusualAdjustment']) {
    for (const m of movements.filter((x) => x.type === MovementType.ADJUSTMENT)) {
      const [row] = await this.dataSource.query(
        `SELECT COALESCE(SUM(b.on_hand), 0)::text AS on_hand, p.name, p.unit_code AS unit, l.name AS location
           FROM products p JOIN locations l ON l.id = $3
           LEFT JOIN stock_balances b ON b.product_id = p.id AND b.location_id = l.id
          WHERE p.tenant_id = $1 AND p.id = $2 GROUP BY p.id, l.id`,
        [tenantId, m.productId, m.locationId],
      );
      if (!row) continue;
      const before = Number(row.on_hand) - m.quantity;
      const size = Math.abs(m.quantity);
      const percent = before > 0 ? (size / before) * 100 : 100;
      if (size < rule.units && percent < rule.percent) continue;
      await this.raise(tenantId, {
        rule: AlertRule.UNUSUAL_ADJUSTMENT,
        title: `Unusual adjustment: ${row.name} at ${row.location}`,
        message: `Stock was adjusted by ${m.quantity > 0 ? '+' : ''}${qty(m.quantity)} ${row.unit} (${Math.round(percent)}% of ${qty(before)}).`,
        entityType: 'stock_adjustment',
        entityId: m.sourceId,
        branchId: m.branchId,
        dedupeKey: `unusual_adjustment:${m.id}`,
      });
    }
  }

  /** Batches with stock that expire within `days` (or already have). */
  async checkExpiry(tenantId: string, days: number) {
    const rows: { batch_id: string; location_id: string; branch_id: string; batch: string; expires: string; name: string; unit: string; location: string; on_hand: string }[] =
      await this.dataSource.query(
        `SELECT bt.id AS batch_id, l.id AS location_id, l.branch_id, bt.batch_number AS batch, bt.expires_at::text AS expires,
                p.name, p.unit_code AS unit, l.name AS location, SUM(b.on_hand)::text AS on_hand
           FROM stock_balances b
           JOIN batches bt ON bt.id = b.batch_id
           JOIN products p ON p.id = b.product_id
           JOIN locations l ON l.id = b.location_id
          WHERE b.tenant_id = $1 AND bt.status = 'active' AND bt.expires_at IS NOT NULL AND bt.expires_at <= $2::date
          GROUP BY bt.id, l.id, p.id HAVING SUM(b.on_hand) > 0`,
        [tenantId, addDays(days)],
      );
    const found = new Set<string>();
    const today = addDays(0);
    for (const r of rows) {
      const key = `expiry_risk:${r.batch_id}:${r.location_id}`;
      found.add(key);
      const expired = r.expires < today;
      await this.raise(tenantId, {
        rule: AlertRule.EXPIRY_RISK,
        severity: expired ? AlertSeverity.CRITICAL : AlertSeverity.WARNING,
        title: `${expired ? 'Expired' : 'Expiring soon'}: ${r.name} batch ${r.batch}`,
        message: `${qty(Number(r.on_hand))} ${r.unit} of batch ${r.batch} at ${r.location} ${expired ? 'expired on' : 'expires on'} ${r.expires}.`,
        entityType: 'batch',
        entityId: r.batch_id,
        branchId: r.branch_id,
        dedupeKey: key,
      });
    }
    await this.resolve(tenantId, AlertRule.EXPIRY_RISK, found);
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
        message: `${r.number} was due by ${r.due} and isn't delivered. Record a delay reason.`,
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
        message: `${d.type} for ${d.reg} ${overdue ? 'expired on' : 'expires on'} ${d.expires}.${overdue ? ' The vehicle cannot be assigned until it is renewed.' : ''}`,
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
      const byDate = s.due_at ? `on ${s.due_at}` : '';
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
        message: `${r.name}'s driving licence ${expired ? 'expired on' : 'expires on'} ${r.expires}.${expired ? ' They cannot be assigned until it is renewed.' : ''}`,
        entityType: 'driver',
        entityId: r.id,
        branchId: r.branch_id,
        dedupeKey: key,
      });
    }
    await this.resolve(tenantId, AlertRule.LICENCE_DUE, found);
  }

  // ================================================================ helpers

  private isOn(tenantId: string) {
    return this.settings.isModuleEnabled(tenantId, 'alerts');
  }

  private async find(tenantId: string, id: string, scope: BranchScope) {
    const alert = await this.alerts.findOne({ where: { id, tenantId } });
    if (!alert || (scope !== 'all' && alert.branchId && !scope.includes(alert.branchId))) throw AlertErrors.notFound();
    return alert;
  }

  private addEvent(tenantId: string, alertId: string, action: string, actorId: string | null, note?: string) {
    return this.events.save(this.events.create({ tenantId, alertId, action, actorId, note: note ?? null }));
  }
}
