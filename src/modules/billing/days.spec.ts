import { mailFor } from './billing.runner';
import { addDays, addMonths, daysBetween, isDay, minus, plus, todayIn, totals } from './days';

describe('billing dates and sums', () => {
  it('moves by months, keeping the 31st after a short month', () => {
    expect(addMonths('2027-01-31', 1, 31)).toBe('2027-02-28');
    expect(addMonths('2027-02-28', 1, 31)).toBe('2027-03-31');
    expect(addMonths('2028-02-29', 12, 29)).toBe('2029-02-28');
    expect(addMonths('2026-12-24', 1)).toBe('2027-01-24');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(daysBetween('2026-12-24', '2027-01-03')).toBe(10);
  });
  it('knows a real date, and what day it is where Atlas is', () => {
    expect(['2027-02-29', '2027-2-1', 'soon', null, '2028-02-29'].map(isDay)).toEqual([false, false, false, false, true]);
    expect(todayIn('Africa/Lagos', new Date('2026-12-24T23:30:00Z'))).toBe('2026-12-25');
  });
  it('adds money to the kobo', () => {
    expect(totals([{ text: 'a', amount: 0.1 }, { text: 'b', amount: 0.2 }], 0)).toEqual({ subtotal: 0.3, tax: 0, total: 0.3 });
    expect(totals([{ text: 'a', amount: 50000 }, { text: 'less', amount: -5000 }], 7.5)).toEqual({ subtotal: 45000, tax: 3375, total: 48375 });
    expect([minus(0.3, 0.1), plus(0.1, 0.2)]).toEqual([0.2, 0.3]);
  });
  it('sends the invoice, one reminder before, then every so many days after', () => {
    const s = { emailInvoices: true, remindBefore: 2, remindEvery: 7 };
    const i = { remindedOn: null, emailedAt: null, createdBy: null, dueOn: '2027-01-10', issuedOn: '2027-01-03', notice: null };
    const been = { ...i, emailedAt: new Date() };
    expect(mailFor(i, s, '2027-01-03')).toBe('invoice');
    expect(mailFor({ ...i, remindedOn: '2027-01-03' }, s, '2027-01-03')).toBeNull();
    expect(mailFor({ ...i, createdBy: 'someone' }, s, '2027-01-03')).toBeNull();
    expect(['07', '08', '09', '10', '11', '12', '18'].map((d) => mailFor(been, s, `2027-01-${d}`))).toEqual([null, 'before', null, null, 'overdue', null, 'overdue']);
    expect(mailFor({ ...been, notice: {} as never }, s, '2027-01-11')).toBeNull();
    expect(mailFor(been, { emailInvoices: true, remindBefore: 0, remindEvery: 0 }, '2027-01-11')).toBeNull();
  });
});
