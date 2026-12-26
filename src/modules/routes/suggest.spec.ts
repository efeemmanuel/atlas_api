import { groupLoads, Load } from './suggest';

const START: [number, number] = [6.6, 3.35];
let n = 0;
/** So many hundredths of a degree north (about 1.1 km each) and east. */
const load = (north: number, east: number, more: Partial<Load> = {}): Load => ({ id: `s${String(++n).padStart(3, '0')}`, from: [6.6 + north / 100, 3.35 + east / 100], to: [6.6 + north / 100, 3.35 + east / 100], stops: 1, dueBy: null, ...more });
const O = { minutes: 480, stopMinutes: 15, mostStops: 25 };

describe('Which deliveries go together', () => {
  it('neighbours share a rider, the other side of town gets its own', () => {
    const north = [load(20, 0), load(21, 1), load(22, 0)], south = [load(-20, 0), load(-21, 1)];
    const t = groupLoads(START, [north[0], south[0], north[1], south[1], north[2]], 2, O);
    expect(t.map((x) => [...x.loads].sort()).sort()).toEqual([north.map((x) => x.id), south.map((x) => x.id)].sort());
    expect(t.every((x) => x.taken)).toBe(true);
  });
  it('what is due first gets the last rider; too far, or no rider, gets none', () => {
    const [later, first] = [load(20, 0, { dueBy: '2026-12-20' }), load(-20, 0, { dueBy: '2026-12-01' })];
    expect(groupLoads(START, [later, first], 1, O).find((x) => x.taken)?.loads).toEqual([first.id]);
    expect(groupLoads(START, [load(700, 0)], 1, O)[0].taken).toBe(false);
    expect(groupLoads(START, [load(1, 0)], 0, O)[0].taken).toBe(false);
    expect(groupLoads(START, [], 1, O)).toEqual([]);
  });
  it('never more stops than one rider can do', () => {
    const t = groupLoads(START, Array.from({ length: 9 }, (_, i) => load(20, i / 10)), 3, { ...O, mostStops: 4 });
    expect(Math.max(...t.map((x) => x.loads.length))).toBe(4);
    expect(new Set(t.flatMap((x) => x.loads)).size).toBe(9);
  });
  // The limits on time are wide on purpose: a slow laptop may take its time, only something endless fails.
  it('200 deliveries: each once, within every limit, quickly, and the same every time', () => {
    let s = 7;
    const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const all = Array.from({ length: 200 }, () => load(r() * 40 - 20, r() * 40 - 20));
    const at = Date.now(), t = groupLoads(START, all, 15, O);
    expect(Date.now() - at).toBeLessThan(20_000);
    expect(t.flatMap((x) => x.loads).sort()).toEqual(all.map((x) => x.id).sort());
    expect(t.filter((x) => x.taken).length).toBeLessThanOrEqual(15);
    for (const x of t.filter((y) => y.taken)) expect(x.minutes).toBeLessThanOrEqual(480);
    expect(groupLoads(START, all, 15, O)).toEqual(t);
  }, 60_000);
});
