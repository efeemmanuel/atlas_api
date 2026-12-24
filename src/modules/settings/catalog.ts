/**
 * Product catalogue kept in code (it only changes when the product changes):
 *  - MODULES: every feature a business can switch on or off, and what it needs first
 *  - PACKS: the three sector packs and the modules in each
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
  { key: 'transfers', name: 'Transfers', requires: ['inventory'] },
  { key: 'customers', name: 'Customers', requires: [] },
  { key: 'orders', name: 'Orders', requires: ['customers', 'products'] },
  { key: 'invoices', name: 'Invoices and payments', requires: ['customers'] },
  { key: 'suppliers', name: 'Suppliers', requires: [] },
  { key: 'purchasing', name: 'Purchasing', requires: ['suppliers', 'products'] },
  { key: 'production', name: 'Production', requires: ['inventory'] },
  { key: 'fleet', name: 'Fleet and drivers', requires: [] },
  { key: 'shipments', name: 'Shipments', requires: ['fleet'] },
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
    features: ['branches', 'customers', 'fleet', 'shipments', 'costs', 'reports', 'alerts', 'warnings'],
  },
  {
    key: 'supply_chain', name: 'Supply chain', description: 'Goods from the day they come in, through your warehouses, to the customer.', art: 'warehouse', color: '#0f766e',
    features: ['branches', 'products', 'locations', 'inventory', 'transfers', 'suppliers', 'customers', 'orders', 'invoices', 'plans', 'reports', 'alerts', 'warnings'],
  },
  {
    key: 'analytics', name: 'Analytics', description: 'Forecasts, comparisons and Ask Atlas, over everything the business does. Goes on top of the other packs.', art: 'parcel', color: '#7c3aed',
    features: ['reports', 'analytics', 'assistant'],
  },
];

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
