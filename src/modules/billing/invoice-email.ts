/** What the emails about one invoice can say: when it is made, before it is due, and while it is late. The words are templates ('atlas.invoice', 'atlas.before', 'atlas.overdue'). */
import { BillingInvoice, BillingSettings } from './billing.entity';
import { minus } from './days';

export type MailKind = 'invoice' | 'before' | 'overdue';
const html = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const day = (d: string) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

export function invoiceValues(i: BillingInvoice, s: BillingSettings, url: string) {
  const cash = (n: number) => new Intl.NumberFormat('en-NG', { style: 'currency', currency: i.currency }).format(n);
  const row = (text: string, amount: number) => `<tr><td style="padding:6px 12px 6px 0">${html(text)}</td><td style="padding:6px 0;text-align:right">${cash(amount)}</td></tr>`;
  return {
    business: i.billTo, number: i.number, left: cash(minus(i.total, i.paid)), total: cash(i.total), due: day(i.dueOn), instructions: s.instructions, link: url,
    lines: `<table style="width:100%;border-collapse:collapse">${i.lines.map((l) => row(l.text, l.amount)).join('')}${i.tax ? row(`${i.taxName} (${i.taxRate}%)`, i.tax) : ''}${row('Total', i.total)}${i.paid ? row('Paid so far', -i.paid) : ''}</table>`,
    bank: [s.bankName && `Bank: ${html(s.bankName)}`, s.accountName && `Account name: ${html(s.accountName)}`, s.accountNumber && `Account number: ${html(s.accountNumber)}`, `Reference: ${html(i.number)}`].filter(Boolean).join('<br>'),
  };
}
