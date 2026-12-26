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
  { key: 'customers', name: 'Customers', requires: [] },
  { key: 'orders', name: 'Orders', requires: ['customers', 'products'] },
  { key: 'invoices', name: 'Invoices and payments', requires: ['customers'] },
  { key: 'suppliers', name: 'Suppliers', requires: [] },
  { key: 'production', name: 'Production', requires: ['inventory'] },
  { key: 'fleet', name: 'Fleet and drivers', requires: [] },
  { key: 'hires', name: 'Vehicles given out', requires: ['fleet'] },
  { key: 'passengers', name: 'Trips and tickets', requires: ['fleet'] },
  // Works without vehicles or drivers of its own: anybody can carry a delivery.
  { key: 'shipments', name: 'Shipments', requires: [] },
  { key: 'routes', name: 'Routes', requires: ['shipments', 'fleet'] },
  { key: 'cash', name: 'Cash on delivery', requires: ['shipments'] },
  { key: 'waybills', name: 'Waybills and checkpoints', requires: ['shipments'] },
  { key: 'costs', name: 'Delivery costs', requires: ['shipments'] },
  { key: 'plans', name: 'Processes', requires: [] },
  { key: 'reports', name: 'Dashboard and reports', requires: [] },
  { key: 'analytics', name: 'Analytics and forecasts', requires: ['reports'] },
  { key: 'warnings', name: 'Early warnings', requires: [] },
  { key: 'alerts', name: 'Notifications', requires: [] },
  // In no pack's usual list, but every kind of business can tick it.
  { key: 'staff', name: 'Staff management', requires: [] },
  { key: 'assistant', name: 'Ask Atlas', requires: ['analytics'] },
];

export const MODULE_KEYS = MODULES.map((m) => m.key);

export const findModule = (key: string) => MODULES.find((m) => m.key === key);

/** Modules that need `key` (switching `key` off is blocked while these are on). */
export const dependentsOf = (key: string) => MODULES.filter((m) => m.requires.includes(key)).map((m) => m.key);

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
    features: ['branches', 'customers', 'fleet', 'hires', 'shipments', 'cash', 'invoices', 'routes', 'waybills', 'costs', 'reports', 'alerts', 'warnings'],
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
 * Business models: what kind of business it is, inside its pack. A business can be several in one pack, and gets the features of all of them.
 * A feature belongs to ONE kind in its pack (`own`), or is one that every kind there can tick (SHARED). A test holds this.
 * They are the same for everybody, so they live here and not in a table. A business without one gets its pack's usual features.
 */
export interface ModelFeature {
  key: string;
  /** Ticked when the model is chosen. */
  on: boolean;
  /** What it is for in this kind of business. */
  about: string;
  /** What the business does without when it is off. */
  without?: string;
  /** Every kind in the pack can tick it. */
  shared?: true;
}
export interface BusinessModel {
  key: string;
  pack: PackKey;
  name: string;
  description: string;
  /** How its work goes, step by step. */
  flow: string[];
  /** It can't work without these. */
  always: string[];
  /** Its own first, then the shared ones. */
  features: ModelFeature[];
}

const REPORTS: ModelFeature = { key: 'reports', on: true, about: 'The figures of the day on the first screen, and reports.', without: 'There is no dashboard.' };
const WARNINGS: ModelFeature = { key: 'warnings', on: true, about: 'Points out what is going wrong before it costs money.' };
const STAFF: ModelFeature = { key: 'staff', on: false, about: 'Departments, leave and who stands in for whom.' };
const SHARED: Record<'logistics' | 'supply_chain', ModelFeature[]> = {
  logistics: [
    REPORTS,
    { key: 'invoices', on: true, about: 'Bill clients and see who has paid.', without: 'What clients owe is not kept anywhere.' },
    { key: 'alerts', on: true, about: 'Tells people when something is late and when papers run out.', without: 'Nobody is told when something is late or a licence runs out.' },
    WARNINGS,
    { key: 'hires', on: false, about: 'Vehicles given to a driver who pays for them, or to a client by the day, week or month: who has which one, and who is late.' },
    { key: 'branches', on: false, about: 'For a business that works from more than one office.' },
    STAFF,
  ],
  supply_chain: [
    REPORTS,
    { key: 'orders', on: false, about: 'What customers order, from the first call until it is handed over.' },
    { key: 'invoices', on: true, about: 'Bill customers and see who has paid.', without: 'What customers owe is not kept anywhere.' },
    { key: 'alerts', on: true, about: 'Tells people when stock runs low or something is late.', without: 'Nobody is told when something runs out.' },
    WARNINGS,
    { key: 'suppliers', on: false, about: 'Who the goods are bought from.' },
    { key: 'plans', on: false, about: 'Goods counted by one person and approved by another. For a business with staff in a warehouse.' },
    { key: 'branches', on: false, about: 'For a business with more than one shop or warehouse town.' },
    STAFF,
  ],
};
/** `starts`: shared ones this kind starts with, though they are usually off. `skips`: the other way round. */
const model = ({ own = [], starts = [], skips = [], ...m }: Omit<BusinessModel, 'features'> & { own?: ModelFeature[]; starts?: string[]; skips?: string[] }): BusinessModel => ({
  ...m,
  features: [...own, ...SHARED[m.pack as keyof typeof SHARED].filter((f) => !m.always.includes(f.key)).map((f) => ({ ...f, on: (f.on && !skips.includes(f.key)) || starts.includes(f.key), shared: true as const }))],
});

export const MODELS: BusinessModel[] = [
  model({
    key: 'dispatch', pack: 'logistics', name: 'Dispatch company',
    description: 'Picks up parcels and drops them off for other people and businesses, by bike, car or van.',
    flow: ['Request', 'Rider', 'Pickup', 'Drop-off with proof', 'Charge'],
    always: ['fleet', 'shipments', 'customers'], starts: ['hires'],
    own: [
      { key: 'cash', on: true, about: 'Money collected at the door: what each driver holds, who counted it, and what each client is owed.', without: 'Drivers can still collect money, but nobody sees who holds it or whose it is.' },
    ],
  }),
  model({
    // 'transport' was the first name of Haulage, so this one is never called that in the data.
    key: 'passengers', pack: 'logistics', name: 'Passenger transport company',
    description: 'Carries people by bus between towns: plans trips, sells seats, and keeps a passenger list for every bus.',
    flow: ['Trip', 'Seats sold', 'Boarding', 'On the way', 'Arrived'],
    always: ['fleet', 'passengers'], skips: ['invoices'],
  }),
  model({
    key: 'haulage', pack: 'logistics', name: 'Haulage company',
    description: 'Carries big loads by truck for other companies: within a state, between states or across a border.',
    flow: ['Load', 'Waybill', 'Truck', 'Loading', 'Checkpoints', 'Delivery with proof', 'Invoice'],
    always: ['fleet', 'shipments', 'customers'],
    own: [
      { key: 'waybills', on: true, about: 'A waybill to print for each load, the checkpoints on its way, border papers, and two people counting what is loaded and unloaded.', without: 'The driver leaves without a waybill, and nobody sees which checkpoint a load has passed.' },
      { key: 'costs', on: true, about: 'Trip money, fuel, tolls and what each load earned.', without: 'What a load or a truck really earned is not known.' },
      { key: 'routes', on: false, about: 'The best order of stops, when one truck carries several loads.' },
    ],
  }),
  model({
    key: 'small_business', pack: 'supply_chain', name: 'Small business owner',
    description: 'Buys goods and sells them, in a shop or online. Keeps the stock, takes orders and sees who has paid. One person can run it all.',
    flow: ['Goods come in', 'Stock', 'Order', 'Handed over or sent', 'Paid'],
    always: ['products', 'locations', 'inventory', 'customers', 'orders'],
  }),
  model({
    key: 'own_production', pack: 'supply_chain', name: 'Manufacturer',
    description: 'Makes the goods it sells: materials come in, a recipe turns them into goods, and the goods go into stock.',
    flow: ['Materials come in', 'Recipe', 'Production', 'Stock', 'Order'],
    always: ['products', 'locations', 'inventory', 'production', 'customers'], starts: ['orders', 'suppliers'],
  }),
  model({
    key: 'own_logistics', pack: 'supply_chain', name: 'Business with its own delivery',
    description: 'Sells goods and takes them to its customers with its own riders, vans or trucks. Its customers can follow each delivery on the map.',
    flow: ['Order or request', 'Rider or driver', 'On the way', 'Delivered with proof'],
    always: ['shipments', 'customers'],
    own: [
      { key: 'fleet', on: true, about: 'Its own vehicles and drivers.', without: 'Every delivery goes with a rider from outside, by name and phone number.' },
      { key: 'costs', on: false, about: 'What each delivery cost to send.' },
    ],
  }),
];
/** What may ever be ticked for a business with these packs. Whatever belongs to another pack is refused, wherever it is ticked. */
export const allowedIn = (packs: (string | null)[]): Set<string> => {
  const keys = [...PACKS.filter((p) => packs.includes(p.key)).flatMap((p) => p.features), ...MODELS.filter((m) => packs.includes(m.pack)).flatMap((m) => [...m.always, ...m.features.map((f) => f.key)])];
  return new Set(keys);
};
export const MODEL_KEYS = MODELS.map((m) => m.key);
export const findModel = (key: string | null | undefined) => MODELS.find((m) => m.key === key);
/** The names of a business's models, as people call them now (`kinds` from kinds.ts). */
export const modelNames = (keys: string[] | null | undefined, kinds: BusinessModel[]) => (keys ?? []).flatMap((k) => kinds.find((m) => m.key === k)?.name ?? []);
/** What a model starts with. */
export const modelFeatures = (m: BusinessModel) => [...m.always, ...m.features.filter((f) => f.on).map((f) => f.key)];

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
