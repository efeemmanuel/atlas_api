/**
 * Road snapping: a phone's GPS drifts 10–30 m in a city, so the dot slides off the road onto buildings.
 * A reading close to the delivery's planned road is moved onto that road; one far from it (a detour, a wrong turn)
 * stays where it is, so nothing is hidden. The raw reading is always kept as well.
 */
export type LatLng = [number, number];

/** Never moved further than this, whatever the phone says about its accuracy. */
export const SNAP_MAX_METRES = 50;
const MARGIN_METRES = 10;
const EARTH = 6_371_000;

/** How far a reading may be moved: its own accuracy plus a margin, between 20 m and SNAP_MAX_METRES. */
export const snapLimit = (accuracy?: number | null) => Math.min(SNAP_MAX_METRES, Math.max(20, (accuracy ?? 20) + MARGIN_METRES));

/** The nearest point on the road, its distance in metres and the road's direction there; null when the road has no segment. */
export function nearestOnRoad(road: LatLng[] | null | undefined, at: LatLng): { point: LatLng; metres: number; bearing: number; /** Between road[segment - 1] and road[segment]. */ segment: number } | null {
  if (!road || road.length < 2) return null;
  // Flat metres around the reading: good enough over a few hundred metres.
  const k = Math.cos((at[0] * Math.PI) / 180);
  const xy = ([lat, lng]: LatLng) => [((lng - at[1]) * Math.PI * EARTH * k) / 180, ((lat - at[0]) * Math.PI * EARTH) / 180];
  let best: { point: LatLng; metres: number; bearing: number; segment: number } | null = null;
  for (let i = 1; i < road.length; i++) {
    const [ax, ay] = xy(road[i - 1]);
    const [bx, by] = xy(road[i]);
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const px = ax + t * dx, py = ay + t * dy;
    const metres = Math.hypot(px, py);
    if (!best || metres < best.metres) {
      const point: LatLng = [at[0] + (py * 180) / (Math.PI * EARTH), at[1] + (px * 180) / (Math.PI * EARTH * k)];
      best = { point, metres, segment: i, bearing: ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360 };
    }
  }
  return best;
}

/** Where to show the reading: on the road when it is close enough, else exactly where the phone said. */
export function snapToRoad(road: LatLng[] | null | undefined, at: LatLng, accuracy?: number | null): { point: LatLng; snapped: boolean; bearing: number | null } {
  const near = nearestOnRoad(road, at);
  if (!near || near.metres > snapLimit(accuracy)) return { point: at, snapped: false, bearing: null };
  return { point: [Number(near.point[0].toFixed(6)), Number(near.point[1].toFixed(6))], snapped: true, bearing: near.bearing };
}
