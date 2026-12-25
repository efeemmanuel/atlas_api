/**
 * What customers owe the business. (`billing` is something else: what businesses owe Atlas.)
 *
 *   sales_invoices       INV-00001, for an order, for deliveries (one or many), or for a service without either: open -> paid, or void
 *   sales_invoice_lines  what was charged, with what it cost the business at that moment
 *   sales_payments       PAY-00001, money that came in and which invoices it paid; never deleted, only reversed
 *   invoice_settings     tax, days to pay and bank details of each business
 */
import { Column, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import { quantity } from '../inventory/entities/stock.entity';

const money = { type: 'numeric', precision: 16, scale: 2, transformer: quantity } as const;
export const INVOICE_STATUSES = ['open', 'paid', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export const SEND_WHATS = ['invoice', 'reminder', 'receipt'] as const;
export type SendWhat = (typeof SEND_WHATS)[number];
export const SEND_WAYS = ['email', 'sms', 'whatsapp'] as const;
export type SendWay = (typeof SEND_WAYS)[number];
export const PAY_METHODS = ['transfer', 'cash', 'card', 'cheque', 'other'] as const;
export type PayMethod = (typeof PAY_METHODS)[number];

@Entity('sales_invoices')
@Index(['tenantId', 'number'], { unique: true })
@Index(['tenantId', 'customerPartnerId'])
export class SalesInvoice extends TenantBaseEntity {
  @Column({ length: 20 }) number: string;
  @Index() @Column({ name: 'branch_id', type: 'uuid' }) branchId: string;
  /** Null: a service without an order. */
  @Index() @Column({ name: 'order_id', type: 'uuid', nullable: true }) orderId: string | null;
  @Column({ name: 'customer_partner_id', type: 'uuid' }) customerPartnerId: string;
  /** Name, address and tax number as they were when it was made. */
  @Column({ name: 'bill_to', type: 'jsonb' }) billTo: { name: string; address: string; taxId: string | null };
  @Column({ name: 'issued_on', type: 'date' }) issuedOn: string;
  @Column({ name: 'due_on', type: 'date' }) dueOn: string;
  @Column({ length: 3 }) currency: string;
  @Column({ name: 'tax_name', length: 30, default: '' }) taxName: string;
  @Column({ name: 'tax_rate', type: 'numeric', precision: 5, scale: 2, default: 0, transformer: quantity }) taxRate: number;
  @Column(money) subtotal: number;
  @Column(money) tax: number;
  @Column(money) total: number;
  @Column({ ...money, default: 0 }) paid: number;
  @Column({ type: 'varchar', length: 10, default: 'open' }) status: InvoiceStatus;
  @Column({ type: 'varchar', length: 1000, nullable: true }) note: string | null;
  /** The customer's own page for it (/i/<token>), made the first time it is shared. */
  @Index({ unique: true }) @Column({ name: 'share_token', type: 'varchar', length: 43, nullable: true }) shareToken: string | null;
  /** What went to the customer, how and when, oldest first. */
  @Column({ type: 'jsonb', default: [] }) sent: { what: SendWhat; by: SendWay; at: string }[];
  @Column({ name: 'created_by', type: 'uuid' }) createdBy: string;
  @Column({ name: 'voided_by', type: 'uuid', nullable: true }) voidedBy: string | null;
  @Column({ name: 'voided_at', type: 'timestamptz', nullable: true }) voidedAt: Date | null;
  @Column({ name: 'void_reason', type: 'varchar', length: 500, nullable: true }) voidReason: string | null;
}

@Entity('sales_invoice_lines')
@Index(['invoiceId'])
export class SalesInvoiceLine extends TenantBaseEntity {
  @Column({ name: 'invoice_id', type: 'uuid' }) invoiceId: string;
  @Column({ type: 'int' }) position: number;
  @Index() @Column({ name: 'order_line_id', type: 'uuid', nullable: true }) orderLineId: string | null;
  /** The delivery this line charges for. */
  @Index() @Column({ name: 'shipment_id', type: 'uuid', nullable: true }) shipmentId: string | null;
  @Column({ name: 'product_id', type: 'uuid', nullable: true }) productId: string | null;
  @Column({ length: 250 }) text: string;
  @Column({ type: 'numeric', precision: 14, scale: 3, transformer: quantity }) quantity: number;
  @Column({ name: 'unit_price', type: 'numeric', precision: 14, scale: 2, transformer: quantity }) unitPrice: number;
  @Column(money) amount: number;
  /** What one unit had cost the business. Null: not known, so no profit is worked out for it. */
  @Column({ name: 'unit_cost', type: 'numeric', precision: 16, scale: 4, nullable: true, transformer: quantity }) unitCost: number | null;
}

@Entity('sales_payments')
@Index(['tenantId', 'number'], { unique: true })
@Index(['tenantId', 'customerPartnerId'])
export class SalesPayment extends TenantBaseEntity {
  @Column({ length: 20 }) number: string;
  @Column({ name: 'customer_partner_id', type: 'uuid' }) customerPartnerId: string;
  @Column({ name: 'branch_id', type: 'uuid' }) branchId: string;
  @Column(money) amount: number;
  @Column({ length: 3 }) currency: string;
  @Column({ type: 'varchar', length: 10 }) method: PayMethod;
  @Column({ type: 'varchar', length: 100, nullable: true }) reference: string | null;
  @Column({ name: 'paid_on', type: 'date' }) paidOn: string;
  @Column({ type: 'varchar', length: 500, nullable: true }) note: string | null;
  /** Which invoices it paid, and how much of each. */
  @Column({ type: 'jsonb' }) parts: { invoiceId: string; amount: number }[];
  @Column({ name: 'recorded_by', type: 'uuid' }) recordedBy: string;
  @Column({ name: 'reversed_by', type: 'uuid', nullable: true }) reversedBy: string | null;
  @Column({ name: 'reversed_at', type: 'timestamptz', nullable: true }) reversedAt: Date | null;
  @Column({ name: 'reverse_reason', type: 'varchar', length: 500, nullable: true }) reverseReason: string | null;
}

@Entity('invoice_settings')
export class InvoiceSettings {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ name: 'tax_name', length: 30, default: 'VAT' }) taxName: string;
  @Column({ name: 'tax_rate', type: 'numeric', precision: 5, scale: 2, default: 0, transformer: quantity }) taxRate: number;
  @Column({ name: 'days_to_pay', type: 'int', default: 14 }) daysToPay: number;
  @Column({ name: 'bank_name', length: 100, default: '' }) bankName: string;
  @Column({ name: 'account_name', length: 150, default: '' }) accountName: string;
  @Column({ name: 'account_number', length: 40, default: '' }) accountNumber: string;
  @Column({ length: 500, default: '' }) instructions: string;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}
