/**
 * Which deliveries to put together, without a database: every delivery starts as a trip of its own, and the two trips that save the most driving are joined
 * again and again, as long as the free vehicles can carry the result and it fits in the day. Always the same answer for the same day; no AI.
 */
import { Point } from '../tracking/traffic.service';
import { leg, Speeds } from './planner';

export interface Load { id: string; /** Where the vehicle arrives first for it, and where it is done with it. */ from: Point; to: Point; kg: number; m3: number; stops: number; dueBy: string | null }
export interface Carrier { id: string; /** In kg, or in m³. Null: not known. */ kg: number | null; m3: number | null }
export interface Trip { loads: string[]; carrier: string | null; minutes: number }

const fits = (t: { kg: number; m3: number }, c: Carrier) => (c.kg === null || t.kg <= c.kg) && (c.m3 === null || t.m3 <= c.m3);
/** The smallest first; one whose size isn't known only when nothing else fits. */
const size = (c: Carrier) => c.kg ?? (c.m3 === null ? Infinity : c.m3 * 250);

/** The heaviest trip chooses first, and takes the smallest vehicle that carries it. */
function share<T extends { kg: number; m3: number }>(trips: T[], carriers: Carrier[]): Map<T, Carrier> {
  const free = [...carriers].sort((a, b) => size(a) - size(b)), given = new Map<T, Carrier>();
  for (const t of [...trips].sort((a, b) => b.kg - a.kg || b.m3 - a.m3)) {
    const i = free.findIndex((c) => fits(t, c));
    if (i >= 0) given.set(t, free.splice(i, 1)[0]);
  }
  return given;
}

/** The trips worth making, the ones without a vehicle last. */
export function groupLoads(start: Point, loads: Load[], carriers: Carrier[], o: { minutes: number; stopMinutes: number; mostStops: number }, speeds: Speeds = new Map()): Trip[] {
  const min = (a: Point, b: Point) => leg(a, b, speeds).minutes;
  type T = { way: Load[]; kg: number; m3: number; stops: number; minutes: number };
  const trip = (way: Load[]): T => ({
    way, kg: way.reduce((t, l) => t + l.kg, 0), m3: way.reduce((t, l) => t + l.m3, 0), stops: way.reduce((t, l) => t + l.stops, 0),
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
    // Every trip with more than one delivery must still get a vehicle.
    const together = after.filter((t) => t.way.length > 1);
    if (share(together, carriers).size < together.length) continue;
    trips = after;
  }
  const together = trips.filter((t) => t.way.length > 1), alone = trips.filter((t) => t.way.length === 1);
  const given = share(together, carriers);
  // What is left goes to single deliveries: the one due first chooses first.
  let free = carriers.filter((c) => ![...given.values()].includes(c));
  for (const t of alone.sort((x, y) => (x.way[0].dueBy ?? '9').localeCompare(y.way[0].dueBy ?? '9') || x.way[0].id.localeCompare(y.way[0].id))) {
    if (t.minutes > o.minutes) continue;
    const c = [...share([t], free).values()][0];
    if (c) { given.set(t, c); free = free.filter((x) => x !== c); }
  }
  return [...together, ...alone].map((t) => ({ loads: t.way.map((l) => l.id), carrier: given.get(t)?.id ?? null, minutes: Math.round(t.minutes) })).sort((x, y) => Number(!x.carrier) - Number(!y.carrier));
}
