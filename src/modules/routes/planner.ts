/**
 * The sums behind a route, without a database: how long a leg takes, and in which order the stops take the least time.
 * Up to ten stops every order is compared, so the answer is the best one; above that a good order is improved until no change helps.
 * Goods are always picked up before they are dropped.
 */
import { kmBetween } from '../tracking/tracking.service';
import { Point } from '../tracking/traffic.service';

export interface Place { shipmentId: string; kind: 'pickup' | 'drop'; lat: number; lng: number }
export interface Leg { km: number; minutes: number }
/** Speeds learned from the business's own vehicles, by square of about 1 km ("lat|lng" in hundredths of a degree). */
export type Speeds = Map<string, number>;

const ROAD_KMH = 40;
/** A road is longer than the straight line. */
const ROAD_FACTOR = 1.33;
const EXACT = 10;

export function leg([lat1, lng1]: Point, [lat2, lng2]: Point, speeds: Speeds = new Map()): Leg & { known: number } {
  const straight = kmBetween(lat1, lng1, lat2, lng2);
  const steps = Math.min(200, Math.max(1, Math.ceil(straight)));
  let minutes = 0, known = 0;
  for (let i = 0; i < steps; i++) {
    const at = (i + 0.5) / steps;
    const speed = speeds.get(`${Math.floor((lat1 + (lat2 - lat1) * at) * 100)}|${Math.floor((lng1 + (lng2 - lng1) * at) * 100)}`);
    if (speed) known++;
    minutes += (((straight * ROAD_FACTOR) / steps) / (speed ?? ROAD_KMH)) * 60;
  }
  return { km: straight * ROAD_FACTOR, minutes, known: known / steps };
}

/** The numbers of the stops in the order they are best visited, leaving from `start` and, when given, ending at `end`. */
export function bestOrder(start: Point, stops: Place[], end: Point | null, speeds: Speeds = new Map()): number[] {
  const n = stops.length;
  if (n < 2) return stops.map((_, i) => i);
  const at = stops.map((s): Point => [s.lat, s.lng]);
  const between = at.map((a) => at.map((b) => leg(a, b, speeds).minutes));
  const first = at.map((a) => leg(start, a, speeds).minutes);
  const last = at.map((a) => (end ? leg(a, end, speeds).minutes : 0));
  /** What has to be visited before each stop. */
  const before = stops.map((s) => (s.kind === 'drop' ? stops.findIndex((x) => x.kind === 'pickup' && x.shipmentId === s.shipmentId) : -1));
  return n <= EXACT ? exact(n, between, first, last, before) : improve(n, between, first, last, before);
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
