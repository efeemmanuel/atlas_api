/** What the messages that bring a customer their invoice, a reminder or a receipt can say. The words are templates ('invoice', 'invoice.reminder', 'invoice.receipt' and their SMS). */
import { SendWhat } from './invoice.entity';

const html = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const day = (d: string) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

interface Mail {
  number: string; customer: string; currency: string; total: number; paid: number; tax: number; taxName: string; taxRate: number; dueOn: string; note: string | null; link: string;
  lines: { text: string; quantity: number; unitPrice: number; amount: number }[]; seller: { name: string; email: string; phone: string; bankName: string; accountName: string; accountNumber: string; instructions: string };
}
export function salesInvoiceValues(i: Mail) {
  const cash = (n: number) => new Intl.NumberFormat('en-NG', { style: 'currency', currency: i.currency }).format(n);
  const s = i.seller;
  const row = (a: string, b: string) => `<tr><td style="padding:6px 12px 6px 0">${a}</td><td style="padding:6px 0;text-align:right">${b}</td></tr>`;
  return {
    business: s.name, customer: i.customer, number: i.number, left: cash(Math.round((i.total - i.paid) * 100) / 100), total: cash(i.total), paid: cash(i.paid), link: i.link, due: day(i.dueOn), note: i.note, instructions: s.instructions,
    contact: [s.phone, s.email].filter(Boolean).join(' or ') || `Contact ${s.name}`,
    lines: `<table style="width:100%;border-collapse:collapse">${i.lines.map((l) => row(`${html(l.text)}${l.quantity === 1 ? '' : ` (${l.quantity} × ${cash(l.unitPrice)})`}`, cash(l.amount))).join('')}${i.tax ? row(`${html(i.taxName)} (${i.taxRate}%)`, cash(i.tax)) : ''}${row('<strong>Total</strong>', `<strong>${cash(i.total)}</strong>`)}${i.paid ? row('Paid so far', cash(-i.paid)) : ''}</table>`,
    bank: [s.bankName && `Bank: ${html(s.bankName)}`, s.accountName && `Account name: ${html(s.accountName)}`, s.accountNumber && `Account number: ${html(s.accountNumber)}`, `Reference: ${html(i.number)}`].filter(Boolean).join('<br>'),
  };
}

/** The part of a WhatsApp message Meta lets us fill in; the rest is the template it approved. */
export const sentence = (what: SendWhat, v: { left: string; due: string; paid: string }) =>
  what === 'receipt' ? `we received ${v.paid}. Thank you. Your receipt is on the page.` : what === 'reminder' ? `a reminder that ${v.left} is still to be paid, by ${v.due}.` : `${v.left} to pay by ${v.due}.`;
