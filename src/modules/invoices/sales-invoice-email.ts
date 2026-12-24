/** The email that brings a customer their invoice. */
const html = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const day = (d: string) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

interface Mail {
  number: string; customer: string; currency: string; total: number; paid: number; tax: number; taxName: string; taxRate: number; dueOn: string; note: string | null;
  lines: { text: string; quantity: number; unitPrice: number; amount: number }[]; seller: { name: string; email: string; phone: string; bankName: string; accountName: string; accountNumber: string; instructions: string };
}
export function salesInvoiceEmail(i: Mail) {
  const cash = (n: number) => new Intl.NumberFormat('en-NG', { style: 'currency', currency: i.currency }).format(n);
  const left = cash(Math.round((i.total - i.paid) * 100) / 100);
  const s = i.seller;
  const row = (a: string, b: string) => `<tr><td style="padding:4px 24px 4px 0">${a}</td><td style="padding:4px 0;text-align:right">${b}</td></tr>`;
  const bank = [s.bankName && `Bank: ${html(s.bankName)}`, s.accountName && `Account name: ${html(s.accountName)}`, s.accountNumber && `Account number: ${html(s.accountNumber)}`, `Reference: ${i.number}`].filter(Boolean);
  return {
    subject: `Invoice ${i.number} from ${s.name}: ${left}`,
    html: `<p>Hello ${html(i.customer)},</p><p>Here is invoice ${i.number} from ${html(s.name)}. Please pay ${left} by ${day(i.dueOn)}.</p>`
      + `<table>${i.lines.map((l) => row(`${html(l.text)}${l.quantity === 1 ? '' : ` (${l.quantity} × ${cash(l.unitPrice)})`}`, cash(l.amount))).join('')}${i.tax ? row(`${html(i.taxName)} (${i.taxRate}%)`, cash(i.tax)) : ''}${row('<strong>Total</strong>', `<strong>${cash(i.total)}</strong>`)}${i.paid ? row('Paid so far', cash(-i.paid)) : ''}</table>`
      + `<p>${bank.join('<br>')}</p>${s.instructions ? `<p>${html(s.instructions).replace(/\n/g, '<br>')}</p>` : ''}${i.note ? `<p>${html(i.note).replace(/\n/g, '<br>')}</p>` : ''}`
      + `<p>Questions? ${[s.phone, s.email].filter(Boolean).map(html).join(' or ') || `Contact ${html(s.name)}`}. Always check a changed bank account by phone before you pay.</p>`,
  };
}
