import { evaluate, FormulaError, parse, refs } from './formula';

const known = (k: string) => ['deliveryCosts', 'delivered', 'invoiced', 'paid'].includes(k);
const run = (f: string, v: Record<string, number>) => evaluate(parse(f, known), v);

describe('custom figure formulas', () => {
  it('works out sums, order of operations, brackets and minus', () => {
    expect(run('{deliveryCosts} / {delivered}', { deliveryCosts: 1000, delivered: 4 })).toBe(250);
    expect(run('({invoiced} - {paid}) * 100 / {invoiced}', { invoiced: 200, paid: 150 })).toBe(25);
    expect(run('{paid} + 2 * 3', { paid: 1 })).toBe(7);
    expect(run('-{paid} + 10', { paid: 4 })).toBe(6);
    expect(run('{paid} * 1.5', { paid: 2 })).toBe(3);
  });

  it('gives nothing for dividing by nothing or a missing figure', () => {
    expect(run('{deliveryCosts} / {delivered}', { deliveryCosts: 5, delivered: 0 })).toBeNull();
    expect(run('{deliveryCosts} / {delivered}', { deliveryCosts: 5 })).toBeNull();
  });

  it('lists the figures it uses', () => {
    expect(refs(parse('{paid} / {invoiced} + {paid}', known)).sort()).toEqual(['invoiced', 'paid']);
  });

  it.each([
    ['', 'Write a formula.'], ['{nope} / 2', 'There is no figure "nope".'], ['({paid} + 1', 'A bracket is not closed.'],
    ['{paid} +', 'The formula stops too early.'], ['2 + 3', 'Use at least one figure.'], ['{paid}; drop table x', '";" can\'t be used here.'],
    ['process.exit()', '"p" can\'t be used here.'], ['{paid', 'A figure name is not closed with }.'],
  ])('refuses %j', (f, why) => {
    expect(() => parse(f, known)).toThrow(new FormulaError(why));
  });
});
