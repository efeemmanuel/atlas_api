/**
 * What the coming weeks may bring, from the business's own past weeks. Plain sums, no AI: a few simple ways are tried on weeks whose
 * outcome is already known, the one that was closest is used, and how far off it was is part of the answer. Too little past gives no forecast.
 */
export interface Week { date: string; value: number }
export type Way = 'recent' | 'direction' | 'year';
export interface Forecast {
  enough: true;
  way: Way;
  /** How far off this way was, as a share of what really happened (0.12 = 12%), over the weeks it was tried on. */
  offBy: number;
  triedOn: number;
  next: { date: string; value: number; low: number; high: number }[];
}
export interface TooLittle { enough: false; weeks: number; needed: number }

/** Full weeks of past needed, and how many of them must have had something. */
export const NEEDED = 8;
const BUSY = 6;
/** Only this much of the past says where it is going now. */
const RECENT = 6;
const LINE = 12;
const YEAR = 52;
const TRIES = 8;
/** However steady the past was. */
const NEVER_SURE = 0.1;

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);

/** Each looks only at `past` and says week 1, 2, 3… after it; null when it can't. */
const WAYS: Record<Way, (past: number[], ahead: number) => number[] | null> = {
  // As it was lately.
  recent: (past, ahead) => Array(ahead).fill(mean(past.slice(-RECENT))),
  // The line through the last weeks, carried on for as long as it is likely to hold: each week it bends less.
  direction: (past, ahead) => {
    const v = past.slice(-LINE);
    if (v.length < NEEDED) return null;
    const mx = (v.length - 1) / 2, my = mean(v);
    const slope = sum(v.map((y, x) => (x - mx) * (y - my))) / sum(v.map((_, x) => (x - mx) ** 2));
    let at = my + slope * (v.length - 1 - mx), step = slope;
    return Array.from({ length: ahead }, () => Math.max(0, (at += step *= 0.85)));
  },
  // The same weeks last year, bigger or smaller by as much as the last weeks differ from theirs.
  year: (past, ahead) => {
    if (past.length < YEAR + RECENT) return null;
    const then = sum(past.slice(-YEAR - RECENT, -YEAR));
    if (then <= 0) return null;
    const grown = sum(past.slice(-RECENT)) / then;
    return Array.from({ length: ahead }, (_, i) => past[past.length - YEAR + (i % YEAR)] * grown);
  },
};

const later = (d: string, weeks: number) => new Date(Date.parse(`${d}T00:00:00Z`) + weeks * 7 * 86_400_000).toISOString().slice(0, 10);

/** `weeks`: full weeks only, oldest first, none left out (a week without anything is 0). */
export function forecast(weeks: Week[], ahead: number): Forecast | TooLittle {
  const v = weeks.map((w) => w.value);
  if (v.length < NEEDED || v.filter((x) => x > 0).length < BUSY) return { enough: false, weeks: v.length, needed: NEEDED };

  // Every way is tried on the same weeks: as if it were then, what would it have said about the week that followed?
  const tries = Math.min(TRIES, v.length - RECENT);
  const tried = (Object.keys(WAYS) as Way[]).flatMap((way) => {
    const misses: number[] = [];
    for (let i = v.length - tries; i < v.length; i++) {
      const said = WAYS[way](v.slice(0, i), 1);
      if (said) misses.push(Math.abs(said[0] - v[i]));
    }
    return misses.length ? [{ way, miss: mean(misses), n: misses.length }] : [];
  });
  // One tried on fewer weeks than the others may only have been lucky.
  const fair = tried.filter((t) => t.n === tries).sort((a, b) => a.miss - b.miss);
  // Quiet weeks can't show a season is coming, so last year's pattern is used when it did about as well as the closest one.
  const best = fair.find((t) => t.way === 'year' && t.miss <= fair[0].miss * 1.1 + 1e-9) ?? fair[0];
  const usual = mean(v.slice(-tries));
  const next = WAYS[best.way](v, ahead)!;
  const last = weeks[weeks.length - 1].date;
  return {
    enough: true, way: best.way, triedOn: best.n, offBy: usual > 0 ? best.miss / usual : 1,
    // Further away is less sure. Twice the usual miss holds what really happens most of the time.
    next: next.map((value, i) => {
      const room = Math.max(2 * best.miss, value * NEVER_SURE) * Math.sqrt(1 + i / 4);
      return { date: later(last, i + 1), value, low: Math.max(0, value - room), high: value + room };
    }),
  };
}
