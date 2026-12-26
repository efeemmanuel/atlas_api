import { maySee, MEASURE_KEYS, partsOf } from './measures';
import { withFeatures } from './rights';

const everyone = { has: () => true };
const moduleOf = (k: string) => (k.startsWith('orders.') ? 'orders' : undefined);

describe('figures follow the features a business has on', () => {
  it('a switched-off feature hides its figures, whatever data is left', () => {
    const logistics = withFeatures(everyone, new Set(['fleet', 'shipments', 'costs']), moduleOf);
    const seen = MEASURE_KEYS.filter((k) => maySee(logistics, k));
    expect(seen).toEqual(expect.arrayContaining(['delivered', 'late', 'failed', 'deliveryCosts', 'service']));
    for (const k of ['orders', 'invoiced', 'paid', 'profit', 'missing', 'missingValue', 'made'] as const) expect(seen).not.toContain(k);
    expect(partsOf(logistics)).toEqual(['deliveries', 'costs']);
  });

  it('a permission of a switched-off feature does not hold', () => {
    const off = withFeatures(everyone, new Set(['fleet']), moduleOf);
    expect(off.has('orders.view')).toBe(false);
    expect(off.has('reports.view')).toBe(true);
    expect(withFeatures(everyone, new Set(['orders']), moduleOf).has('orders.view')).toBe(true);
  });

  it('rent and cash come with their own feature; profit on orders only without invoices', () => {
    const seen = (...on: string[]) => MEASURE_KEYS.filter((k) => maySee(withFeatures(everyone, new Set(on), moduleOf), k));
    expect(seen('hires')).toEqual(['hireCharged', 'hirePaid']);
    expect(seen('passengers')).toEqual(['ticketMoney', 'passengers', 'emptySeats']);
    expect(seen('cash')).toEqual(['cashCollected', 'cashForClients', 'cashShort']);
    expect(seen('orders')).toContain('orderProfit');
    expect(seen('orders', 'invoices')).not.toContain('orderProfit');
  });

  it('nothing on, nothing shown', () => {
    expect(MEASURE_KEYS.filter((k) => maySee(withFeatures(everyone, new Set(), moduleOf), k))).toEqual([]);
  });
});
