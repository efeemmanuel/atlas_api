/** The countries Atlas knows, with the defaults filled in when a business starts. */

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
