/**
 * Deliveries an AI read out of a message, checked against the message without an AI. A phone number or an amount that isn't in the text is left out,
 * and every other word the text doesn't have is said, so the person who checks the rows knows where to look.
 */
import { words } from './matcher';
import { numbersIn } from './numbers';

export type Field = 'name' | 'phone' | 'address' | 'item' | 'quantity' | 'collect' | 'note';
export type ReadOrder = Record<Field, string> & { /** What to look at, by field. */ check: Partial<Record<Field, string>> };

const COUNT = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const MOST: Record<Field, number> = { name: 150, phone: 20, address: 200, item: 150, quantity: 6, collect: 14, note: 1000 };
const str = (v: unknown, most: number) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim().slice(0, most) : '');
/** Digits that belong together: "0803 111-2222" is 08031112222. */
const joined = (s: string) => s.replace(/(\d)[\s().\-]+(?=\d)/g, '$1');

export function checkOrder(raw: Record<string, unknown>, text: string): ReadOrder {
  const x = { check: {} } as ReadOrder, said = new Set(words(text)), numbers = numbersIn(text).map((n) => n.value);
  for (const k of Object.keys(MOST) as Field[]) x[k] = str(raw[k], MOST[k]);

  const phone = x.phone.replace(/\D/g, '');
  if (phone && (phone.length < 7 || !joined(text).replace(/[^\d ]/g, ' ').includes(phone.slice(-10)))) {
    x.check.phone = `The AI read ${x.phone}, but that number is not in the text. Type it yourself.`;
    x.phone = '';
  }
  const amount = Number(x.collect.replace(/[^\d.]/g, ''));
  if (!amount) x.collect = '';
  else if (numbers.some((n) => Math.abs(n - amount) < 0.01)) x.collect = String(amount);
  else {
    x.check.collect = `The AI read ${amount.toLocaleString('en')}, but that amount is not in the text. Type it yourself.`;
    x.collect = '';
  }
  const many = Number(x.quantity);
  const counted = Number.isInteger(many) && many > 0 && (many === 1 || numbers.includes(many) || said.has(COUNT[many] ?? '-'));
  if (x.quantity && !counted) x.check.quantity = 'How many is not clear from the text.';
  x.quantity = counted ? String(many) : '1';

  for (const k of ['name', 'address', 'item'] as const) {
    const strange = [...new Set(x[k].split(/\s+/).filter((w) => words(w).some((p) => !said.has(p))))];
    if (strange.length) x.check[k] = `Not in the text: ${strange.slice(0, 4).join(' ')}. Check it.`;
  }
  if (!x.name) x.check.name = 'The text does not say who receives it.';
  if (!x.address) x.check.address = 'The text does not say where it goes.';
  return x;
}
