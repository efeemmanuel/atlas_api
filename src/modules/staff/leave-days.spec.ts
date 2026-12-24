import { backOn, daysInYear, workingDays, yearsOf } from './leave-days';

const week = { workDays: [1, 2, 3, 4, 5], holidays: [{ date: '2026-12-25', name: 'Christmas Day' }, { date: '2027-01-01', name: 'New Year' }] };
describe('counting leave', () => {
  it('leaves out weekends and public holidays', () => {
    expect(workingDays('2026-12-21', '2026-12-27', week)).toBe(4);
    expect(workingDays('2026-12-26', '2026-12-27', week)).toBe(0);
    expect(workingDays('2026-12-25', '2026-12-25', week)).toBe(0);
  });
  it('counts Saturdays for a business that works them', () => expect(workingDays('2026-12-21', '2026-12-27', { ...week, workDays: [1, 2, 3, 4, 5, 6] })).toBe(5));
  it('splits leave over New Year between the two years', () => {
    expect(yearsOf('2026-12-28', '2027-01-05')).toEqual(['2026', '2027']);
    expect(daysInYear('2026-12-28', '2027-01-05', '2026', week)).toBe(4);
    expect(daysInYear('2026-12-28', '2027-01-05', '2027', week)).toBe(2);
    expect(daysInYear('2026-12-28', '2027-01-05', '2028', week)).toBe(0);
  });
  it('says when they are expected back', () => {
    expect(backOn('2026-12-24', week)).toBe('2026-12-28');
    expect(backOn('2026-12-22', week)).toBe('2026-12-23');
  });
});
