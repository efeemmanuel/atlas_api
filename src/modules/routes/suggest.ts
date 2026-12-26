/**
 * Which deliveries to put together, without a database: every delivery starts as a trip of its own, and the two trips that save the most driving are joined
 * again and again, as long as there are riders for the result and it fits in the day. Always the same answer for the same day; no AI.
 */
import { Point } from '../tracking/traffic.service';
import { leg } from './planner';

export interface Load { id: string; /** Where the rider arrives first for it, and where they are done with it. */ from: Point; to: Point; stops: number; dueBy: string | null }
export interface Trip { loads: string[]; /** There is a rider for it, and it fits in the day. */ taken: boolean; minutes: number }

/** The trips worth making, the ones nobody can take last. */
export function groupLoads(start: Point, loads: Load[], riders: number, o: { minutes: number; stopMinutes: number; mostStops: number }): Trip[] {
  const min = (a: Point, b: Point) => leg(a, b).minutes;
  type T = { way: Load[]; stops: number; minutes: number };
  const trip = (way: Load[]): T => ({
    way, stops: way.reduce((t, l) => t + l.stops, 0),
    minutes: way.reduce((t, l, i) => t + min(i ? way[i - 1].to : start, l.from) + min(l.from, l.to) + l.stops * o.stopMinutes, 0) + min(way[way.length - 1].to, start),
  });
  let trips = loads.map((l) => trip([l]));
  const saves: { a: Load; b: Load; minutes: number }[] = [];
  for (const a of loads) for (const b of loads) {
    if (a === b) continue;
    const minutes = min(a.to, start) + min(start, b.from) - min(a.to, b.from);
    if (minutes > 0.5) saves.push({ a, b, minutes });
  }
  saves.sort((x, y) => y.minutes - x.minutes || x.a.id.localeCompare(y.a.id) || x.b.id.localeCompare(y.b.id));
  for (const { a, b } of saves) {
    const first = trips.find((t) => t.way[t.way.length - 1] === a), second = trips.find((t) => t.way[0] === b);
    if (!first || !second || first === second) continue;
    const joined = trip([...first.way, ...second.way]);
    if (joined.minutes > o.minutes || joined.stops > o.mostStops) continue;
    const after = [...trips.filter((t) => t !== first && t !== second), joined];
    // Every trip with more than one delivery must still get a rider.
    if (after.filter((t) => t.way.length > 1).length > riders) continue;
    trips = after;
  }
  const together = trips.filter((t) => t.way.length > 1), alone = trips.filter((t) => t.way.length === 1);
  // Who is left takes single deliveries: the one due first goes first.
  alone.sort((x, y) => (x.way[0].dueBy ?? '9').localeCompare(y.way[0].dueBy ?? '9') || x.way[0].id.localeCompare(y.way[0].id));
  const single = new Set(alone.filter((t) => t.minutes <= o.minutes).slice(0, Math.max(0, riders - together.length)));
  return [...together, ...alone].map((t) => ({ loads: t.way.map((l) => l.id), taken: t.way.length > 1 || single.has(t), minutes: Math.round(t.minutes) })).sort((x, y) => Number(!x.taken) - Number(!y.taken));
}
