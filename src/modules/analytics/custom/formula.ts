/**
 * A business's own figure, as a formula over the standard ones: `{deliveryCosts} / {delivered}`, `({invoiced} - {paid}) * 100 / {invoiced}`.
 * Only figures in braces, numbers, + - * / and brackets. It is read into a tree, never run as code.
 */
export type Node = { n: number } | { ref: string } | { op: '+' | '-' | '*' | '/'; a: Node; b: Node } | { neg: Node };

export class FormulaError extends Error {}

const MAX = 300;

export function parse(text: string, known: (key: string) => boolean): Node {
  if (!text.trim()) throw new FormulaError('Write a formula.');
  if (text.length > MAX) throw new FormulaError(`A formula can be at most ${MAX} characters.`);
  let i = 0;
  const space = () => { while (i < text.length && /\s/.test(text[i])) i++; };
  const peek = () => { space(); return text[i]; };

  const atom = (): Node => {
    const c = peek();
    if (c === '(') {
      i++;
      const e = sum();
      if (peek() !== ')') throw new FormulaError('A bracket is not closed.');
      i++;
      return e;
    }
    if (c === '-') { i++; return { neg: atom() }; }
    if (c === '{') {
      const end = text.indexOf('}', i);
      if (end < 0) throw new FormulaError('A figure name is not closed with }.');
      const ref = text.slice(i + 1, end).trim();
      if (!known(ref)) throw new FormulaError(`There is no figure "${ref}".`);
      i = end + 1;
      return { ref };
    }
    const m = /^\d+(\.\d+)?/.exec(text.slice(i));
    if (m) { i += m[0].length; return { n: Number(m[0]) }; }
    throw new FormulaError(c === undefined ? 'The formula stops too early.' : `"${c}" can't be used here.`);
  };
  const product = (): Node => {
    let a = atom();
    for (let c = peek(); c === '*' || c === '/'; c = peek()) { i++; a = { op: c, a, b: atom() }; }
    return a;
  };
  const sum = (): Node => {
    let a = product();
    for (let c = peek(); c === '+' || c === '-'; c = peek()) { i++; a = { op: c, a, b: product() }; }
    return a;
  };

  const tree = sum();
  if (peek() !== undefined) throw new FormulaError(`"${text[i]}" can't be used here.`);
  if (!refs(tree).length) throw new FormulaError('Use at least one figure.');
  return tree;
}

/** The figures a formula uses. */
export function refs(t: Node): string[] {
  if ('ref' in t) return [t.ref];
  if ('neg' in t) return refs(t.neg);
  if ('op' in t) return [...new Set([...refs(t.a), ...refs(t.b)])];
  return [];
}

/** Null when it can't be worked out: a figure is missing, or something is divided by nothing. */
export function evaluate(t: Node, values: Partial<Record<string, number>>): number | null {
  if ('n' in t) return t.n;
  if ('ref' in t) return values[t.ref] ?? null;
  if ('neg' in t) { const v = evaluate(t.neg, values); return v === null ? null : -v; }
  const a = evaluate(t.a, values), b = evaluate(t.b, values);
  if (a === null || b === null) return null;
  if (t.op === '/') return b === 0 ? null : a / b;
  return t.op === '+' ? a + b : t.op === '-' ? a - b : a * b;
}
