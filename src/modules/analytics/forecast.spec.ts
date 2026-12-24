import { forecast, Week } from './forecast';

const weeks = (values: number[]): Week[] => values.map((value, i) => ({ date: new Date(Date.UTC(2024, 0, 1 + i * 7)).toISOString().slice(0, 10), value }));
const made = (values: number[], ahead = 4) => { const f = forecast(weeks(values), ahead); if (!f.enough) throw new Error('no forecast'); return f; };

describe('forecast', () => {
  it('says nothing with too little past, or a past that is mostly empty', () => {
    expect(forecast(weeks([5, 6, 7]), 4)).toEqual({ enough: false, weeks: 3, needed: 8 });
    expect(forecast(weeks([0, 0, 0, 0, 0, 0, 4, 5, 6, 5]), 4)).toMatchObject({ enough: false });
  });

  it('a steady past stays as it is, and the misses say how sure it is', () => {
    const f = made([100, 100, 100, 100, 100, 100, 100, 100, 100, 100]);
    expect(f.next.map((n) => n.value)).toEqual([100, 100, 100, 100]);
    expect([f.offBy, f.next[0].low, f.next[0].high]).toEqual([0, 90, 110]); // never shown as certain
    expect(f.next[0].date).toBe('2024-03-11'); // the Monday after ten weeks
    const wild = made([60, 140, 80, 120, 70, 130, 90, 110, 60, 140, 80, 120]);
    expect(wild.offBy).toBeGreaterThan(0.1);
    expect(wild.next[3].high - wild.next[3].low).toBeGreaterThan(wild.next[0].high - wild.next[0].low); // further away, less sure
  });

  it('follows a direction, and never below nothing', () => {
    const up = made([...Array(16)].map((_, i) => 100 + i * 10));
    expect(up.way).toBe('direction');
    expect(up.next[0].value).toBeGreaterThan(250);
    expect(made([...Array(16)].map((_, i) => 160 - i * 10), 26).next.every((n) => n.value >= 0 && n.low >= 0)).toBe(true);
  });

  it('knows the season once it has seen it before', () => {
    const season = (i: number) => (i % 52 >= 46 ? 300 : 100); // December
    const f = made([...Array(98)].map((_, i) => season(i) * (i >= 52 ? 1.2 : 1)), 8);
    expect(f.way).toBe('year');
    expect(f.next.slice(0, 6).every((n) => n.value > 300)).toBe(true);
    expect(f.next[7].value).toBeLessThan(200);
  });
});
