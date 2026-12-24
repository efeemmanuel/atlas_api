/**
 * Lets through only what an email needs. Whatever comes in is read tag by tag and written out again from the lists below, so scripts, forms
 * that ask for passwords, and addresses that aren't ordinary links can't get into an email somebody designs. `removed` says what was left out.
 */
const TAGS = new Set('a abbr b blockquote br center code div em font h1 h2 h3 h4 h5 h6 hr i img li ol p pre s small span strong sub sup table tbody td tfoot th thead tr u ul'.split(' '));
const EMPTY = new Set(['br', 'hr', 'img']);
/** Fine to leave out without a word: a page has them, an email's own part doesn't need them. */
const QUIET = new Set(['html', 'head', 'body', 'meta', 'title', 'tbody', 'link']);
/** Their inside goes too. */
const WHOLE = ['script', 'title', 'iframe', 'object', 'noscript', 'template', 'svg', 'math', 'textarea', 'select', 'video', 'audio', 'xmp', 'noembed', 'noframes', 'plaintext'];
const ATTRIBUTES = new Set('align alt bgcolor border cellpadding cellspacing class color colspan dir face height href lang role rowspan size src start style title type valign width'.split(' '));
const COLOURS = ['brandColour', 'onBrand'];
const BAD_CSS = /expression\(|javascript:|vbscript:|@import|behavior:|-moz-binding|\\|url\((?!["']?https:)/;
const FIELD = /\{\{\s*([#/]?)\s*(\w+)\s*\}\}/g;

export interface Clean { html: string; removed: string[] }
/** `links`: the fields that hold an address. `inside`: those that may stand in an attribute at all. */
export interface Allowed { links: string[]; inside: string[] }

/** What a browser would read, to judge an address or a style by. */
const plain = (s: string) =>
  s.replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi, (_, x, d) => { const n = x ? parseInt(x, 16) : Number(d); return n < 0x110000 ? String.fromCodePoint(n) : ''; })
    .replace(/&(colon|tab|newline|lpar|rpar|amp|quot|apos|lt|gt);?/gi, (_, n) => ({ colon: ':', tab: '\t', newline: '\n', lpar: '(', rpar: ')', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' })[n.toLowerCase() as 'tab'] ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0020\u007f-\u00a0\u200b-\u200f\u2028\u2029\ufeff]/g, '').toLowerCase();

/** null = not allowed. */
function attribute(tag: string, name: string, value: string, may: Allowed): string | null {
  if (!ATTRIBUTES.has(name)) return null;
  const fields = [...value.matchAll(FIELD)];
  if (fields.some((f) => f[1] || !(may.inside.includes(f[2]) || COLOURS.includes(f[2])))) return null;
  const read = plain(value);
  if (name === 'href' || name === 'src') {
    if ((name === 'href') !== (tag === 'a') || (name === 'src' && tag !== 'img')) return null;
    const start = /^\{\{(\w+)\}\}/.exec(value.trim().replace(/\{\{\s*(\w+)\s*\}\}/, '{{$1}}'))?.[1];
    if (start ? !may.links.includes(start) : !(name === 'src' ? /^https?:\/\/[^/]/ : /^(https?:\/\/[^/]|mailto:|tel:|#)/).test(read)) return null;
    return value.trim();
  }
  if (name === 'style') {
    if (fields.some((f) => !COLOURS.includes(f[2]))) return null;
    if (BAD_CSS.test(read)) return null;
  }
  return value;
}

const quoted = (v: string) => v.replace(/&(?!#?\w+;)/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function cleanHtml(source: string, may: Allowed): Clean {
  const removed = new Set<string>();
  const open: string[] = [];
  let out = '';
  let i = 0;
  const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^'"<>])*)>/y;
  while (i < source.length) {
    const next = source.indexOf('<', i);
    if (next < 0) { out += source.slice(i); break; }
    out += source.slice(i, next);
    i = next;
    if (source.startsWith('<!--', i)) { const end = source.indexOf('-->', i + 4); i = end < 0 ? source.length : end + 3; continue; }
    if (/^<[!?]/.test(source.slice(i, i + 2))) { const end = source.indexOf('>', i); i = end < 0 ? source.length : end + 1; continue; }
    TAG.lastIndex = i;
    const t = TAG.exec(source);
    if (!t) { out += '&lt;'; i++; continue; }
    i = TAG.lastIndex;
    const [closing, tag] = [!!t[1], t[2].toLowerCase()];
    if (tag === 'style') {
      if (closing) continue;
      const end = /<\/style[^>]*>/i.exec(source.slice(i));
      const css = end ? source.slice(i, i + end.index) : source.slice(i);
      i = end ? i + end.index + end[0].length : source.length;
      if (css.includes('<') || BAD_CSS.test(plain(css)) || [...css.matchAll(FIELD)].some((f) => f[1] || !COLOURS.includes(f[2]))) removed.add('style');
      else out += `<style>${css}</style>`;
      continue;
    }
    if (!TAGS.has(tag)) {
      if (!closing && !QUIET.has(tag)) removed.add(tag);
      if (!closing && WHOLE.includes(tag)) { const end = new RegExp(`</${tag}[^>]*>`, 'i').exec(source.slice(i)); i = end ? i + end.index + end[0].length : source.length; }
      continue;
    }
    if (closing) {
      const at = open.lastIndexOf(tag);
      if (at >= 0) { open.splice(at, 1); out += `</${tag}>`; }
      continue;
    }
    let written = '';
    const seen = new Set<string>();
    for (const [, rawName, a, b, c] of t[3].matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      const name = rawName.toLowerCase();
      if (seen.has(name)) continue;
      seen.add(name);
      const value = attribute(tag, name, a ?? b ?? c ?? '', may);
      if (value === null) { if (!/^(id|data-.*|aria-.*|xmlns.*|target|rel)$/.test(name)) removed.add(name === 'href' || name === 'src' ? `an address in <${tag}>` : name); }
      else written += ` ${name}="${quoted(value)}"`;
    }
    out += `<${tag}${written}>`;
    if (!EMPTY.has(tag)) open.push(tag);
  }
  // A tag left open would swallow what comes after it.
  return { html: out + open.reverse().map((t) => `</${t}>`).join(''), removed: [...removed] };
}
