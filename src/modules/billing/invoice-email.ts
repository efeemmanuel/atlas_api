/** The emails about one invoice: when it is made, before it is due, and while it is late. */
import { BillingInvoice, BillingSettings } from './billing.entity';
import { minus } from './days';

export type MailKind = 'invoice' | 'before' | 'overdue';
const html = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const day = (d: string) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

export function invoiceEmail(kind: MailKind, i: BillingInvoice, s: BillingSettings, url: string) {
  const cash = (n: number) => new Intl.NumberFormat('en-NG', { style: 'currency', currency: i.currency }).format(n);
  const left = cash(minus(i.total, i.paid));
  const subject = { invoice: `Invoice ${i.number} from ${s.name}: ${left}`, before: `${i.number} is due on ${day(i.dueOn)}`, overdue: `${i.number} is past its due date` }[kind];
  const first = {
    invoice: `Here is invoice ${i.number} for ${html(i.billTo)}. Please pay ${left} by ${day(i.dueOn)}.`,
    before: `Invoice ${i.number} for ${html(i.billTo)} is due on ${day(i.dueOn)}. ${left} is left to pay.`,
    overdue: `Invoice ${i.number} for ${html(i.billTo)} was due on ${day(i.dueOn)}. ${left} is still to be paid.`,
  }[kind];
  const row = (text: string, amount: number) => `<tr><td style="padding:4px 24px 4px 0">${html(text)}</td><td style="padding:4px 0;text-align:right">${cash(amount)}</td></tr>`;
  const bank = [s.bankName && `Bank: ${html(s.bankName)}`, s.accountName && `Account name: ${html(s.accountName)}`, s.accountNumber && `Account number: ${html(s.accountNumber)}`, `Reference: ${i.number}`].filter(Boolean);
  return {
    subject,
    html: `<p>${first}</p><table>${i.lines.map((l) => row(l.text, l.amount)).join('')}${i.tax ? row(`${i.taxName} (${i.taxRate}%)`, i.tax) : ''}${row('Total', i.total)}${i.paid ? row('Paid so far', -i.paid) : ''}</table>`
      + `<p>${bank.join('<br>')}</p>${s.instructions ? `<p>${html(s.instructions).replace(/\n/g, '<br>')}</p>` : ''}<p><a href="${url}">Open the invoice</a>. Once you have paid, tell us there so we can check for it.</p><p>If you already paid, thank you. You can ignore this message.</p>`,
  };
}
