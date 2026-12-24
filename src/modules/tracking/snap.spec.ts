import { nearestOnRoad, snapLimit, snapToRoad, LatLng } from './snap';

// A straight road going north along longitude 3.3700, from 6.5000 to 6.5100 (about 1.1 km).
const road: LatLng[] = [[6.5, 3.37], [6.505, 3.37], [6.51, 3.37]];
const east = (metres: number) => metres / (111_320 * Math.cos((6.505 * Math.PI) / 180));

describe('road snapping', () => {
  it('moves a reading 20 m off the road onto it', () => {
    const r = snapToRoad(road, [6.505, 3.37 + east(20)], 15);
    expect(r.snapped).toBe(true);
    expect(r.point[1]).toBeCloseTo(3.37, 5);
    expect(r.point[0]).toBeCloseTo(6.505, 5);
    expect(Math.round(r.bearing!)).toBe(0); // the road runs north
  });

  it('leaves a reading far from the road where it is (a detour is not hidden)', () => {
    const at: LatLng = [6.505, 3.37 + east(120)];
    expect(snapToRoad(road, at, 10)).toEqual({ point: at, snapped: false, bearing: null });
  });

  it('allows more room for a phone that says it is unsure, but never past 50 m', () => {
    expect(snapLimit(5)).toBe(20);
    expect(snapLimit(30)).toBe(40);
    expect(snapLimit(500)).toBe(50);
    expect(snapToRoad(road, [6.505, 3.37 + east(45)], 300).snapped).toBe(true);
    expect(snapToRoad(road, [6.505, 3.37 + east(60)], 300).snapped).toBe(false);
  });

  it('stops at the ends of the road', () => {
    const n = nearestOnRoad(road, [6.52, 3.37])!;
    expect(n.point[0]).toBeCloseTo(6.51, 6);
    expect(n.metres).toBeGreaterThan(1000);
  });

  it('does nothing without a road', () => {
    expect(snapToRoad(null, [6.5, 3.37]).snapped).toBe(false);
    expect(snapToRoad([[6.5, 3.37]], [6.5, 3.37]).snapped).toBe(false);
  });
});
