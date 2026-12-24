/** Counting leave: working days only, and by calendar year. Plain dates (YYYY-MM-DD), no clock. */
import { addDays } from '../billing/days';
import type { Holiday } from './staff.entity';

export interface Week { workDays: number[]; holidays: Holiday[] }

export function workingDays(from: string, to: string, { workDays, holidays }: Week): number {
  const off = new Set(holidays.map((h) => h.date));
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (workDays.includes(new Date(`${d}T00:00:00Z`).getUTCDay()) && !off.has(d)) n++;
  return n;
}

/** The part of a period inside one year, or null. */
export function inYear(from: string, to: string, year: string): [string, string] | null {
  const a = from > `${year}-01-01` ? from : `${year}-01-01`, b = to < `${year}-12-31` ? to : `${year}-12-31`;
  return a <= b ? [a, b] : null;
}
export const daysInYear = (from: string, to: string, year: string, week: Week) => {
  const part = inYear(from, to, year);
  return part ? workingDays(part[0], part[1], week) : 0;
};
export const yearsOf = (from: string, to: string) => [...new Set([from.slice(0, 4), to.slice(0, 4)])];
/** The next working day after a date: when they are expected back. */
export function backOn(endsOn: string, week: Week): string {
  let d = addDays(endsOn, 1);
  for (let i = 0; i < 60 && !workingDays(d, d, week); i++) d = addDays(d, 1);
  return d;
}
