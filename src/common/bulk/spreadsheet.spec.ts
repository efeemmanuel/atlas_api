import { writeCsv } from './spreadsheet';

describe('CSV exports', () => {
  const cell = (v: string) => writeCsv(['x'], [{ x: v }]).toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/).slice(1).join('\n').replace(/\s+$/, '');

  it('never lets a value start a formula, also after a tab or a line return', () => {
    for (const v of ['=1+1', '+1', '@SUM(A1)', '-2+3', '\t=1+1', '\r=1+1', '\n=1+1']) expect(cell(v).replace(/^"/, '')).toMatch(/^'/);
  });

  it('leaves plain words and negative numbers alone', () => {
    expect(cell('Ada Okafor')).toBe('Ada Okafor');
    expect(cell('-250.50')).toBe('-250.50');
  });
});
