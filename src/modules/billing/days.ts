/** Plain dates (YYYY-MM-DD) without a clock, and money sums in kobo so nothing is lost to rounding. */
import { registerDecorator } from 'class-validator';
import { BillLine } from './billing.entity';

const utc = (d: string) => new Date(`${d}T00:00:00Z`);
const text = (d: Date) => d.toISOString().slice(0, 10);
export const isDay = (v: unknown) => typeof v === 'string' && /^20\d\d-\d\d-\d\d$/.test(v) && !Number.isNaN(+utc(v)) && text(utc(v)) === v;

export function IsDay() {
  return (target: object, propertyName: string) =>
    registerDecorator({ target: target.constructor, propertyName, name: 'isDay', validator: { validate: isDay, defaultMessage: () => 'Choose a real date.' } });
}

export const todayIn = (timeZone: string, now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
export const addDays = (d: string, n: number) => text(new Date(+utc(d) + n * 86_400_000));
export const daysBetween = (from: string, to: string) => Math.round((+utc(to) - +utc(from)) / 86_400_000);

/** The same day n months on; a month without that day gives its last one. anchor keeps the 31st after a short month. */
export function addMonths(d: string, n: number, anchor = Number(d.slice(8))) {
  const [y, m] = [Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1 + n];
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return text(new Date(Date.UTC(y, m, Math.min(anchor, last))));
}

const kobo = (n: number) => Math.round(n * 100);
export function totals(lines: BillLine[], taxRate: number) {
  const subtotal = lines.reduce((sum, l) => sum + kobo(l.amount), 0);
  const tax = Math.round((subtotal * kobo(taxRate)) / 10_000);
  return { subtotal: subtotal / 100, tax: tax / 100, total: (subtotal + tax) / 100 };
}
export const minus = (a: number, b: number) => (kobo(a) - kobo(b)) / 100;
export const plus = (a: number, b: number) => (kobo(a) + kobo(b)) / 100;
