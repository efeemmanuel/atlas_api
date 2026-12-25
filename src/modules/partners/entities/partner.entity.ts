/**
 * Partners: customers and suppliers in one table. A partner can be either or both.
 * Partners belong to the whole business; branchId is a "home" branch for filtering, not access.
 */
import { Column, Entity, Index, ValueTransformer } from 'typeorm';
import { TenantBaseEntity } from '../../../common/entities/base.entity';

const numeric: ValueTransformer = {
  to: (v: number | null | undefined) => v,
  from: (v: string | null) => (v === null ? null : Number(v)),
};

export enum PartnerType {
  BUSINESS = 'business',
  INDIVIDUAL = 'individual',
}

export enum PartnerTier {
  MANUFACTURER = 'manufacturer',
  DISTRIBUTOR = 'distributor',
  WHOLESALER = 'wholesaler',
  RETAILER = 'retailer',
  END_CONSUMER = 'end_consumer',
}

export const UPDATES_BY = ['email', 'sms', 'whatsapp'] as const;
export type UpdatesBy = (typeof UPDATES_BY)[number];

export enum PartnerStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
}

export enum AddressType {
  BILLING = 'billing',
  DELIVERY = 'delivery',
}

@Entity('partners')
@Index(['tenantId', 'code'], { unique: true })
export class Partner extends TenantBaseEntity {
  /** CUS-00001 (customers) or SUP-00001 (suppliers only). Given by the system. */
  @Column({ length: 20 })
  code: string;

  @Column({ length: 200 })
  name: string;

  @Column({ type: 'enum', enum: PartnerType, default: PartnerType.BUSINESS })
  type: PartnerType;

  @Column({ name: 'is_customer', default: false })
  isCustomer: boolean;

  @Column({ name: 'is_supplier', default: false })
  isSupplier: boolean;

  @Column({ type: 'enum', enum: PartnerTier, nullable: true })
  tier: PartnerTier | null;

  @Column({ name: 'contact_person', type: 'varchar', length: 150, nullable: true })
  contactPerson: string | null;

  @Index()
  @Column({ type: 'varchar', length: 254, nullable: true })
  email: string | null;

  /** International format, e.g. +2348031234567. */
  @Index()
  @Column({ type: 'varchar', length: 20, nullable: true })
  phone: string | null;

  @Column({ name: 'tax_id', type: 'varchar', length: 50, nullable: true })
  taxId: string | null;

  /** How this customer hears about deliveries. Null = the business's usual way; none = no messages. */
  @Column({ name: 'updates_by', type: 'varchar', length: 10, nullable: true })
  updatesBy: UpdatesBy | 'none' | null;

  /** When this customer agreed to get news and offers, as the business says; null = never asked, or said no. News about their own deliveries doesn't need it. */
  @Column({ name: 'news_agreed_at', type: 'timestamptz', nullable: true })
  newsAgreedAt: Date | null;

  @Column({ name: 'branch_id', type: 'uuid', nullable: true })
  branchId: string | null;

  @Column({ type: 'varchar', length: 2000, nullable: true })
  notes: string | null;

  @Column({ type: 'enum', enum: PartnerStatus, default: PartnerStatus.ACTIVE })
  status: PartnerStatus;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;
}

@Entity('partner_addresses')
@Index(['partnerId', 'type'])
export class PartnerAddress extends TenantBaseEntity {
  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId: string;

  @Column({ type: 'enum', enum: AddressType })
  type: AddressType;

  /** e.g. "Ikeja shop" */
  @Column({ type: 'varchar', length: 100, nullable: true })
  label: string | null;

  @Column({ length: 200 })
  line1: string;

  @Column({ type: 'varchar', length: 200, nullable: true })
  line2: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  city: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  state: string | null;

  /** Two-letter code, e.g. NG. */
  @Column({ length: 2 })
  country: string;

  @Column({ name: 'postal_code', type: 'varchar', length: 20, nullable: true })
  postalCode: string | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: numeric })
  latitude: number | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true, transformer: numeric })
  longitude: number | null;

  /** The person who receives goods here. */
  @Column({ name: 'contact_name', type: 'varchar', length: 150, nullable: true })
  contactName: string | null;

  @Column({ name: 'contact_phone', type: 'varchar', length: 20, nullable: true })
  contactPhone: string | null;

  /** One default per type per partner. */
  @Column({ name: 'is_default', default: false })
  isDefault: boolean;
}
