/**
 * Product catalogue kept in code (it only changes when the product changes):
 *  - MODULES: every feature a business can switch on or off, and what it needs first
 *  - PRESETS: which modules each sector starts with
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
  { key: 'reports', name: 'Reports', requires: [] },
  { key: 'alerts', name: 'Notifications', requires: [] },
  { key: 'staff', name: 'Staff management', requires: [] },
  { key: 'assistant', name: 'Ask Atlas and early warnings', requires: ['reports'] },
  { key: 'ai_orders', name: 'AI order capture', requires: ['orders'] },
  { key: 'ai_paperwork', name: 'AI paperwork reading', requires: [] },
];

export const MODULE_KEYS = MODULES.map((m) => m.key);

export const findModule = (key: string) => MODULES.find((m) => m.key === key);

/** Modules that need `key` (switching `key` off is blocked while these are on). */
export const dependentsOf = (key: string) => MODULES.filter((m) => m.requires.includes(key)).map((m) => m.key);

export enum SectorPreset {
  DISTRIBUTOR = 'distributor',
  TRANSPORT = 'transport',
  MANUFACTURER = 'manufacturer',
  RETAILER = 'retailer',
  CUSTOM = 'custom',
}

/** Every preset's list must satisfy the "requires" rules above (a test checks this). */
export const PRESETS: Record<Exclude<SectorPreset, SectorPreset.CUSTOM>, string[]> = {
  distributor: ['products', 'locations', 'inventory', 'transfers', 'customers', 'orders', 'invoices', 'fleet', 'shipments', 'costs', 'reports', 'assistant', 'alerts'],
  transport: ['customers', 'invoices', 'fleet', 'shipments', 'costs', 'reports', 'assistant', 'alerts'],
  manufacturer: ['products', 'locations', 'inventory', 'transfers', 'suppliers', 'purchasing', 'production', 'customers', 'orders', 'invoices', 'reports', 'assistant', 'alerts'],
  retailer: ['products', 'locations', 'inventory', 'customers', 'orders', 'invoices', 'suppliers', 'purchasing', 'reports', 'assistant', 'alerts'],
};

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
