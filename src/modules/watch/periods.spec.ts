import { fires, periodOf } from './figure-alerts.service';

describe('own alerts: which days, and whether it fires', () => {
  // Friday 25 December 2026
  const today = '2026-12-25';

  it('"above" looks at the period so far, and is told as soon as it is passed', () => {
    expect(periodOf('today', 'above', today)).toEqual({ from: today, to: today, key: today, done: false });
    expect(periodOf('week', 'above', today)).toEqual({ from: '2026-12-21', to: today, key: 'w2026-12-21', done: false });
    expect(periodOf('month', 'above', today)).toEqual({ from: '2026-12-01', to: today, key: '2026-12', done: false });
  });

  it('"below", "rise" and "fall" on a calendar period wait for it to end', () => {
    expect(periodOf('today', 'below', today)).toEqual({ from: '2026-12-24', to: '2026-12-24', key: '2026-12-24', done: true });
    expect(periodOf('week', 'fall', today)).toEqual({ from: '2026-12-14', to: '2026-12-20', key: 'w2026-12-14', done: true });
    expect(periodOf('month', 'rise', '2026-03-10')).toEqual({ from: '2026-02-01', to: '2026-02-28', key: '2026-02', done: true });
    expect(periodOf('month', 'below', '2027-01-03')).toEqual({ from: '2026-12-01', to: '2026-12-31', key: '2026-12', done: true });
  });

  it('the last 7 or 30 days are judged as they are, once a day', () => {
    expect(periodOf('7d', 'below', today)).toEqual({ from: '2026-12-19', to: today, key: today, done: false });
    expect(periodOf('30d', 'rise', today)).toEqual({ from: '2026-11-26', to: today, key: today, done: false });
  });

  it('a Monday starts its own week', () => {
    expect(periodOf('week', 'above', '2026-12-21').from).toBe('2026-12-21');
  });

  it('fires on the rule, and never without a figure or something to compare with', () => {
    expect(fires('above', 10, 11, null)).toBe(true);
    expect(fires('above', 10, 10, null)).toBe(false);
    expect(fires('below', 5, 4, null)).toBe(true);
    expect(fires('rise', 20, 120, 100)).toBe(true);
    expect(fires('rise', 20, 119, 100)).toBe(false);
    expect(fires('fall', 25, 75, 100)).toBe(true);
    expect(fires('fall', 25, 80, 100)).toBe(false);
    expect(fires('rise', 10, 50, 0)).toBe(false);
    expect(fires('above', 0, null, 3)).toBe(false);
  });
});
