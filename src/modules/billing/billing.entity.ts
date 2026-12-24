/**
 * What businesses owe Atlas. (Bills a business sends to its own customers are something else.)
 *   billing_settings   one row: who is paid and how, tax, reminders, what happens when a bill stays unpaid
 *   billing_accounts   one per business that is billed: when the next invoice is made, and its own extras
 *   billing_invoices   what is owed; "overdue" is worked out from the due date, never stored
 *   billing_payments   money received, recorded by hand; a mistake is reversed, never deleted
 */
import { Column, Entity, Index, PrimaryColumn, UpdateDateColumn, ValueTransformer } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';

const money: ValueTransformer = { to: (v) => v, from: (v: string | null) => (v === null ? null : Number(v)) };

export interface BillLine { text: string; amount: number }

@Entity('billing_settings')
export class BillingSettings {
  @PrimaryColumn({ type: 'int', default: 1 })
  id: number;

  @Column({ length: 150, default: 'Atlas' }) name: string;
  @Column({ length: 300, default: '' }) address: string;
  @Column({ length: 254, default: '' }) email: string;
  @Column({ length: 40, default: '' }) phone: string;

  @Column({ name: 'bank_name', length: 100, default: '' }) bankName: string;
  @Column({ name: 'account_name', length: 150, default: '' }) accountName: string;
  @Column({ name: 'account_number', length: 40, default: '' }) accountNumber: string;
  /** Anything else to say about paying, printed under the bank account. */
  @Column({ length: 1000, default: '' }) instructions: string;

  @Column({ length: 6, default: 'INV' }) prefix: string;
  /** For a business without a plan, whose bills come from its extras only. */
  @Column({ length: 3, default: 'NGN' }) currency: string;
  /** Decides what "today" is for due dates. */
  @Column({ length: 60, default: 'Africa/Lagos' }) timezone: string;
  @Column({ name: 'tax_name', length: 30, default: 'VAT' }) taxName: string;
  @Column({ name: 'tax_rate', type: 'numeric', precision: 5, scale: 2, default: 0, transformer: money }) taxRate: number;

  @Column({ name: 'days_to_pay', type: 'int', default: 7 }) daysToPay: number;
  /** A new business's first invoice is suggested this many days after it joined. */
  @Column({ name: 'trial_days', type: 'int', default: 14 }) trialDays: number;
  @Column({ name: 'email_invoices', default: true }) emailInvoices: boolean;
  /** 0 = no reminder. */
  @Column({ name: 'remind_before', type: 'int', default: 2 }) remindBefore: number;
  @Column({ name: 'remind_every', type: 'int', default: 7 }) remindEvery: number;
  /** Lock a business out by itself this many days after a due date. Null = never; someone decides. */
  @Column({ name: 'suspend_after', type: 'int', nullable: true }) suspendAfter: number | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}

@Entity('billing_accounts')
export class BillingAccount {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  /** Null = no invoices are made by themselves. */
  @Column({ name: 'next_invoice_on', type: 'date', nullable: true })
  nextInvoiceOn: string | null;

  /** The day of the month it started on, so the 31st comes back after February. */
  @Column({ name: 'anchor_day', type: 'int', default: 1 })
  anchorDay: number;

  /** Added to every invoice; an amount below zero is a discount. */
  @Column({ type: 'jsonb', default: [] })
  extras: BillLine[];

  /** Where bills go. Null = the owner. */
  @Column({ type: 'varchar', length: 254, nullable: true })
  email: string | null;

  /** Never locked out by itself, whatever the settings say. */
  @Column({ name: 'never_suspend', default: false })
  neverSuspend: boolean;

  /** When billing locked it out. Equal to the business's own suspended_at only while that lock is the one in place. */
  @Column({ name: 'suspended_at', type: 'timestamptz', nullable: true })
  suspendedAt: Date | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

export enum InvoiceStatus { OPEN = 'open', PAID = 'paid', VOID = 'void' }

/** The business saying it has paid, before Atlas has seen the money. */
export interface PaidNotice { by: string; at: string; amount: number; paidOn: string; reference: string; note: string }

@Entity('billing_invoices')
@Index(['tenantId', 'periodFrom'], { unique: true, where: `period_from IS NOT NULL AND status <> 'void'` })
export class BillingInvoice extends TenantBaseEntity {
  @Index({ unique: true })
  @Column({ length: 20 })
  number: string;

  /** The business's name when it was made. */
  @Column({ name: 'bill_to', length: 150 })
  billTo: string;

  @Index()
  @Column({ type: 'enum', enum: InvoiceStatus, default: InvoiceStatus.OPEN })
  status: InvoiceStatus;

  @Column({ length: 3 }) currency: string;
  @Column({ type: 'jsonb' }) lines: BillLine[];
  @Column({ name: 'tax_name', length: 30, default: '' }) taxName: string;
  @Column({ name: 'tax_rate', type: 'numeric', precision: 5, scale: 2, default: 0, transformer: money }) taxRate: number;
  @Column({ type: 'numeric', precision: 16, scale: 2, transformer: money }) subtotal: number;
  @Column({ type: 'numeric', precision: 16, scale: 2, transformer: money }) tax: number;
  @Column({ type: 'numeric', precision: 16, scale: 2, transformer: money }) total: number;
  /** The payments that stand, added up. */
  @Column({ type: 'numeric', precision: 16, scale: 2, default: 0, transformer: money }) paid: number;

  @Column({ name: 'issued_on', type: 'date' }) issuedOn: string;
  @Column({ name: 'due_on', type: 'date' }) dueOn: string;
  /** The time it pays for. Null for one made by hand. */
  @Column({ name: 'period_from', type: 'date', nullable: true }) periodFrom: string | null;
  @Column({ name: 'period_to', type: 'date', nullable: true }) periodTo: string | null;
  @Column({ length: 1000, default: '' }) note: string;

  /** Null = made by itself. */
  @Column({ name: 'created_by', type: 'uuid', nullable: true }) createdBy: string | null;
  @Column({ name: 'void_reason', type: 'varchar', length: 500, nullable: true }) voidReason: string | null;
  @Column({ type: 'jsonb', nullable: true }) notice: PaidNotice | null;

  @Column({ name: 'emailed_at', type: 'timestamptz', nullable: true }) emailedAt: Date | null;
  /** The last day a reminder was tried, so one that fails isn't tried every hour. */
  @Column({ name: 'reminded_on', type: 'date', nullable: true }) remindedOn: string | null;
  /** Billing locks a business out once per invoice, so letting it back in by hand holds. */
  @Column({ name: 'acted_on', default: false }) actedOn: boolean;
}

export const PAY_METHODS = ['transfer', 'cash', 'card', 'cheque', 'other'] as const;

@Entity('billing_payments')
export class BillingPayment extends TenantBaseEntity {
  @Index()
  @Column({ name: 'invoice_id', type: 'uuid' }) invoiceId: string;
  @Column({ type: 'numeric', precision: 16, scale: 2, transformer: money }) amount: number;
  @Column({ length: 20 }) method: string;
  @Column({ length: 100, default: '' }) reference: string;
  @Column({ name: 'paid_on', type: 'date' }) paidOn: string;
  @Column({ length: 500, default: '' }) note: string;
  @Column({ name: 'recorded_by', type: 'uuid' }) recordedBy: string;
  @Column({ name: 'reversed_at', type: 'timestamptz', nullable: true }) reversedAt: Date | null;
  @Column({ name: 'reversed_by', type: 'uuid', nullable: true }) reversedBy: string | null;
  @Column({ name: 'reverse_reason', type: 'varchar', length: 500, nullable: true }) reverseReason: string | null;
}
