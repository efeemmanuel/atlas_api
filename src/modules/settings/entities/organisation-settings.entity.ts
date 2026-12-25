/**
 * One row per business: its profile and regional settings.
 * Created at registration with defaults from the business's country.
 */
import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { SectorPreset } from '../catalog';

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
  /** Chain of custody: which handovers need a maker + a different checker whose counts agree. */
  checkProduction: boolean;
  checkTransferDispatch: boolean;
  checkTransferReceive: boolean;
  checkShipmentLoading: boolean;
  /** Nobody counts the same goods at two stages. */
  countStagesApart: boolean;
  /** Atlas picks who checks, by chance; if they don't come, somebody else after this many minutes. */
  pickChecker: boolean;
  repickMinutes: number;
  /** A supervisor settles it after so many differences between the two counts. 0 = they recount until they agree. */
  supervisorAfter: number;
  /** Theft protection. Damage, losses and finds are reported and approved by somebody else, instead of changing stock at once. */
  lossReports: boolean;
  /** ... damage needs a photo, a second person who saw it, and an approver from outside the branch. */
  lossPhoto: boolean;
  lossWitness: boolean;
  lossOutside: boolean;
  /** Counts nobody is told about beforehand: how many a month in each warehouse (0 = none), and how many products each. */
  surpriseCounts: number;
  surpriseProducts: number;
  /** Selling below a product's price needs approval. */
  fixedPrices: boolean;
  /** Every delivery needs the code, which goes only to the number saved for the customer. */
  codeToCustomer: boolean;
  /** Messages to customers about their deliveries: on or off, the usual way, and when. */
  customerUpdates: boolean;
  customerUpdatesBy: 'email' | 'sms' | 'whatsapp';
  customerUpdatesWhen: UpdateMoment[];
}

export const SAFETY_ITEMS = [
  { name: 'Tyres', must: true }, { name: 'Brakes', must: true }, { name: 'Lights and indicators', must: true }, { name: 'Oil and water', must: true }, { name: 'Papers on board', must: true },
  { name: 'Goods tied and covered', must: false }, { name: 'Spare tyre, jack and triangle', must: false },
];
export const UPDATE_MOMENTS = ['ready', 'on_the_way', 'delayed', 'nearby', 'delivered', 'failed'] as const;
export type UpdateMoment = (typeof UPDATE_MOMENTS)[number];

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
  freeWaitMinutes: 60,
  waitPrice: 0,
  feeFrom: 'client',
  fuelExtraPercent: 25,
  returnKm: 50,
  eveningSummary: false,
  eveningAt: 19,
  checkProduction: false,
  checkTransferDispatch: false,
  checkTransferReceive: false,
  checkShipmentLoading: false,
  countStagesApart: false,
  pickChecker: false,
  repickMinutes: 30,
  supervisorAfter: 0,
  lossReports: false,
  lossPhoto: false,
  lossWitness: false,
  lossOutside: false,
  surpriseCounts: 0,
  surpriseProducts: 5,
  fixedPrices: false,
  codeToCustomer: false,
  customerUpdates: false,
  customerUpdatesBy: 'email',
  customerUpdatesWhen: [...UPDATE_MOMENTS],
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

  @Column({ name: 'sector_preset', type: 'enum', enum: SectorPreset, default: SectorPreset.CUSTOM })
  sectorPreset: SectorPreset;

  @Column({ type: 'jsonb', default: DEFAULT_OPERATIONAL_SETTINGS })
  settings: OperationalSettings;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
