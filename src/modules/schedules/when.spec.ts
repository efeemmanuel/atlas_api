import { nextRun } from './when';

describe('when a scheduled report runs next', () => {
  // Friday 25 December 2026
  it('daily: later today, else tomorrow', () => {
    expect(nextRun('day', 18, 0, '2026-12-25', 9)).toBe('2026-12-25');
    expect(nextRun('day', 8, 0, '2026-12-25', 9)).toBe('2026-12-26');
    expect(nextRun('day', 9, 0, '2026-12-25', 9)).toBe('2026-12-26');
  });
  it('weekly: the next such weekday', () => {
    expect(nextRun('week', 8, 1, '2026-12-25', 9)).toBe('2026-12-28');
    expect(nextRun('week', 18, 5, '2026-12-25', 9)).toBe('2026-12-25');
    expect(nextRun('week', 8, 5, '2026-12-25', 9)).toBe('2027-01-01');
  });
  it('monthly: the next such day of the month, over the new year', () => {
    expect(nextRun('month', 8, 1, '2026-12-25', 9)).toBe('2027-01-01');
    expect(nextRun('month', 8, 28, '2026-12-25', 9)).toBe('2026-12-28');
    expect(nextRun('month', 8, 25, '2026-12-25', 9)).toBe('2027-01-25');
  });
});
