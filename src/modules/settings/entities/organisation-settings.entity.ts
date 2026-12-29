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
  /** Its place on the map: where routes start. */
  latitude?: number;
  longitude?: number;
}

/** Small yes/no rules for the business. More are added as modules need them. */
export interface OperationalSettings {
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
  /** Who usually pays for a delivery (modules/cash); each delivery can say otherwise. */
  feeFrom: 'receiver' | 'goods' | 'client' | 'paid';
  /** What a rider earns for a delivery: an amount, or a percentage of its price (modules/rider-pay); a rider can have their own. */
  riderPay: 'none' | 'fixed' | 'percent';
  riderPayValue: number;
  /** The owners read in the morning what waits for them, from this hour (day/morning.service.ts). */
  morningMessage: boolean;
  morningAt: number;
  /** The owners read in the evening how the day went, from this hour (day/evening.service.ts). */
  eveningSummary: boolean;
  eveningAt: number;
  /** How many people work there, as picked when it started, and when a second person has to agree (access/approvals.ts). */
  teamSize: TeamSize | null;
  approvals: ApprovalChoice;
  /** In a small team cash is counted by a second person from this amount on, or when it is short. 0 = always. */
  cashSecondCountFrom: number;
  /** Whose goods this business delivers: of its clients, or its own (a shop with its own riders: no clients, and the money at the door is its own). */
  delivers: Delivers;
  /** A delivery is only closed with the code the receiver has. */
  deliveryCode: boolean;
  /**
   * Off: codes, updates and questions about a delivery go to the client, who tells their own customer. On: Atlas writes to the receiver itself.
   * Whoever sends something about a delivery reads this (`toldTo` in delivery-updates/told-to.ts), never assumes it.
   */
  tellReceivers: boolean;
  /** Messages about deliveries: on or off, the ways (one or more), and when. */
  customerUpdates: boolean;
  customerUpdatesBy: UpdateWay[];
  customerUpdatesWhen: UpdateMoment[];
  /** On the road they also hear where it is every so many minutes. 0 = off. */
  customerUpdatesEvery: number;
  /** Clients have a page of their own, may send deliveries from it, and may pass on a page of one delivery to their customer. */
  clientPages: boolean;
  clientRequests: boolean;
  customerLinks: boolean;
  /** Whoever waits for a delivery sees the rider on a map, once the rider is on the way to them (NEXT in tracking/crew.ts). */
  riderOnMap: boolean;
  /** The rider takes a photo at every delivery, also with the code. */
  photoAlways: boolean;
  /** Money is collected at the door. Off only once everything is settled (cash/still-open.ts). */
  cashAtDoor: boolean;
  /** The page that closes the day. */
  closeDay: boolean;
  /** Ask Atlas, and the AI that reads messages and voice notes. */
  askAtlas: boolean;
  /** Atlas says who could best carry a delivery. */
  suggestRiders: boolean;
  /** A code at sign-in for everybody. Off: only for owners and whoever handles money or people (auth/second-step.service.ts). */
  codeForAll: boolean;
}

/** Parts of Atlas a business can do without. `@NeedsSwitch` refuses their routes, and the web app leaves them out. */
export const SWITCHES = ['clientPages', 'clientRequests', 'customerLinks', 'cashAtDoor', 'closeDay', 'askAtlas', 'suggestRiders'] as const;
export type Switch = (typeof SWITCHES)[number];

export const DELIVERS = ['others', 'own'] as const;
export type Delivers = (typeof DELIVERS)[number];
/** What follows from delivering your own goods: there is no client to tell, to give a page or to bill. */
export const OWN_GOODS = { delivers: 'own', tellReceivers: true, clientPages: false, clientRequests: false, customerLinks: false } as const;
/** Who can pay for a delivery then: the customer at the door, or they did already. */
export const OWN_FEE_FROM = ['receiver', 'paid'];

export const UPDATE_MOMENTS = ['ready', 'on_the_way', 'delayed', 'nearby', 'delivered', 'failed'] as const;
export type UpdateMoment = (typeof UPDATE_MOMENTS)[number];
export const UPDATE_WAYS = ['email', 'sms', 'whatsapp'] as const;
export type UpdateWay = (typeof UPDATE_WAYS)[number];
/** Minutes a business can choose between two messages about where it is; 0 = off. */
export const UPDATE_EVERY = [0, 5, 10, 15, 30, 60, 120, 180];

export const DEFAULT_OPERATIONAL_SETTINGS: OperationalSettings = {
  proofOfDeliveryRequired: false,
  proofMethod: 'signature',
  deliveryLinkHours: 48,
  lostSignalHours: 2,
  stopMinutes: 30,
  offRouteKm: 2,
  askDriverMinutes: 10,
  tellArrivals: true,
  deliveriesUntil: 18,
  feeFrom: 'paid',
  riderPay: 'none',
  riderPayValue: 0,
  morningMessage: true,
  morningAt: 7,
  eveningSummary: true,
  eveningAt: 19,
  teamSize: null,
  approvals: 'auto',
  cashSecondCountFrom: 0,
  delivers: 'others',
  deliveryCode: true,
  tellReceivers: false,
  customerUpdates: true,
  customerUpdatesBy: ['email'],
  customerUpdatesWhen: [...UPDATE_MOMENTS],
  customerUpdatesEvery: 0,
  clientPages: true,
  clientRequests: true,
  customerLinks: true,
  riderOnMap: true,
  photoAlways: false,
  cashAtDoor: true,
  closeDay: true,
  askAtlas: true,
  suggestRiders: true,
  codeForAll: false,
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

  @Column({ length: 5, default: 'en' })
  language: string;

  @Column({ name: 'date_format', length: 12 })
  dateFormat: string;

  @Column({ type: 'jsonb', default: DEFAULT_OPERATIONAL_SETTINGS })
  settings: OperationalSettings;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
