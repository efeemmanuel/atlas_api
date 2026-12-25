/**
 * An email put together from blocks, and the HTML it becomes. Written the way mail programs understand it: tables and styles on each part.
 * {{fields}} stay as they are; mail.ts fills them in when the email goes out.
 */
export const BLOCKS = ['logo', 'heading', 'text', 'button', 'picture', 'line', 'space'] as const;
export const FONTS = ['Arial', 'Verdana', 'Trebuchet MS', 'Georgia', 'Times New Roman', 'Courier New'] as const;
export type Align = 'left' | 'center' | 'right';

export interface Block { type: (typeof BLOCKS)[number]; text?: string; link?: string; url?: string; align?: Align; small?: boolean; /** Of a picture: how wide, in percent. */ width?: number }
export interface Design { page: string; card: string; ink: string; /** Buttons and the line on top. Null = the brand colour, also after it changes. */ accent: string | null; font: (typeof FONTS)[number]; blocks: Block[] }

export const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Black or white, whichever reads better on this colour. */
export function inkOn(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#101828' : '#ffffff';
}

/** Lines and **bold** as typed. */
const words = (s: string) => escape(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\r?\n/g, '<br>');
/** A block that holds nothing but one field disappears when that field is empty. */
const maybe = (text: string, html: string) => {
  const only = /^\s*(?:\*\*)?\{\{\s*(\w+)\s*\}\}(?:\*\*)?\s*$/.exec(text)?.[1];
  return only ? `{{#${only}}}${html}{{/${only}}}` : html;
};

function block(b: Block, d: Design): string {
  const align = b.align ?? 'left';
  const text = b.text ?? '';
  const [accent, on] = d.accent ? [d.accent, inkOn(d.accent)] : ['{{brandColour}}', '{{onBrand}}'];
  switch (b.type) {
    case 'logo':
      return `<div style="text-align:${align};margin:0 0 20px">{{logo}}</div>`;
    case 'heading':
      return maybe(text, `<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;text-align:${align}">${words(text)}</h1>`);
    case 'text':
      return maybe(text, `<div style="margin:0 0 16px;font-size:${b.small ? 13 : 15}px;line-height:1.6;text-align:${align}${b.small ? ';opacity:0.7' : ''}">${words(text)}</div>`);
    case 'button':
      return maybe(b.link ?? '', `<div style="margin:0 0 20px;text-align:${align}"><a href="${escape(b.link ?? '')}" style="display:inline-block;padding:12px 22px;border-radius:8px;background:${accent};color:${on};text-decoration:none;font-size:15px;font-weight:bold">${words(text)}</a></div>`);
    case 'picture': {
      const img = `<img src="${escape(b.url ?? '')}" alt="${escape(text)}" style="width:${b.width ?? 100}%;max-width:100%;border:0;border-radius:8px">`;
      return `<div style="margin:0 0 20px;text-align:${align}">${b.link ? `<a href="${escape(b.link)}">${img}</a>` : img}</div>`;
    }
    case 'line':
      return '<hr style="border:0;border-top:1px solid #d0d5dd;margin:20px 0">';
    case 'space':
      return '<div style="height:24px;line-height:24px">&nbsp;</div>';
  }
}

export const toHtml = (d: Design) =>
  `<div style="margin:0;padding:24px 12px;background:${d.page}"><table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;margin:0 auto;background:${d.card};color:${d.ink};border-top:4px solid ${d.accent ?? '{{brandColour}}'};border-radius:10px;font-family:'${d.font}',sans-serif"><tr><td style="padding:28px">\n`
  + d.blocks.map((b) => block(b, d)).join('\n')
  + '\n</td></tr></table></div>';
