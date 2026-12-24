/** The order of the stops, checked against trying every order. */
import { bestOrder, leg, Place, Speeds } from './planner';

const LAGOS: [number, number] = [6.6, 3.35];
let seed = 7;
const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const drop = (id: number): Place => ({ shipmentId: String(id), kind: 'drop', lat: 6.4 + chance() * 0.4, lng: 3.2 + chance() * 0.4 });
const cost = (stops: Place[], order: number[], back: boolean, speeds?: Speeds) => {
  const way: [number, number][] = [LAGOS, ...order.map((i): [number, number] => [stops[i].lat, stops[i].lng]), ...(back ? [LAGOS] : [])];
  return way.slice(1).reduce((t, p, n) => t + leg(way[n], p, speeds).minutes, 0);
};
const every = (left: number[]): number[][] => (left.length ? left.flatMap((x) => every(left.filter((y) => y !== x)).map((r) => [x, ...r])) : [[]]);
const allowed = (stops: Place[], o: number[]) => o.every((x, n) => stops[x].kind === 'pickup' || !o.slice(n).some((y) => stops[y].kind === 'pickup' && stops[y].shipmentId === stops[x].shipmentId));

describe('Order of the stops', () => {
  it('finds the quickest of all orders, back to the start or not, with goods picked up first', () => {
    for (let round = 0; round < 12; round++) {
      const back = round % 2 === 0;
      const stops = Array.from({ length: 6 }, (_, i) => drop(i));
      if (round % 3 === 0) stops.push({ ...drop(1), shipmentId: '1', kind: 'pickup' });
      const best = Math.min(...every(stops.map((_, i) => i)).filter((o) => allowed(stops, o)).map((o) => cost(stops, o, back)));
      const found = bestOrder(LAGOS, stops, back ? LAGOS : null);
      expect(allowed(stops, found)).toBe(true);
      expect(cost(stops, found, back)).toBeCloseTo(best, 6);
    }
  });

  it('many stops: every one once, pickups first, close to the best, and quick', () => {
    const stops = Array.from({ length: 40 }, (_, i) => drop(i));
    for (let i = 0; i < 10; i++) stops.push({ ...drop(i), shipmentId: String(i), kind: 'pickup' });
    const before = Date.now();
    const found = bestOrder(LAGOS, stops, LAGOS);
    expect(Date.now() - before).toBeLessThan(3000);
    expect([...found].sort((a, b) => a - b)).toEqual(stops.map((_, i) => i));
    expect(allowed(stops, found)).toBe(true);
    // On a circle the best way round is known: along it.
    const ring = Array.from({ length: 24 }, (_, i): Place => ({ shipmentId: String(i), kind: 'drop', lat: 6.6 + Math.sin((i * 7 * Math.PI) / 12) * 0.1, lng: 3.35 + Math.cos((i * 7 * Math.PI) / 12) * 0.1 }));
    const round = Array.from({ length: 24 }, (_, i) => ring.findIndex((p) => Math.abs(p.lat - (6.6 + Math.sin((i * Math.PI) / 12) * 0.1)) < 1e-9 && Math.abs(p.lng - (3.35 + Math.cos((i * Math.PI) / 12) * 0.1)) < 1e-9));
    expect(cost(ring, bestOrder(LAGOS, ring, LAGOS), true)).toBeLessThan(cost(ring, round, true) * 1.05);
  });

  it('goes round a place where vehicles are always slow', () => {
    const near: Place = { shipmentId: 'a', kind: 'drop', lat: 6.63, lng: 3.35 }, far: Place = { shipmentId: 'b', kind: 'drop', lat: 6.55, lng: 3.35 };
    expect(bestOrder(LAGOS, [near, far], null)).toEqual([0, 1]);
    const jam: Speeds = new Map([['660|335', 3], ['661|335', 3], ['662|335', 3], ['663|335', 3]]);
    expect(leg(LAGOS, [near.lat, near.lng], jam).minutes).toBeGreaterThan(5 * leg(LAGOS, [near.lat, near.lng]).minutes);
    expect(bestOrder(LAGOS, [near, far], null, jam)).toEqual([1, 0]);
  });

  it('nothing or one stop', () => {
    expect(bestOrder(LAGOS, [], LAGOS)).toEqual([]);
    expect(bestOrder(LAGOS, [drop(1)], null)).toEqual([0]);
  });
});
