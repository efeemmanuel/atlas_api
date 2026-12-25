/**
 * Product catalogue kept in code (it only changes when the product changes):
 *  - MODULES: every feature a business can switch on or off, and what it needs first
 *  - PACKS: the three sector packs and the modules in each
 *  - MODELS: the kinds of business inside a pack, and which modules each starts with
 *  - COUNTRIES: defaults filled in when a business registers
 */

export interface ModuleDef {
  key: string;
  name: string;
  /** Modules that must be ON before this one can be switched on. */
  requires: string[];
}

export const MODULES: ModuleDef[] = [
  { key: 'branches', name: 'Branch management', requires: [] },
  { key: 'products', name: 'Products', requires: [] },
  { key: 'locations', name: 'Warehouses', requires: [] },
  { key: 'inventory', name: 'Inventory', requires: ['products', 'locations'] },
  { key: 'counts', name: 'Stock counts', requires: ['inventory'] },
  // In no pack: a process counts goods in and out by itself. For a business that also wants these as records of their own.
  { key: 'stock_records', name: 'Separate stock records', requires: ['inventory'] },
  // In no pack either: a process moves goods between warehouses by itself.
  { key: 'transfers', name: 'Separate transfers', requires: ['inventory'] },
  { key: 'customers', name: 'Customers', requires: [] },
  { key: 'orders', name: 'Orders', requires: ['customers', 'products'] },
  { key: 'invoices', name: 'Invoices and payments', requires: ['customers'] },
  { key: 'suppliers', name: 'Suppliers', requires: [] },
  { key: 'production', name: 'Production', requires: ['inventory'] },
  { key: 'fleet', name: 'Fleet and drivers', requires: [] },
  { key: 'hires', name: 'Vehicles given out', requires: ['fleet'] },
  // Works without vehicles or drivers of its own: anybody can carry a delivery.
  { key: 'shipments', name: 'Shipments', requires: [] },
  { key: 'routes', name: 'Routes', requires: ['shipments', 'fleet'] },
  { key: 'cash', name: 'Cash on delivery', requires: ['shipments'] },
  { key: 'costs', name: 'Delivery costs', requires: ['shipments'] },
  { key: 'plans', name: 'Processes', requires: [] },
  { key: 'reports', name: 'Dashboard and reports', requires: [] },
  { key: 'analytics', name: 'Analytics and forecasts', requires: ['reports'] },
  { key: 'warnings', name: 'Early warnings', requires: [] },
  { key: 'alerts', name: 'Notifications', requires: [] },
  { key: 'staff', name: 'Staff management', requires: [] },
  { key: 'assistant', name: 'Ask Atlas', requires: ['analytics'] },
  { key: 'ai_orders', name: 'AI order capture', requires: ['orders'] },
  { key: 'ai_paperwork', name: 'AI paperwork reading', requires: [] },
];

export const MODULE_KEYS = MODULES.map((m) => m.key);

export const findModule = (key: string) => MODULES.find((m) => m.key === key);

/** Modules that need `key` (switching `key` off is blocked while these are on). */
export const dependentsOf = (key: string) => MODULES.filter((m) => m.requires.includes(key)).map((m) => m.key);

/** Kept for businesses from before the packs. */
export enum SectorPreset {
  DISTRIBUTOR = 'distributor',
  TRANSPORT = 'transport',
  MANUFACTURER = 'manufacturer',
  RETAILER = 'retailer',
  CUSTOM = 'custom',
}

/**
 * The three sector packs. A business has Logistics, Supply chain, or both; Analytics goes on top of either.
 * Each brings its own intelligence: Logistics suggests routes and watches deliveries and vehicles, Supply chain watches the goods,
 * and Analytics answers questions about the whole business.
 */
export type PackKey = 'logistics' | 'supply_chain' | 'analytics';
/** Every pack's list must satisfy the "requires" rules above (a test checks this). */
export const PACKS: { key: PackKey; name: string; description: string; art: string; color: string; features: string[] }[] = [
  {
    key: 'logistics', name: 'Logistics', description: 'Drivers, vehicles, deliveries and routes, followed live on the map.', art: 'truck', color: '#2563eb',
    features: ['branches', 'customers', 'fleet', 'hires', 'shipments', 'cash', 'routes', 'costs', 'reports', 'alerts', 'warnings'],
  },
  {
    key: 'supply_chain', name: 'Supply chain', description: 'Goods from the day they come in, through your warehouses, to the customer.', art: 'warehouse', color: '#0f766e',
    features: ['branches', 'products', 'locations', 'inventory', 'suppliers', 'customers', 'orders', 'invoices', 'plans', 'reports', 'alerts', 'warnings'],
  },
  {
    key: 'analytics', name: 'Analytics', description: 'Forecasts, comparisons and Ask Atlas, over everything the business does. Goes on top of the other packs.', art: 'parcel', color: '#7c3aed',
    features: ['reports', 'analytics', 'assistant'],
  },
];

/**
 * Business models: what kind of business it is, inside its pack, one for each pack a business has. A model's features take the place of its pack's; the Atlas team ticks and unticks the rest for each business.
 * They are the same for everybody, so they live here and not in a table. A business without one gets everything in its pack, as before.
 */
export interface ModelFeature {
  key: string;
  /** Ticked when the model is chosen. */
  on: boolean;
  /** What it is for in this kind of business. */
  about: string;
  /** What the business does without when it is off. */
  without?: string;
}
export interface BusinessModel {
  key: string;
  pack: PackKey;
  name: string;
  description: string;
  /** It can't work without these. */
  always: string[];
  features: ModelFeature[];
}
export const MODELS: BusinessModel[] = [
  {
    key: 'dispatch', pack: 'logistics', name: 'Dispatch',
    description: 'Has its own vehicles and moves things for other businesses and people, by the delivery or by the month.',
    always: ['fleet', 'shipments', 'customers'],
    features: [
      { key: 'reports', on: true, about: 'The figures of the day on the first screen, and reports.', without: 'There is no dashboard.' },
      { key: 'hires', on: true, about: 'Vehicles given to a driver who pays for them, or to a client by the day, week or month: who has which one, and who is late.', without: 'What drivers and clients owe for a vehicle is not kept anywhere.' },
      { key: 'cash', on: true, about: 'Money collected at the door: what each driver holds, who counted it, and what each client is owed.', without: 'Drivers can still collect money, but nobody sees who holds it or whose it is.' },
      { key: 'invoices', on: true, about: 'Bill clients and see who has paid.', without: 'What clients owe is not kept anywhere.' },
      { key: 'costs', on: true, about: 'Fuel, repairs and other costs of each trip.', without: 'What a trip or a vehicle really earned is not known.' },
      { key: 'alerts', on: true, about: 'Tells people about late deliveries and papers that run out.', without: 'Nobody is told when a delivery is late or a licence runs out.' },
      { key: 'warnings', on: true, about: 'Points out what is going wrong before it costs money.' },
      { key: 'routes', on: false, about: 'The best order of stops, when one driver carries several deliveries.' },
      { key: 'branches', on: false, about: 'For a business that works from more than one office.' },
      { key: 'staff', on: false, about: 'Departments, leave and who stands in for whom.' },
    ],
  },
  {
    key: 'transport', pack: 'logistics', name: 'Transport company',
    description: 'Has trucks, vans or buses and carries loads for other companies, mostly from town to town.',
    always: ['fleet', 'shipments', 'customers'],
    features: [
      { key: 'reports', on: true, about: 'The figures of the day on the first screen, and reports.', without: 'There is no dashboard.' },
      { key: 'costs', on: true, about: 'Fuel, tolls, trip money and what each trip earned.', without: 'What a trip or a vehicle really earned is not known.' },
      { key: 'invoices', on: true, about: 'Bill clients and see who has paid.', without: 'What clients owe is not kept anywhere.' },
      { key: 'alerts', on: true, about: 'Tells people about late loads and papers that run out.', without: 'Nobody is told when a load is late or a licence runs out.' },
      { key: 'warnings', on: true, about: 'Points out what is going wrong before it costs money.' },
      { key: 'routes', on: false, about: 'The best order of stops, when one vehicle carries several loads.' },
      { key: 'hires', on: false, about: 'Vehicles given to a driver who pays for them, or to a client by the day, week or month.' },
      { key: 'cash', on: false, about: 'Money collected at the door, who holds it and whose it is.' },
      { key: 'branches', on: false, about: 'For a business that works from more than one office.' },
      { key: 'staff', on: false, about: 'Departments, leave and who stands in for whom.' },
    ],
  },
  {
    key: 'goods_owner', pack: 'logistics', name: 'Business that sends goods',
    description: 'Sells goods and sends them with any rider or driver. Follows each delivery on the map, and so can the customer. Needs no vehicles or drivers of its own.',
    always: ['shipments', 'customers'],
    features: [
      { key: 'reports', on: true, about: 'The figures of the day on the first screen, and reports.', without: 'There is no dashboard.' },
      { key: 'alerts', on: true, about: 'Tells people about late deliveries.', without: 'Nobody is told when a delivery is late.' },
      { key: 'warnings', on: true, about: 'Points out what is going wrong before it costs money.' },
      { key: 'fleet', on: false, about: 'Vehicles and drivers of its own, when some deliveries go with them.' },
      { key: 'costs', on: false, about: 'What each delivery cost to send.' },
      { key: 'branches', on: false, about: 'For a business that works from more than one place.' },
    ],
  },
  {
    key: 'small_business', pack: 'supply_chain', name: 'Small business owner',
    description: 'Sells goods, online or from a shop. Keeps the stock, fills in orders and sees who has paid. One person can do it all.',
    always: ['products', 'locations', 'inventory', 'customers', 'orders'],
    features: [
      { key: 'reports', on: true, about: 'The figures of the day on the first screen, and reports.', without: 'There is no dashboard.' },
      { key: 'invoices', on: true, about: 'Bill customers and see who has paid.', without: 'What customers owe is not kept anywhere.' },
      { key: 'alerts', on: true, about: 'Tells people when stock runs low.', without: 'Nobody is told when something runs out.' },
      { key: 'warnings', on: true, about: 'Points out what is going wrong before it costs money.' },
      { key: 'suppliers', on: false, about: 'Who the goods are bought from.' },
      { key: 'plans', on: false, about: 'Goods counted by one person and approved by another. For a business with staff in a warehouse.' },
      { key: 'branches', on: false, about: 'For a business with more than one shop.' },
    ],
  },
];
export const MODEL_KEYS = MODELS.map((m) => m.key);
export const findModel = (key: string | null | undefined) => MODELS.find((m) => m.key === key);
/** The names of a business's models, as people call them. */
export const modelNames = (keys: string[] | null | undefined) => (keys ?? []).flatMap((k) => findModel(k)?.name ?? []);
/** What a model starts with. */
export const modelFeatures = (m: BusinessModel) => [...m.always, ...m.features.filter((f) => f.on).map((f) => f.key)];

/**
 * There are only these three. Packs from before (these four, and any the Atlas team made) are taken away at the next start; this is what a business that had one of the four gets.
 */
export const OLD_PACKS: { preset: SectorPreset; name: string; now: PackKey[] }[] = [
  { preset: SectorPreset.DISTRIBUTOR, name: 'Distributor', now: ['logistics', 'supply_chain', 'analytics'] },
  { preset: SectorPreset.TRANSPORT, name: 'Transport company', now: ['logistics', 'analytics'] },
  { preset: SectorPreset.MANUFACTURER, name: 'Manufacturer', now: ['supply_chain', 'analytics'] },
  { preset: SectorPreset.RETAILER, name: 'Retailer', now: ['supply_chain', 'analytics'] },
];

export interface CountryDef {
  code: string;
  name: string;
  currency: string;
  timezone: string;
  phonePrefix: string; // without "+"
  dateFormat: string;
}

export const COUNTRIES: CountryDef[] = [
  { code: 'NG', name: 'Nigeria', currency: 'NGN', timezone: 'Africa/Lagos', phonePrefix: '234', dateFormat: 'DD/MM/YYYY' },
  { code: 'GH', name: 'Ghana', currency: 'GHS', timezone: 'Africa/Accra', phonePrefix: '233', dateFormat: 'DD/MM/YYYY' },
  { code: 'KE', name: 'Kenya', currency: 'KES', timezone: 'Africa/Nairobi', phonePrefix: '254', dateFormat: 'DD/MM/YYYY' },
  { code: 'ZA', name: 'South Africa', currency: 'ZAR', timezone: 'Africa/Johannesburg', phonePrefix: '27', dateFormat: 'YYYY-MM-DD' },
  { code: 'GB', name: 'United Kingdom', currency: 'GBP', timezone: 'Europe/London', phonePrefix: '44', dateFormat: 'DD/MM/YYYY' },
  { code: 'US', name: 'United States', currency: 'USD', timezone: 'America/New_York', phonePrefix: '1', dateFormat: 'MM/DD/YYYY' },
];

/** Used when a business registers from a country not in the list yet. */
export const FALLBACK_COUNTRY: Omit<CountryDef, 'code' | 'name'> = {
  currency: 'USD',
  timezone: 'UTC',
  phonePrefix: '',
  dateFormat: 'YYYY-MM-DD',
};

export const findCountry = (code: string) => COUNTRIES.find((c) => c.code === code);
