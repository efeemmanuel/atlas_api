/**
 * One row per business: its profile and regional settings.
 * Created at registration with defaults from the business's country.
 */
import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { ApprovalChoice, TeamSize } from '../../access/approvals';

export interface Address {
  line1?: string;
  city?: string;
  state?: string;
  country?: string;
}

/** Small yes/no rules for the business. More are added as modules need them. */
export interface OperationalSettings {
  allowNegativeStock: boolean;
  allowBackorders: boolean;
  proofOfDeliveryRequired: boolean;
  /** How the receiver confirms: one-time code, name + signature, or both. */
  proofMethod: 'code' | 'signature' | 'both';
  /** How long a delivery link stays open. */
  deliveryLinkHours: number;
  /** Say so when nothing was heard from a tracked load on the road for this many hours. 0 = never. */
  lostSignalHours: number;
  /** On the road: a stop this long is noted (0 = never), and so is leaving the planned road by this many km (0 = never). */
  stopMinutes: number;
  offRouteKm: number;
  /** Atlas asks the driver first; without an answer the office hears after this many minutes. */
  askDriverMinutes: number;
  /** Tell the office when a load reaches its customer. */
  tellArrivals: boolean;
  /** The last hour of the day customers take deliveries, to see beforehand what will be late. */
  deliveriesUntil: number;
  /** Before a vehicle leaves: these points are checked, and a failed one that `must` be right holds it. */
  safetyCheck: boolean;
  safetyItems: { name: string; must: boolean }[];
  /** The doors are sealed when it leaves, and whoever receives the goods reads the number. */
  sealTrucks: boolean;
  /** Haulage: two people count what is loaded and what comes off, and the papers a load across the border needs. */
  countTwice: boolean;
  borderPapers: string[];
  /** Waiting at a customer: free for so many minutes, then this much an hour. 0 = not charged. */
  freeWaitMinutes: number;
  waitPrice: number;
  /** Who usually pays for a delivery (modules/cash); each delivery can say otherwise. */
  feeFrom: 'receiver' | 'goods' | 'client' | 'paid';
  /** Say so when more fuel was bought than the distance needs, by this many percent. */
  fuelExtraPercent: number;
  /** The owners read in the evening how the day went, from this hour (warnings/evening.service.ts). */
  eveningSummary: boolean;
  eveningAt: number;
  /** How far from where it unloads a load for the way back may be. */
  returnKm: number;
  /** How many people work there, as picked when it started, and when a second person has to agree (access/approvals.ts). */
  teamSize: TeamSize | null;
  approvals: ApprovalChoice;
  /** In a small team cash is counted by a second person from this amount on, or when it is short. 0 = always. */
  cashSecondCountFrom: number;
  /** Selling below a product's price needs approval. */
  fixedPrices: boolean;
  /** Every delivery needs the code, which goes only to the number saved for the customer. */
  codeToCustomer: boolean;
  /** Messages to customers about their deliveries: on or off, the ways (one or more), and when. */
  customerUpdates: boolean;
  customerUpdatesBy: UpdateWay[];
  customerUpdatesWhen: UpdateMoment[];
  /** On the road they also hear where it is every so many minutes. 0 = off. */
  customerUpdatesEvery: number;
}

export const SAFETY_ITEMS = [
  { name: 'Tyres', must: true }, { name: 'Brakes', must: true }, { name: 'Lights and indicators', must: true }, { name: 'Oil and water', must: true }, { name: 'Papers on board', must: true },
  { name: 'Goods tied and covered', must: false }, { name: 'Spare tyre, jack and triangle', must: false },
];
/** No apostrophes: these words are also the default of a column. What such a load usually needs; each business has its own list. */
export const BORDER_PAPERS = ['Commercial invoice', 'Packing list', 'Customs declaration', 'Certificate of origin', 'Vehicle papers and insurance for the other country', 'Passport or travel certificate of the driver'];
export const UPDATE_MOMENTS = ['ready', 'on_the_way', 'delayed', 'nearby', 'delivered', 'failed'] as const;
export type UpdateMoment = (typeof UPDATE_MOMENTS)[number];
export const UPDATE_WAYS = ['email', 'sms', 'whatsapp'] as const;
export type UpdateWay = (typeof UPDATE_WAYS)[number];
/** Minutes a business can choose between two messages about where it is; 0 = off. */
export const UPDATE_EVERY = [0, 5, 10, 15, 30, 60, 120, 180];

export const DEFAULT_OPERATIONAL_SETTINGS: OperationalSettings = {
  allowNegativeStock: false,
  allowBackorders: false,
  proofOfDeliveryRequired: true,
  proofMethod: 'code',
  deliveryLinkHours: 48,
  lostSignalHours: 2,
  stopMinutes: 30,
  offRouteKm: 2,
  askDriverMinutes: 10,
  tellArrivals: true,
  deliveriesUntil: 18,
  safetyCheck: false,
  safetyItems: SAFETY_ITEMS.map((i) => ({ ...i })),
  sealTrucks: false,
  countTwice: false,
  borderPapers: [...BORDER_PAPERS],
  freeWaitMinutes: 60,
  waitPrice: 0,
  feeFrom: 'client',
  fuelExtraPercent: 25,
  returnKm: 50,
  eveningSummary: false,
  eveningAt: 19,
  teamSize: null,
  approvals: 'auto',
  cashSecondCountFrom: 0,
  fixedPrices: false,
  codeToCustomer: false,
  customerUpdates: false,
  customerUpdatesBy: ['email'],
  customerUpdatesWhen: [...UPDATE_MOMENTS],
  customerUpdatesEvery: 0,
};

@Entity('organisation_settings')
export class OrganisationSettings {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'legal_name', type: 'varchar', length: 200, nullable: true })
  legalName: string | null;

  @Column({ name: 'trading_name', length: 150 })
  tradingName: string;

  @Column({ name: 'contact_email', type: 'varchar', length: 254, nullable: true })
  contactEmail: string | null;

  // Always saved in international format, e.g. +2348031234567.
  @Column({ name: 'contact_phone', type: 'varchar', length: 20, nullable: true })
  contactPhone: string | null;

  @Column({ type: 'jsonb', default: {} })
  address: Address;

  @Column({ length: 2 })
  country: string;

  @Column({ length: 3 })
  currency: string;

  @Column({ length: 64 })
  timezone: string;

  /** Branding: the business's main colour (#RRGGBB). Null = Atlas default. */
  @Column({ name: 'brand_color', type: 'varchar', length: 7, nullable: true })
  brandColor: string | null;

  /** Branding: logo image URL (e.g. from POST /files). Null = Atlas logo. */
  @Column({ name: 'logo_url', type: 'varchar', length: 500, nullable: true })
  logoUrl: string | null;

  /** Appearance (set by an admin for everyone in the business): glass | clean | midnight | command | tower. */
  @Column({ length: 20, default: 'glass' })
  theme: string;

  /** Appearance: the set of 3D models and scenes: city | harbour | dispatch | night | hologram | toys. */
  @Column({ name: 'scene_pack', length: 20, default: 'city' })
  scenePack: string;

  /** Appearance: show 3D illustrations (off = flat icons). */
  @Column({ name: 'show_3d', default: true })
  show3d: boolean;

  /** Appearance: moving trucks, routes and transitions. */
  @Column({ default: true })
  animations: boolean;

  /** Appearance: sign-in, password and invitation pages show this business's look too (off = Atlas's own page). */
  @Column({ name: 'themed_sign_in', default: false })
  themedSignIn: boolean;

  @Column({ length: 5, default: 'en' })
  language: string;

  @Column({ name: 'date_format', length: 12 })
  dateFormat: string;

  @Column({ type: 'jsonb', default: DEFAULT_OPERATIONAL_SETTINGS })
  settings: OperationalSettings;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
