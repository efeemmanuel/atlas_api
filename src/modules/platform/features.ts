/**
 * Which features a tenant ends up with:
 *   1. everything in its packs, together
 *   2. minus what its plan doesn't allow
 *   3. plus or minus the changes made for this tenant, and the extras it pays for, which always win
 *   4. plus whatever those features need to work; a feature whose need was switched off goes too
 */
import { MODULES, MODULE_KEYS, findModule } from '../settings/catalog';

export interface FeatureChoice {
  packs: string[][];
  /** Packs it asked for later and pays for by themselves: its plan doesn't hold them back. */
  paid?: string[][];
  /** Null = the plan allows everything (or there is no plan). */
  plan: string[] | null;
  own: Record<string, boolean>;
  /** Features it pays for on top of its plan. */
  extras?: string[];
}
export interface FeatureResult {
  key: string;
  name: string;
  on: boolean;
  /** pack, added (for this tenant), needed (by another feature), removed (for this tenant), plan (not in the plan), needs (something it needs is off), none */
  why: 'pack' | 'added' | 'needed' | 'removed' | 'plan' | 'needs' | 'none';
}

const needsOf = (key: string): string[] => (findModule(key)?.requires ?? []).flatMap((k) => [k, ...needsOf(k)]);

export function resolveFeatures({ packs, paid = [], plan, own, extras = [] }: FeatureChoice): FeatureResult[] {
  const bought = new Set(paid.flat());
  const inPacks = new Set([...packs.flat(), ...bought]);
  const off = (key: string) => own[key] === false && !extras.includes(key);
  const added = (key: string) => own[key] === true || extras.includes(key);
  const wanted = MODULE_KEYS.filter((k) => !off(k) && (added(k) || (inPacks.has(k) && (!plan || plan.includes(k) || bought.has(k)))));
  const works = wanted.filter((k) => !needsOf(k).some(off));
  const needed = new Set(works.flatMap(needsOf));

  return MODULES.map(({ key, name }) => {
    if (works.includes(key)) return { key, name, on: true, why: added(key) ? 'added' : 'pack' };
    if (needed.has(key)) return { key, name, on: true, why: 'needed' };
    if (off(key)) return { key, name, on: false, why: 'removed' };
    if (wanted.includes(key)) return { key, name, on: false, why: 'needs' };
    return { key, name, on: false, why: inPacks.has(key) ? 'plan' : 'none' };
  });
}

export const featuresOn = (c: FeatureChoice) => resolveFeatures(c).filter((f) => f.on).map((f) => f.key);

/** This tenant's changes, extended so it stays on exactly what it has whatever its packs and plan say. */
export function keepOn(have: string[], choice: FeatureChoice): Record<string, boolean> {
  const now = [...new Set([...have, ...have.flatMap(needsOf)])]; // a feature can't stay without what it needs
  const own = { ...choice.own };
  // Again until nothing differs: switching one off can drop another that was on only because the first needed it.
  for (;;) {
    const next = featuresOn({ ...choice, own });
    const differs = MODULE_KEYS.filter((k) => next.includes(k) !== now.includes(k));
    if (!differs.length) return own;
    for (const k of differs) own[k] = now.includes(k);
  }
}
