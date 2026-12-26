/**
 * What a business can be given besides its plan, each with a price on the plan: a sector pack or another kind of business it asked for later, a feature, a theme or a 3D pack.
 * Keys look like 'pack:supply_chain', 'kind:haulage', 'feature:costs', 'theme:tower' and 'scene:night'.
 */
import { BusinessModel, MODELS, MODULES, PACKS } from './catalog';

export const THEME_NAMES = { glass: 'Glass', clean: 'Clean', midnight: 'Midnight', command: 'Command', tower: 'Control Tower' };
export const THEMES = Object.keys(THEME_NAMES);

/** Sets of 3D models and scenes, drawn by the web app. */
export const SCENE_PACK_NAMES = { city: 'City yard', harbour: 'Harbour', dispatch: 'Dispatch town', night: 'Night city', hologram: 'Hologram', toys: 'Toy box' };
export const SCENE_PACKS = Object.keys(SCENE_PACK_NAMES);

const NAMES = new Map<string, string>([
  ...PACKS.map((p) => [`pack:${p.key}`, `${p.name} pack`] as const),
  ...MODELS.map((m) => [`kind:${m.key}`, `${m.name}, kind of business`] as const),
  ...MODULES.map((m) => [`feature:${m.key}`, m.name] as const),
  ...Object.entries(THEME_NAMES).map(([k, n]) => [`theme:${k}`, `${n} theme`] as const),
  ...Object.entries(SCENE_PACK_NAMES).map(([k, n]) => [`scene:${k}`, `${n} 3D pack`] as const),
]);
export const EXTRA_KEYS = [...NAMES.keys()];
/** As it is written on an invoice. A kind of business goes by the name it has now (`kinds` from kinds.ts). */
export const extraName = (key: string, kinds: BusinessModel[] = []) => {
  const kind = kinds.find((m) => key === `kind:${m.key}`);
  return kind ? `${kind.name}, kind of business` : (NAMES.get(key) ?? key);
};

/** The keys of one kind, without the kind: extrasOf(['theme:tower', 'scene:night'], 'theme') = ['tower'] */
export const extrasOf = (extras: string[] | undefined, kind: 'pack' | 'kind' | 'feature' | 'theme' | 'scene') => (extras ?? []).filter((k) => k.startsWith(`${kind}:`)).map((k) => k.slice(kind.length + 1));
