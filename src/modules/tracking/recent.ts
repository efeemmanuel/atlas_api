/**
 * The last stretch somebody drove, with a time for each corner: a map moves the bike along it instead of straight across the houses.
 * Between two places on the planned road it follows that road. Off it, or when the road would be a long way round, it is a straight line.
 * After a silence it starts again: nobody knows which way they went.
 */
import { kmBetween } from '../../common/numbers';
import { LatLng, nearestOnRoad } from './snap';

/** Epoch seconds and a place. */
export type Step = [at: number, latitude: number, longitude: number];

/** A phone tells more often than this while it moves (web: share-position). */
const SILENCE = 75;
const KEEP = 90;
/** Less than this is the GPS trembling, not somebody driving. */
const TREMBLE_METRES = 8;
/** On the road both times: how far off it a place may lie. */
const ON_ROAD_METRES = 12;

const metres = (a: LatLng, b: LatLng) => kmBetween(a[0], a[1], b[0], b[1]) * 1000;
const long = (way: LatLng[]) => way.slice(1).reduce((n, p, i) => n + metres(way[i], p), 0);

/** The corners of the road between two places on it, without the two places. Empty: go straight. */
export function cornersBetween(road: LatLng[] | null | undefined, from: LatLng, to: LatLng): LatLng[] {
  const a = nearestOnRoad(road, from), b = nearestOnRoad(road, to);
  if (!road || !a || !b || a.metres > ON_ROAD_METRES || b.metres > ON_ROAD_METRES || a.segment === b.segment) return [];
  const corners = a.segment < b.segment ? road.slice(a.segment, b.segment) : road.slice(b.segment, a.segment).reverse();
  return long([from, ...corners, to]) <= metres(from, to) * 2.5 + 60 ? corners : [];
}

export function nextSteps(before: { recent: Step[] | null; latitude: number; longitude: number; seenAt: Date } | null, road: LatLng[] | null | undefined, to: LatLng, now: Date): Step[] {
  const at = now.getTime() / 1000, last = before && at - before.seenAt.getTime() / 1000 <= SILENCE ? (before.recent?.at(-1) ?? ([before.seenAt.getTime() / 1000, before.latitude, before.longitude] as Step)) : null;
  if (!last) return [[round(at), ...to]];
  const here: LatLng = [last[1], last[2]], steps = (before!.recent ?? [last]).filter((s, i, all) => s[0] >= at - KEEP || (all[i + 1]?.[0] ?? Infinity) >= at - KEEP);
  if (metres(here, to) < TREMBLE_METRES) return [...steps, [round(at), ...here]];
  const way = [here, ...cornersBetween(road, here, to), to], all = long(way);
  let gone = 0;
  return [...steps, ...way.slice(1).map((p, i): Step => [round(last[0] + ((at - last[0]) * (gone += metres(way[i], p))) / all), p[0], p[1]])];
}

const round = (n: number) => Math.round(n * 10) / 10;
