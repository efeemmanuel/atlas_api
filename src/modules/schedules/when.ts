/** When a schedule runs next, in the business's own time: a date and an hour, worked out from "now" there. */
export type Every = 'day' | 'week' | 'month';

const add = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** 1 = Monday … 7 = Sunday */
const weekday = (iso: string) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

/**
 * The first whole hour after (today, nowHour) that fits. `day` is the weekday (1–7) for weekly ones
 * and the day of the month (1–28) for monthly ones.
 */
export function nextRun(every: Every, hour: number, day: number, today: string, nowHour: number): string {
  const later = (d: string) => d > today || nowHour < hour;
  for (let i = 0; i < 62; i++) {
    const d = add(today, i);
    const fits = every === 'day' || (every === 'week' && weekday(d) === day) || (every === 'month' && Number(d.slice(8, 10)) === day);
    if (fits && later(d)) return d;
  }
  throw new Error('No next run found');
}
