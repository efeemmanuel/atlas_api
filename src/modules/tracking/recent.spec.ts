import { cornersBetween, nextSteps, Step } from './recent';
import { LatLng } from './snap';

// North along 3.3700, then east along 6.5100: a corner a straight line would cut off.
const road: LatLng[] = [[6.5, 3.37], [6.51, 3.37], [6.51, 3.38]];
const now = new Date('2026-12-10T10:00:10Z'), at = now.getTime() / 1000;
const before = (latitude: number, longitude: number, ago = 10, recent: Step[] | null = null) => ({ latitude, longitude, seenAt: new Date(now.getTime() - ago * 1000), recent });

describe('the last stretch somebody drove', () => {
  it('goes round the corner of the road, each way, and is there in time', () => {
    const steps = nextSteps(before(6.509, 3.37), road, [6.51, 3.371], now);
    expect(steps.map((s) => s.slice(1))).toEqual([[6.509, 3.37], [6.51, 3.37], [6.51, 3.371]]);
    expect(steps[0][0]).toBe(at - 10);
    expect(steps[1][0]).toBeCloseTo(at - 5, 0); // half way round the corner
    expect(steps[2][0]).toBe(at);
    expect(cornersBetween(road, [6.51, 3.371], [6.509, 3.37])).toEqual([[6.51, 3.37]]);
  });

  it('goes straight off the road, without a road, and where the road is a long way round', () => {
    expect(cornersBetween(road, [6.505, 3.375], [6.51, 3.371])).toEqual([]);
    expect(cornersBetween(null, [6.509, 3.37], [6.51, 3.371])).toEqual([]);
    const loop: LatLng[] = [[6.5, 3.37], [6.52, 3.37], [6.52, 3.3705], [6.5, 3.3705]];
    expect(cornersBetween(loop, [6.501, 3.37], [6.501, 3.3705])).toEqual([]);
  });

  it('starts again after a silence', () => {
    expect(nextSteps(before(6.5, 3.37, 300), road, [6.51, 3.38], now)).toEqual([[at, 6.51, 3.38]]);
    expect(nextSteps(null, road, [6.51, 3.38], now)).toEqual([[at, 6.51, 3.38]]);
  });

  it("doesn't tremble with the GPS, and forgets what is long ago", () => {
    const steps = nextSteps(before(6.50003, 3.37, 10, [[at - 200, 6.49, 3.37], [at - 95, 6.495, 3.37], [at - 80, 6.498, 3.37], [at - 10, 6.5, 3.37]]), road, [6.50004, 3.37], now);
    expect(steps.map((s) => at - s[0])).toEqual([95, 80, 10, 0]); // one from before, so the first stretch is whole
    expect(steps.at(-1)).toEqual([at, 6.5, 3.37]);
  });
});
