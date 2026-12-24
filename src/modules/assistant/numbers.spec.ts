import { inventedNumbers, readJson } from './numbers';

describe('Numbers the AI wrote', () => {
  const table = ['[["Missing","77,257,000"],["Late","₦1,250.50"],["Share","12%"],["Day","3 Dec 2026"]]'];
  it.each([
    ['₦77,257,000 is missing.', []],
    ['About ₦77.3 million is missing, ₦77.26M to be exact.', []],
    ['₦77M, 12% late on 3 December 2026.', []],
    ['₦1,251 is late.', []],
    ['₦78 million is missing.', ['78 million']],
    ['₦77.4M is missing.', ['77.4M']],
    ['13% late, 5 customers.', ['13', '5']],
    ['Nothing to say.', []],
  ])('%s', (answer, wrong) => expect(inventedNumbers(answer, table)).toEqual(wrong));
  it('a rounded thousand is not a small number', () => expect(inventedNumbers('77 bags', table)).toEqual(['77']));
  it('takes the JSON out of whatever stands around it', () => {
    expect(readJson('Sure:\n```json\n{"look":[{"name":"owed"}]}\n```')).toEqual({ look: [{ name: 'owed' }] });
    for (const x of ['', 'no', '{"a":', '[1]', '} {']) expect(readJson(x)).toBeNull();
  });
});
