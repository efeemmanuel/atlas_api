import { groupLoads, Load } from './suggest';

const START: [number, number] = [6.6, 3.35];
let n = 0;
/** So many hundredths of a degree north (about 1.1 km each) and east. */
const load = (north: number, east: number, kg = 100, more: Partial<Load> = {}): Load => ({ id: `s${String(++n).padStart(3, '0')}`, from: [6.6 + north / 100, 3.35 + east / 100], to: [6.6 + north / 100, 3.35 + east / 100], kg, m3: 0, stops: 1, dueBy: null, ...more });
const car = (id: string, kg: number | null) => ({ id, kg, m3: null });
const O = { minutes: 480, stopMinutes: 15, mostStops: 25 };

describe('Which deliveries go together', () => {
  it('neighbours share a vehicle, the other side of town gets its own', () => {
    const north = [load(20, 0), load(21, 1), load(22, 0)], south = [load(-20, 0), load(-21, 1)];
    const t = groupLoads(START, [north[0], south[0], north[1], south[1], north[2]], [car('a', 300), car('b', 300)], O);
    expect(t.map((x) => [...x.loads].sort()).sort()).toEqual([north.map((x) => x.id), south.map((x) => x.id)].sort());
    expect(new Set(t.map((x) => x.carrier))).toEqual(new Set(['a', 'b']));
  });
  it('never more than a vehicle carries; the heaviest trip gets the big one, a light one the small one', () => {
    const t = groupLoads(START, [load(20, 0, 900), load(-20, 0, 40)], [car('truck', 1000), car('bike', 50)], O);
    expect(t.map((x) => x.carrier).sort()).toEqual(['bike', 'truck']);
    const many = Array.from({ length: 8 }, (_, i) => load(20 + i, 0, 400));
    const trips = groupLoads(START, many, [car('a', 1000), car('b', 1000), car('c', 500)], O);
    for (const x of trips.filter((y) => y.carrier)) expect(x.loads.length * 400).toBeLessThanOrEqual(x.carrier === 'c' ? 500 : 1000);
    expect(trips.filter((x) => x.carrier).flatMap((x) => x.loads)).toHaveLength(5);
    expect(new Set(trips.flatMap((x) => x.loads)).size).toBe(8);
  });
  it('what is due first gets the last vehicle; too heavy, too far or no vehicle gets none', () => {
    const [later, first] = [load(20, 0, 100, { dueBy: '2026-12-20' }), load(-20, 0, 100, { dueBy: '2026-12-01' })];
    expect(groupLoads(START, [later, first], [car('a', 100)], O).find((x) => x.carrier)?.loads).toEqual([first.id]);
    expect(groupLoads(START, [load(20, 0, 5000)], [car('a', 100)], O)[0].carrier).toBeNull();
    expect(groupLoads(START, [load(700, 0)], [car('a', 100)], O)[0].carrier).toBeNull();
    expect(groupLoads(START, [load(1, 0)], [], O)[0].carrier).toBeNull();
    expect(groupLoads(START, [], [car('a', 1)], O)).toEqual([]);
  });
  it('a vehicle whose size nobody filled in comes last; volume counts too', () => {
    expect(groupLoads(START, [load(5, 0)], [car('?', null), car('a', 200)], O)[0].carrier).toBe('a');
    expect(groupLoads(START, [load(5, 0, 1, { m3: 3 })], [{ id: 'v', kg: null, m3: 2 }], O)[0].carrier).toBeNull();
  });
  // The limits on time are wide on purpose: a slow laptop may take its time, only something endless fails.
  it('200 deliveries: each once, within every limit, quickly, and the same every time', () => {
    let s = 7;
    const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const all = Array.from({ length: 200 }, () => load(r() * 40 - 20, r() * 40 - 20, 50 + r() * 300));
    const cars = Array.from({ length: 15 }, (_, i) => car(`v${i}`, 1000 + i * 200));
    const at = Date.now(), t = groupLoads(START, all, cars, O);
    expect(Date.now() - at).toBeLessThan(20_000);
    expect(t.flatMap((x) => x.loads).sort()).toEqual(all.map((x) => x.id).sort());
    for (const x of t.filter((y) => y.carrier)) {
      expect(x.minutes).toBeLessThanOrEqual(480);
      expect(all.filter((l) => x.loads.includes(l.id)).reduce((k, l) => k + l.kg, 0)).toBeLessThanOrEqual(cars.find((c) => c.id === x.carrier)!.kg!);
    }
    expect(groupLoads(START, all, cars, O)).toEqual(t);
  }, 60_000);
});
