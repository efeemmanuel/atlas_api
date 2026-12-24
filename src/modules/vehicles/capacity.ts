/** What the capacity typed for a vehicle means: a weight in kg, a volume in m³, or something we can't compare (pallets, litres). */
export function measureOf(unit: string | null | undefined): { kind: 'kg' | 'm³'; times: number } | null {
  const u = (unit ?? '').trim().toLowerCase();
  if (/^(t|tons?|tonnes?)$/.test(u)) return { kind: 'kg', times: 1000 };
  if (/^(kgs?|kilos?|kilograms?)$/.test(u)) return { kind: 'kg', times: 1 };
  if (/^(m3|m³|cbm|cubic met(er|re)s?)$/.test(u)) return { kind: 'm³', times: 1 };
  return null;
}
