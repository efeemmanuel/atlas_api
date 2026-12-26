/**
 * The sums behind a route, without a database: how long a leg takes, and in which order the stops take the least time.
 * Up to ten stops every order is compared, so the answer is the best one; above that a good order is improved until no change helps.
 * Goods are always picked up before they are dropped.
 */
import { kmBetween } from '../../common/numbers';
import type { Point } from '../tracking/traffic.service';

export interface Place { shipmentId: string; kind: 'pickup' | 'drop'; lat: number; lng: number }
export interface Leg { km: number; minutes: number }
const ROAD_KMH = 40;
/** A road is longer than the straight line. */
const ROAD_FACTOR = 1.33;
const EXACT = 10;

export function leg([lat1, lng1]: Point, [lat2, lng2]: Point): Leg {
  const km = kmBetween(lat1, lng1, lat2, lng2) * ROAD_FACTOR;
  return { km, minutes: (km / ROAD_KMH) * 60 };
}

/** The numbers of the stops in the order they are best visited, leaving from `start` and, when given, ending at `end`. */
export function bestOrder(start: Point, stops: Place[], end: Point | null): number[] {
  const n = stops.length;
  if (n < 2) return stops.map((_, i) => i);
  const at = stops.map((s): Point => [s.lat, s.lng]);
  const between = at.map((a) => at.map((b) => leg(a, b).minutes));
  const first = at.map((a) => leg(start, a).minutes);
  const last = at.map((a) => (end ? leg(a, end).minutes : 0));
  /** What has to be visited before each stop. */
  const before = stops.map((s) => (s.kind === 'drop' ? stops.findIndex((x) => x.kind === 'pickup' && x.shipmentId === s.shipmentId) : -1));
  return n <= EXACT ? exact(n, between, first, last, before) : improve(n, between, first, last, before);
}

/**
 * A rider with several deliveries and no planned route: which one comes first. The shortest way through all of them, from where the rider is.
 * Whoever has to get theirs before a time, and would be too late that way, goes first.
 */
export function dropOrder<T extends { lat: number; lng: number; before?: Date | string | null }>(start: Point, drops: T[], stopMinutes: number, now = new Date()): T[] {
  const best = (from: Point, list: T[]) => bestOrder(from, list.map((d, i) => ({ shipmentId: String(i), kind: 'drop' as const, lat: d.lat, lng: d.lng })), null).map((i) => list[i]);
  const order = best(start, drops);
  let at = start, minutes = 0;
  const late = order.filter((d, n) => {
    minutes += leg(at, [d.lat, d.lng]).minutes + (n ? stopMinutes : 0);
    at = [d.lat, d.lng];
    return d.before && now.getTime() + minutes * 60_000 > new Date(d.before).getTime();
  });
  if (!late.length || late.length === drops.length) return order;
  const first = [...late].sort((a, b) => new Date(a.before!).getTime() - new Date(b.before!).getTime()), last = first[first.length - 1];
  return [...first, ...best([last.lat, last.lng], drops.filter((d) => !late.includes(d)))];
}

function exact(n: number, between: number[][], first: number[], last: number[], before: number[]) {
  const all = 1 << n;
  const cost = Array.from({ length: all }, () => new Float64Array(n).fill(Infinity));
  const from = Array.from({ length: all }, () => new Int8Array(n).fill(-1));
  for (let i = 0; i < n; i++) if (before[i] < 0) cost[1 << i][i] = first[i];
  for (let set = 1; set < all; set++)
    for (let i = 0; i < n; i++) {
      if (cost[set][i] === Infinity) continue;
      for (let j = 0; j < n; j++) {
        if (set & (1 << j) || (before[j] >= 0 && !(set & (1 << before[j])))) continue;
        const c = cost[set][i] + between[i][j], to = set | (1 << j);
        if (c < cost[to][j]) { cost[to][j] = c; from[to][j] = i; }
      }
    }
  let at = 0, set = all - 1;
  for (let i = 1; i < n; i++) if (cost[set][i] + last[i] < cost[set][at] + last[at]) at = i;
  const order: number[] = [];
  while (at >= 0) {
    order.unshift(at);
    const was = from[set][at];
    set &= ~(1 << at);
    at = was;
  }
  return order;
}

function improve(n: number, between: number[][], first: number[], last: number[], before: number[]) {
  const total = (o: number[]) => o.reduce((t, x, i) => t + (i ? between[o[i - 1]][x] : first[x]), last[o[n - 1]]);
  const allowed = (o: number[]) => { const seen = new Set<number>(); return o.every((x) => { seen.add(x); return before[x] < 0 || seen.has(before[x]); }); };
  // Start with the nearest one each time.
  const order: number[] = [];
  while (order.length < n) {
    let next = -1, least = Infinity;
    for (let j = 0; j < n; j++) {
      if (order.includes(j) || (before[j] >= 0 && !order.includes(before[j]))) continue;
      const c = order.length ? between[order[order.length - 1]][j] : first[j];
      if (c < least) { least = c; next = j; }
    }
    order.push(next);
  }
  let best = order, cost = total(order);
  for (let better = true, rounds = 0; better && rounds < 40; rounds++) {
    better = false;
    const attempt = (o: number[]) => { const c = total(o); if (c < cost - 1e-6 && allowed(o)) { best = o; cost = c; better = true; } };
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) attempt([...best.slice(0, i), ...best.slice(i, j + 1).reverse(), ...best.slice(j + 1)]);
    for (let size = 1; size <= 3; size++)
      for (let i = 0; i + size <= n; i++)
        for (let to = 0; to <= n - size; to++) {
          if (to === i) continue;
          const rest = [...best.slice(0, i), ...best.slice(i + size)];
          attempt([...rest.slice(0, to), ...best.slice(i, i + size), ...rest.slice(to)]);
        }
  }
  return best;
}
