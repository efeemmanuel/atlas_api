/**
 * Matches what the AI read in a message to this business's own customers, products and addresses.
 * Plain word matching, on our side: the AI never sees the business's records.
 *
 *   matched     SKU/code given exactly, the name exactly, or every word found in exactly one record
 *   uncertain   every word found in several records: up to 5 suggestions, nothing chosen
 *   unmatched   nothing has all the words: highlighted, never guessed (suggestions share a word)
 */

export type MatchStatus = 'matched' | 'uncertain' | 'unmatched';

export interface Candidate {
  id: string;
  code: string;
  name: string;
}

export interface Match {
  status: MatchStatus;
  id: string | null;
  /** How it matched: code, name or words. */
  by?: 'code' | 'name' | 'words';
  suggestions: Candidate[];
}

/** Words that say nothing about which product it is. */
const NOISE = new Set(['the', 'of', 'and', 'for', 'a', 'an', 'pcs', 'pc', 'pieces', 'piece', 'units', 'unit', 'carton', 'cartons', 'ctn', 'ctns', 'pack', 'packs', 'bag', 'bags', 'box', 'boxes', 'x', 'please', 'pls',
  // Company suffixes: "Dufil Prima Foods PLC" is the supplier saved as "Dufil Prima Foods".
  'plc', 'ltd', 'limited', 'co', 'company', 'inc', 'nig', 'nigeria',
]);

export const normalise = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Crude plural folding: noodles → noodle, boxes stays meaningful enough. */
const stem = (w: string) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
export const words = (s: string) => normalise(s).split(' ').filter((w) => w && !NOISE.has(w)).map(stem);

export function match(text: string | null | undefined, candidates: Candidate[]): Match {
  if (!text || !text.trim()) return { status: 'unmatched', id: null, suggestions: [] };
  const n = normalise(text);
  const tokens = n.split(' ');

  const byCode = candidates.filter((c) => tokens.includes(normalise(c.code)) || normalise(c.code) === n);
  if (byCode.length === 1) return { status: 'matched', id: byCode[0].id, by: 'code', suggestions: [] };

  const byName = candidates.filter((c) => normalise(c.name) === n);
  if (byName.length === 1) return { status: 'matched', id: byName[0].id, by: 'name', suggestions: [] };

  const want = words(text);
  if (want.length === 0) return { status: 'unmatched', id: null, suggestions: [] };
  const scored = candidates.map((c) => {
    const have = new Set([...words(c.name), ...words(c.code)]);
    const hits = want.filter((w) => have.has(w) || [...have].some((h) => h.startsWith(w) && w.length >= 3)).length;
    return { c, hits };
  });
  const all = scored.filter((s) => s.hits === want.length);
  if (all.length === 1) return { status: 'matched', id: all[0].c.id, by: 'words', suggestions: [] };
  if (all.length > 1) return { status: 'uncertain', id: null, suggestions: all.slice(0, 5).map((s) => s.c) };
  const some = scored.filter((s) => s.hits > 0).sort((a, b) => b.hits - a.hits).slice(0, 5).map((s) => s.c);
  return { status: 'unmatched', id: null, suggestions: some };
}
