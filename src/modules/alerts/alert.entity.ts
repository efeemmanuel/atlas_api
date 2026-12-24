/**
 * alerts, alert_events and alert_rule_settings.
 *
 * One open alert per condition: `dedupe_key` (e.g. low_stock:<product>:<location>) is unique among
 * alerts that aren't closed. When the condition clears, the alert closes itself ("resolved").
 */
import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export enum AlertRule {
  LOW_STOCK = 'low_stock',
  EXPIRY_RISK = 'expiry_risk',
  UNUSUAL_ADJUSTMENT = 'unusual_adjustment',
  DELIVERY_SHORTAGE = 'delivery_shortage',
  SHIPMENT_LATE = 'shipment_late',
  VEHICLE_DUE = 'vehicle_due',
  LICENCE_DUE = 'licence_due',
}

export enum AlertStatus {
  OPEN = 'open',
  ACKNOWLEDGED = 'acknowledged',
  CLOSED = 'closed',
}

export enum AlertSeverity {
  INFO = 'info',
  WARNING = 'warning',
  CRITICAL = 'critical',
}

@Entity('alerts')
@Index(['tenantId', 'status'])
@Index(['tenantId', 'dedupeKey'], { unique: true, where: "status <> 'closed'" })
export class Alert {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ type: 'enum', enum: AlertRule })
  rule: AlertRule;

  @Column({ type: 'enum', enum: AlertSeverity, default: AlertSeverity.WARNING })
  severity: AlertSeverity;

  @Column({ length: 200 })
  title: string;

  @Column({ type: 'varchar', length: 1000 })
  message: string;

  /** The record behind it: product, batch, shipment, vehicle, driver, adjustment. */
  @Column({ name: 'entity_type', length: 40 })
  entityType: string;

  @Column({ name: 'entity_id', type: 'uuid' })
  entityId: string;

  /** For branch scope. */
  @Index()
  @Column({ name: 'branch_id', type: 'uuid', nullable: true })
  branchId: string | null;

  @Column({ name: 'dedupe_key', length: 200 })
  dedupeKey: string;

  @Column({ type: 'enum', enum: AlertStatus, default: AlertStatus.OPEN })
  status: AlertStatus;

  @Column({ name: 'acknowledged_by', type: 'uuid', nullable: true })
  acknowledgedBy: string | null;

  @Column({ name: 'acknowledged_at', type: 'timestamptz', nullable: true })
  acknowledgedAt: Date | null;

  @Column({ name: 'closed_by', type: 'uuid', nullable: true })
  closedBy: string | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt: Date | null;

  @Column({ name: 'close_note', type: 'varchar', length: 500, nullable: true })
  closeNote: string | null;

  /** Closed by the system because the condition cleared. */
  @Column({ name: 'auto_resolved', default: false })
  autoResolved: boolean;

  @CreateDateColumn({ name: 'opened_at', type: 'timestamptz' })
  openedAt: Date;
}

/** History: opened / acknowledged / closed / resolved. Never edited. */
@Entity('alert_events')
@Index(['alertId'])
export class AlertEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'alert_id', type: 'uuid' })
  alertId: string;

  @Column({ length: 20 })
  action: string;

  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  @CreateDateColumn({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt: Date;
}

export interface AlertRules {
  /** Tells people in person (orders/sales-notices.service.ts); it raises no alert to deal with. */
  newSale: { enabled: boolean };
  lowStock: { enabled: boolean };
  expiryRisk: { enabled: boolean; days: number };
  unusualAdjustment: { enabled: boolean; units: number; percent: number };
  deliveryShortage: { enabled: boolean };
  shipmentLate: { enabled: boolean };
  vehicleDue: { enabled: boolean; days: number; km: number };
  licenceDue: { enabled: boolean; days: number };
}

export const DEFAULT_ALERT_RULES: AlertRules = {
  newSale: { enabled: true },
  lowStock: { enabled: true },
  expiryRisk: { enabled: true, days: 30 },
  unusualAdjustment: { enabled: true, units: 50, percent: 20 },
  deliveryShortage: { enabled: true },
  shipmentLate: { enabled: true },
  vehicleDue: { enabled: true, days: 14, km: 500 },
  licenceDue: { enabled: true, days: 30 },
};

/** One row per business; missing rules fall back to the defaults. */
@Entity('alert_rule_settings')
export class AlertRuleSettings {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ type: 'jsonb', default: {} })
  rules: Partial<AlertRules>;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
