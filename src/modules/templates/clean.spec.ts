import { cleanHtml } from './clean';
import { toHtml } from './design';
import { fieldsOf, KINDS, kindOf, FREE, topicOf } from './kinds';
import { compose, fill, lacking, standardOf } from './mail';

const may = { links: ['link'], inside: ['link', 'name'] };
const clean = (s: string) => cleanHtml(s, may);

describe('cleanHtml', () => {
  it('keeps an ordinary email as it is', () => {
    const s = '<div style="color:#111"><p>Hello {{name}}, 3 < 4 &amp; more</p><a href="{{link}}" title="For {{name}}">Go</a><img src="https://x.example.com/a.png" alt="A"></div>';
    expect(clean(s)).toEqual({ html: s.replace('3 < 4', '3 &lt; 4'), removed: [] });
  });
  it.each([
    ['<script>alert(1)</script>ok', 'ok'],
    ['<ScRipt src=x>alert(1)</sCript >ok', 'ok'],
    ['<img src=x onerror=alert(1)>', '<img>'],
    ['<img src="https://a.b/c" onerror="x" ONLOAD=y>', '<img src="https://a.b/c">'],
    ['<a href="javascript:alert(1)">x</a>', '<a>x</a>'],
    ['<a href="java&#115;cript:alert(1)">x</a>', '<a>x</a>'],
    ['<a href=" jav&Tab;ascript&colon;alert(1)">x</a>', '<a>x</a>'],
    ['<a href="data:text/html,x">x</a>', '<a>x</a>'],
    ['<a href="{{name}}">x</a>', '<a>x</a>'],
    ['<a href="{{#link}}x{{/link}}">x</a>', '<a>x</a>'],
    ['<form action="https://bad.example.com"><input name="password">Text</form>', 'Text'],
    ['<iframe src="https://bad.example.com"></iframe>ok', 'ok'],
    ['<svg><script>x</script></svg>ok', 'ok'],
    ['<p style="background:url(javascript:x)">a</p>', '<p>a</p>'],
    ['<p style="color:{{name}}">a</p>', '<p>a</p>'],
    ['<p style="width:expression(alert(1))">a</p>', '<p>a</p>'],
    ['<style>@import "x";</style>ok', 'ok'],
    ['<!-- <script>x</script> -->ok', 'ok'],
    ['<p title="a"b"><b', '&lt;p title="a"b">&lt;b'],
    ['<scr<script>x</script>ipt>', '&lt;script>'],
    ['<div><p>open', '<div><p>open</p></div>'],
    ['</div>x', 'x'],
    ['<base href="https://bad.example.com"><meta http-equiv="refresh">x', 'x'],
  ])('%s', (bad, good) => expect(clean(bad).html).toBe(good));
  it('says what it left out, and keeps a style that is harmless', () => {
    expect(clean('<form>a</form><p onclick="x" id="y">b</p>').removed).toEqual(['form', 'onclick']);
    expect(clean('<style>.a{color:#fff}</style><p class="a">b</p>')).toEqual({ html: '<style>.a{color:#fff}</style><p class="a">b</p>', removed: [] });
  });
  it('gives the same when cleaned twice, and is quick on nonsense', () => {
    const once = clean('<p title=\'"x\' >a & b</p><a href=https://a.b/?x=1&y=2>c').html;
    expect(clean(once).html).toBe(once);
    const t = Date.now();
    clean('<a "'.repeat(15_000));
    expect(Date.now() - t).toBeLessThan(3000);
  });
});

describe('the words Atlas comes with', () => {
  it.each([...KINDS, kindOf(FREE, false)!, kindOf(FREE, true)!].map((k) => [k.key, k] as const))('%s is whole, clean and uses only its own fields', (_, k) => {
    const t = standardOf(k);
    const known = new Set([...fieldsOf(k).map((f) => f.key), 'brandColour', 'onBrand']);
    expect([...`${t.subject}${t.body}`.matchAll(/\{\{[#/]?(\w+)\}\}/g)].map((m) => m[1]).filter((x) => !known.has(x))).toEqual([]);
    expect(lacking(k, t)).toEqual([]);
    if (k.channel === 'email') expect(clean2(k, t.body).removed).toEqual([]);
    const made = compose(k, t, Object.fromEntries(k.fields.map((f) => [f.key, f.sample])), { name: 'Eze Foods', phone: '1', email: 'a@b.example.com', logoUrl: null, colour: '#123456' });
    expect(made.subject + made.html).not.toMatch(/\{\{|undefined/);
  });
  const clean2 = (k: (typeof KINDS)[number], body: string) => { const fields = fieldsOf(k); const links = fields.filter((f) => f.type === 'link').map((f) => f.key); return cleanHtml(body, { links, inside: [...links, ...fields.filter((f) => !f.type).map((f) => f.key)] }); };
  it('finds the reason of a notification by what it opens', () => {
    expect(['/stock-counts/sheets/1', '/orders/1', '/settings?tab=checks'].map(topicOf)).toEqual(['notice.counts', 'notice.orders', 'notice']);
  });
});

describe('fields', () => {
  it('are escaped, never read twice, and parts that hang on an empty one go', () => {
    const k = KINDS.find((x) => x.key === 'notice')!;
    const look = { name: 'Eze', phone: '', email: '', logoUrl: null, colour: '#123456' };
    expect(compose(k, { subject: '{{title}} & {{name}}', body: '<p>{{name}}</p>{{#detail}}<i>{{detail}}</i>{{/detail}}' }, { name: '<b>{{title}}</b>', title: 'One\r\nBcc: x', detail: '' }, look)).toEqual({ subject: 'One Bcc: x & <b>{{title}}</b>', html: '<p>&#60;b&#62;{{title}}&#60;/b&#62;</p>' });
    expect(fill('{{#a}}A{{#b}}B{{/b}}{{/a}}', { a: 1 }, (_, v) => v)).toBe('A');
  });
  it('a link that disappears with something else counts as missing', () => {
    const k = KINDS.find((x) => x.key === 'notice')!;
    expect(lacking(k, { subject: '', body: '{{#detail}}{{link}}{{/detail}}' }).map((f) => f.key)).toEqual(['link']);
    expect(lacking(k, { subject: '{{link}}', body: 'x' })).toHaveLength(1);
    expect(lacking(k, { subject: '', body: '{{ link }}' })).toEqual([]);
  });
  it('blocks: what is typed stays text', () => {
    const html = toHtml({ page: '#ffffff', card: '#ffffff', ink: '#000000', accent: '#ffff00', font: 'Arial', blocks: [{ type: 'text', text: '<script>x</script> **bold**\nnext' }, { type: 'button', text: 'Go', link: 'https://a.b/"onclick="x' }] });
    expect(html).toContain('&#60;script&#62;x&#60;/script&#62; <strong>bold</strong><br>next');
    expect(html).toContain('href="https://a.b/&#34;onclick=&#34;x"');
    expect(html).toContain('color:#101828;text-decoration'); // dark words on yellow
  });
});
