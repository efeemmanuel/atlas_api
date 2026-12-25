/** The rules for which features a business ends up with, and authenticator codes. */
import { MODELS, modelFeatures, MODULES, PACKS } from '../settings/catalog';
import { featuresOn, keepOn, resolveFeatures } from './features';
import { matchTotp, newTotpSecret, seal, stepNow, totpAt, unseal } from './totp';

const [LOGISTICS, SUPPLY] = PACKS.map((p) => p.features);
const why = (c: Parameters<typeof resolveFeatures>[0], key: string) => resolveFeatures(c).find((f) => f.key === key);

describe('features', () => {
  it('every pack brings what its own features need', () => {
    for (const p of PACKS) for (const k of p.features) expect(MODULES.find((m) => m.key === k)!.requires.filter((r) => !p.features.includes(r))).toEqual([]);
  });

  it('every business model works from its own features, and can tick only real ones of its own', () => {
    const real = MODULES.map((m) => m.key);
    for (const m of MODELS) {
      const ticks = m.features.map((f) => f.key);
      expect([...featuresOn({ packs: [modelFeatures(m)], plan: null, own: {} })].sort()).toEqual([...modelFeatures(m)].sort()); // nothing drags in what the screen doesn't show
      expect([...m.always, ...ticks].filter((k) => !real.includes(k))).toEqual([]);
      expect(new Set([...m.always, ...ticks]).size).toBe(m.always.length + ticks.length);
    }
  });

  it('a feature is of one kind in its pack, or shared by all of them', () => {
    for (const pack of ['logistics', 'supply_chain']) {
      const own = MODELS.filter((m) => m.pack === pack).flatMap((m) => m.features.filter((f) => !f.shared).map((f) => f.key));
      expect(own).toEqual([...new Set(own)]);
      const always = new Set(MODELS.filter((m) => m.pack === pack).flatMap((m) => m.always));
      expect(own.filter((k) => always.has(k))).toEqual([]);
    }
  });

  it('adds the packs together, each feature once', () => {
    const on = featuresOn({ packs: [LOGISTICS, SUPPLY], plan: null, own: {} });
    expect([...on].sort()).toEqual([...new Set([...LOGISTICS, ...SUPPLY])].sort());
  });

  it('nothing chosen gives nothing', () => expect(featuresOn({ packs: [], plan: null, own: {} })).toEqual([]));

  it('the plan holds back what it does not include', () => {
    const c = { packs: [LOGISTICS], plan: ['fleet', 'shipments'], own: {} };
    expect(featuresOn(c)).toEqual(['fleet', 'shipments']);
    expect(why(c, 'costs')).toMatchObject({ on: false, why: 'plan' });
  });

  it("the business's own changes win over packs and plan", () => {
    const c = { packs: [LOGISTICS], plan: ['fleet', 'shipments'], own: { costs: true, customers: false } };
    expect(featuresOn(c)).toEqual(['fleet', 'shipments', 'costs']);
  });

  it('brings what a feature needs, all the way down', () => {
    const c = { packs: [], plan: null, own: { production: true } };
    expect(featuresOn(c)).toEqual(['products', 'locations', 'inventory', 'production']);
    expect(why(c, 'products')).toMatchObject({ on: true, why: 'needed' });
  });

  it('switching off a feature takes what needs it with it', () => {
    const c = { packs: [SUPPLY], plan: null, own: { products: false } };
    const on = featuresOn(c);
    for (const k of ['products', 'inventory', 'orders']) expect(on).not.toContain(k);
    expect(why(c, 'inventory')).toMatchObject({ on: false, why: 'needs' });
  });

  it('never leaves a feature on without what it needs, whatever is chosen', () => {
    const keys = MODULES.map((m) => m.key);
    for (let i = 0; i < 500; i++) {
      const some = () => keys.filter(() => Math.random() < 0.4);
      const own = Object.fromEntries(some().map((k) => [k, Math.random() < 0.5]));
      const choice = { packs: [some(), some()], plan: Math.random() < 0.5 ? some() : null, own };
      const on = featuresOn(choice);
      for (const m of MODULES.filter((x) => on.includes(x.key))) expect(m.requires.filter((r) => !on.includes(r))).toEqual([]);
      // keepOn: packs and plan change, the business stays exactly the same.
      const next = { packs: [some()], plan: Math.random() < 0.5 ? some() : null, own };
      expect(featuresOn({ ...next, own: keepOn(on, next) })).toEqual(on);
    }
  });
});

describe('authenticator codes', () => {
  // RFC 6238 appendix B, last 6 digits. The key is "12345678901234567890" in base32.
  const KEY = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  it.each([[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [20000000000, '353130']])('matches the standard at %d', (seconds, code) => {
    expect(totpAt(KEY, Math.floor(seconds / 30))).toBe(code);
  });

  it('takes a code one step early or late, not two, and never one already used', () => {
    const secret = newTotpSecret();
    const now = Date.now();
    const step = stepNow(now);
    expect(matchTotp(secret, totpAt(secret, step - 1), 0, now)).toBe(step - 1);
    expect(matchTotp(secret, totpAt(secret, step + 1), 0, now)).toBe(step + 1);
    expect(matchTotp(secret, totpAt(secret, step), step, now)).toBeNull();
    expect(matchTotp(secret, 'abcdef', 0, now)).toBeNull();
  });

  it('keeps keys encrypted', () => {
    const sealed = seal(KEY, 'one');
    expect(sealed).not.toContain(KEY);
    expect(unseal(sealed, 'one')).toBe(KEY);
    expect(() => unseal(sealed, 'two')).toThrow();
  });
});
