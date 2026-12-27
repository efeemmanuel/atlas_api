/** Invoices and payments against a real Postgres database (atlas_test_invoices). */
import { DataSource } from 'typeorm';
import { TenantSequence } from '../../common/sequences/sequence.entity';
import { SequencesService } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { User } from '../auth/entities/user.entity';
import { Branch } from '../branches/entities/branch.entity';
import { Notice } from '../notices/notice.entity';
import { Partner } from '../partners/entities/partner.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { InvoiceSettings, SalesInvoice, SalesInvoiceLine, SalesPayment } from './invoice.entity';
import { Tenant } from '../auth/entities/tenant.entity';
import { MessageTemplate } from '../templates/template.entity';
import { Shipment } from '../shipments/shipment.entity';
import { assertInvoiceFits } from './deliveries';
import { InvoicesService } from './invoices.service';
import { InvoiceSendingService } from './sending.service';

jest.setTimeout(60_000);
const T = '00000000-0000-4000-8000-0000000000aa', OTHER = '00000000-0000-4000-8000-0000000000ab', LAGOS = '00000000-0000-4000-8000-0000000000b1', KANO = '00000000-0000-4000-8000-0000000000b2';
const code = (c: string) => ({ response: { code: c } });
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());

describe('Invoices and payments (real database)', () => {
  let db: DataSource, invoices: InvoicesService, sending: InvoiceSendingService;
  let shop: Partner, amaka: any, bisi: any, n = 0;
  const told: any[] = [], mails: any[] = [];
  const repo = (e: any) => db.getRepository<any>(e);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_invoices', [Branch, Tenant, MessageTemplate, Shipment, SalesInvoice, SalesInvoiceLine, SalesPayment, InvoiceSettings, Partner, OrganisationSettings, TenantSequence, User, Role, RoleAssignment, PlatformAdmin, Notice]);
    for (const tenantId of [T, OTHER]) await repo(OrganisationSettings).save({ tenantId, tradingName: 'Eze Riders', legalName: 'Eze Riders Ltd', country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY' });
    await repo(Tenant).save([{ id: T, name: 'Eze Riders', slug: 'eze-riders-inv', country: 'NG', status: 'active' }]);
    const audit: any = { record: async () => undefined, recordMany: async () => undefined };
    const partners: any = {
      get: async (tenantId: string, id: string) => repo(Partner).findOneByOrFail({ id, tenantId }),
      assertActive: async (tenantId: string, id: string) => repo(Partner).findOneByOrFail({ id, tenantId }),
    };
    const sequences = new SequencesService(db);
    invoices = new InvoicesService(db, partners, { assertActiveBranch: async () => undefined } as any, sequences, { tell: async (_t: string, ids: string[], what: any) => void told.push({ ids, ...what }) } as any, audit);
    const went = (by: string) => async (_t: string, to: string, ...rest: any[]) => { mails.push({ by, to, subject: rest[0], html: rest[1] ?? '' }); return by === 'whatsapp' ? { sent: false, error: 'WhatsApp refused it.' } : { sent: true }; };
    sending = new InvoiceSendingService(db, invoices, partners, { resolve: async (_t: string, kind: string) => (kind === 'whatsapp' ? null : {}) } as any, { email: went('email'), sms: went('sms'), whatsapp: went('whatsapp') } as any, { get: () => 'https://atlas.example.com/' } as any, audit);
    const person = async (fullName: string, isSystem: boolean) => {
      const id = (await repo(User).save({ tenantId: T, fullName, email: `p${++n}@example.com`, passwordHash: 'x', status: 'active' })).id;
      const role = await repo(Role).save({ tenantId: T, name: fullName, isSystem, permissions: [] });
      await repo(RoleAssignment).save({ tenantId: T, userId: id, roleId: role.id, scopeType: 'tenant', branchIds: [] });
      return { userId: id, tenantId: T, email: 'x@example.com' };
    };
    for (const [id, name] of [[LAGOS, 'Lagos'], [KANO, 'Kano']]) await repo(Branch).save({ id, tenantId: T, name, code: name.slice(0, 3).toUpperCase(), status: 'active' });
    amaka = await person('Amaka Eze', true); bisi = await person('Bisi Ola', false);
  });
  afterAll(() => db?.destroy());

  beforeEach(async () => {
    await db.query('DELETE FROM sales_payments; DELETE FROM shipments; DELETE FROM sales_invoice_lines; DELETE FROM sales_invoices; DELETE FROM invoice_settings; DELETE FROM partners');
    told.length = mails.length = 0;
    shop = await repo(Partner).save({ tenantId: T, code: 'CUS-1', name: 'Folake Stores', email: 'folake@example.com', phone: '+2348031234567' });
  });

  /** An invoice of 500,000.50 for one piece of work. */
  const bill = (more: object = {}, by = bisi) => make({ customerPartnerId: shop.id, branchId: LAGOS, extras: [{ text: 'Deliveries in March', unitPrice: 500000.5 }], ...more }, by);
  const make = (dto: any, by = bisi, scope: any = 'all') => invoices.make(by, dto, scope);
  const pay = (amount: number, more: object = {}, by = bisi) => invoices.pay(by, { customerPartnerId: shop.id, amount, method: 'transfer', paidOn: today, ...more } as any, 'all');
  const again = (i: any) => invoices.get(T, i.id, 'all');

  describe('invoices', () => {
    it('adds tax, counts the days to pay, and starts open', async () => {
      await invoices.saveSettings(amaka, { taxRate: 7.5, daysToPay: 7 });
      const i = await make({ customerPartnerId: shop.id, branchId: LAGOS, extras: [{ text: 'Deliveries in March', quantity: 8, unitPrice: 40000 }] });
      expect(i).toMatchObject({ number: 'INV-00001', customer: 'Folake Stores', subtotal: 320000, tax: 24000, total: 344000, left: 344000, status: 'open', overdue: false, by: 'Bisi Ola', lines: [{ text: 'Deliveries in March', quantity: 8, unitPrice: 40000 }] });
      expect(await invoices.summary(T, 'all', {})).toMatchObject({ open: 1, toInvoice: 0, late: 0 });
    });

    it('a service without a delivery', async () => {
      const i = await make({ customerPartnerId: shop.id, branchId: LAGOS, extras: [{ text: 'Two weeks of deliveries', quantity: 2, unitPrice: 450000.55 }] });
      expect(i).toMatchObject({ total: 900001.1, lines: [{ quantity: 2, shipmentId: null }] });
      expect(await make({ customerPartnerId: shop.id, extras: [{ text: 'x', unitPrice: 1 }] }, bisi, [KANO])).toMatchObject({ branchId: KANO });
      await expect(make({ customerPartnerId: shop.id, extras: [{ text: 'x', unitPrice: 1 }] })).rejects.toMatchObject(code('CUSTOMER_REQUIRED'));
      await expect(make({ extras: [{ text: 'x', unitPrice: 1 }] })).rejects.toMatchObject(code('CUSTOMER_REQUIRED'));
      await expect(make({ customerPartnerId: shop.id, branchId: LAGOS })).rejects.toMatchObject(code('INVOICE_EMPTY'));
      await expect(make({ customerPartnerId: shop.id, branchId: KANO, extras: [{ text: 'x', unitPrice: 1 }] }, bisi, [LAGOS])).rejects.toMatchObject(code('BRANCH_NOT_FOUND'));
    });

    it('one with money on it cannot be cancelled until the payment is taken back', async () => {
      const i = await bill();
      await pay(1000);
      await expect(invoices.void(amaka, i.id, 'Wrong', 'all')).rejects.toMatchObject(code('INVOICE_HAS_PAYMENTS'));
      const [p] = (await again(i)).payments;
      await invoices.reverse(amaka, p.id, 'Wrong customer', 'all');
      expect(await invoices.void(amaka, i.id, 'Wrong', 'all')).toMatchObject({ status: 'void', left: 0, voidedBy: 'Amaka Eze', voidReason: 'Wrong' });
      await expect(invoices.void(amaka, i.id, 'Wrong', 'all')).rejects.toMatchObject(code('INVOICE_VOID'));
    });

    it('dates, branches and businesses', async () => {
      await expect(bill({ issuedOn: '2099-01-01' })).rejects.toMatchObject(code('DATE_IN_FUTURE'));
      await expect(bill({ dueOn: '2020-01-01' })).rejects.toMatchObject(code('DUE_BEFORE_ISSUE'));
      const i = await bill({ issuedOn: '2026-01-01', dueOn: '2026-01-10' });
      expect((await invoices.list(T, { status: 'overdue', page: 1, limit: 20 } as any, 'all')).data).toMatchObject([{ number: i.number, overdue: true }]);
      expect(await invoices.summary(T, 'all', {})).toMatchObject({ late: 500000.5, lateCount: 1 });
      await expect(invoices.get(OTHER, i.id, 'all')).rejects.toMatchObject(code('INVOICE_NOT_FOUND'));
      await expect(invoices.get(T, i.id, [KANO])).rejects.toMatchObject(code('INVOICE_NOT_FOUND'));
      expect((await invoices.list(T, { page: 1, limit: 20 } as any, [KANO])).total).toBe(0);
    });

    it('goes to the customer every way, safely written, and says which one failed', async () => {
      const i = await make({ customerPartnerId: shop.id, branchId: LAGOS, extras: [{ text: '<b>Express run</b>', unitPrice: 500 }] });
      const r = await sending.send(bisi, i.id, 'invoice', ['email', 'sms', 'whatsapp'], 'all');
      expect(r.results).toEqual([{ by: 'email', sent: true, problem: null }, { by: 'sms', sent: true, problem: null }, { by: 'whatsapp', sent: false, problem: 'WhatsApp refused it.' }]);
      expect(r.invoice.sent).toMatchObject([{ what: 'invoice', by: 'email' }, { what: 'invoice', by: 'sms' }]);
      const email = mails.find((m) => m.by === 'email'), sms = mails.find((m) => m.by === 'sms');
      expect(email).toMatchObject({ to: 'folake@example.com', subject: expect.stringContaining(i.number) });
      expect(email.html).not.toContain('<b>');
      expect(sms.subject).toMatch(/500\.00 to pay by .*https:\/\/atlas\.example\.com\/i\/[\w-]{32}$/);
      await repo(Partner).update(shop.id, { email: null });
      expect((await sending.send(bisi, i.id, 'invoice', ['email'], 'all')).results).toMatchObject([{ sent: false, problem: 'This client has no email address yet.' }]);
      expect((await sending.share(bisi, i.id, 'invoice', 'all')).ways).toMatchObject([{ by: 'email', problem: expect.stringContaining('no email') }, { by: 'sms', problem: null }, { by: 'whatsapp', problem: 'Not connected yet.' }]);
    });

    it("the customer's page shows the invoice and nothing private; a receipt only once money came in", async () => {
      const i = await bill();
      await expect(sending.share(bisi, i.id, 'receipt', 'all')).rejects.toMatchObject(code('INVOICE_NOT_PAID'));
      const { url } = await sending.share(bisi, i.id, 'invoice', 'all'), token = url.split('/i/')[1];
      expect((await sending.share(amaka, i.id, 'reminder', 'all')).url).toBe(url);
      const page = await sending.page(token);
      expect(page).toMatchObject({ business: { name: 'Eze Riders' }, invoice: { number: i.number, left: 500000.5, seller: { name: 'Eze Riders Ltd' } }, payments: [] });
      expect(JSON.stringify(page)).not.toMatch(/Bisi|createdBy/);
      await pay(500000.5, { invoiceId: i.id });
      expect(await sending.page(token)).toMatchObject({ invoice: { status: 'paid', left: 0 }, payments: [{ amount: 500000.5, method: 'transfer' }] });
      await expect(sending.send(bisi, i.id, 'reminder', ['sms'], 'all')).rejects.toMatchObject(code('INVOICE_PAID'));
      await sending.send(bisi, i.id, 'receipt', ['sms'], 'all');
      expect(mails.at(-1).subject).toMatch(/we received .*500,000\.50/);
      for (const bad of ['', 'x', `${token}'`, token.slice(1) + 'A']) await expect(sending.page(bad)).rejects.toMatchObject(code('INVOICE_PAGE_CLOSED'));
      await repo(Tenant).update(T, { status: 'suspended' });
      await expect(sending.page(token)).rejects.toMatchObject(code('INVOICE_PAGE_CLOSED'));
      await repo(Tenant).update(T, { status: 'active' });
    });
  });

  describe('deliveries', () => {
    const ship = (more: object = {}) => repo(Shipment).save({ tenantId: T, number: `SHP-${++n}`, branchId: LAGOS, customerPartnerId: shop.id, destinationAddress: { line1: '5 Allen', city: 'Ikeja' }, status: 'delivered', deliveredAt: new Date('2026-03-14T10:00:00Z'), charge: 15000, ...more });
    const waiting = async (scope: any = 'all') => (await invoices.toInvoice(T, { page: 1, limit: 20 } as any, scope)).data;

    it('many deliveries of one customer go on one invoice, each once', async () => {
      const a = await ship(), b = await ship({ waitingCharge: 2000 });
      expect(await waiting()).toMatchObject([{ count: 2, customer: 'Folake Stores', number: null, amount: 32000 }]);
      expect(await invoices.summary(T, 'all', {})).toMatchObject({ toInvoice: 32000, toInvoiceCount: 2 });
      expect(await waiting([KANO])).toEqual([]);
      const start = await invoices.startDeliveries(T, { customerPartnerId: shop.id }, 'all');
      expect(start.deliveries).toMatchObject([{ number: a.number, left: 15000, picked: true, fixed: false }, { number: b.number, left: 17000 }]);
      const i = await make({ deliveries: [{ shipmentId: a.id }, { shipmentId: b.id }] });
      expect(i).toMatchObject({ customerPartnerId: shop.id, branchId: LAGOS, total: 32000, lines: [{ text: `Delivery ${a.number} to Ikeja, 14 March`, shipmentId: a.id }, { amount: 15000 }, { amount: 2000 }] });
      await expect(make({ deliveries: [{ shipmentId: a.id }] })).rejects.toMatchObject(code('DELIVERY_INVOICED'));
      expect(await waiting()).toEqual([]);
      await invoices.void(amaka, i.id, 'Wrong', 'all');
      expect(await waiting()).toHaveLength(1);
    });

    it('waiting added later is charged on its own; what is on an invoice can only go up', async () => {
      const a = await ship(), i = await make({ deliveries: [{ shipmentId: a.id }] });
      const terms = { charge: 15000, waitingCharge: null, feeFrom: null };
      await assertInvoiceFits(db, T, a, { ...terms, waitingCharge: 500 });
      for (const [next, other] of [[{ ...terms, charge: 14000 }], [{ ...terms, feeFrom: 'receiver' }], [terms, true]] as any[]) await expect(assertInvoiceFits(db, T, a, next, other)).rejects.toMatchObject({ response: { code: 'DELIVERY_INVOICED', message: expect.stringContaining(i.number) } });
      await repo(Shipment).update(a.id, { waitingCharge: 3000 });
      expect((await make({ deliveries: [{ shipmentId: a.id }] })).total).toBe(3000);
    });

    it('a price typed on the invoice becomes the price of the delivery; one is needed', async () => {
      const a = await ship({ charge: null, status: 'assigned', deliveredAt: null });
      expect(await waiting()).toEqual([]);
      expect((await invoices.startDeliveries(T, { shipmentId: a.id }, 'all')).deliveries).toMatchObject([{ price: null, picked: true }]);
      await expect(make({ deliveries: [{ shipmentId: a.id }] })).rejects.toMatchObject(code('DELIVERY_NO_PRICE'));
      expect((await make({ deliveries: [{ shipmentId: a.id, price: 12000 }], extras: [{ text: 'Packing', unitPrice: 500 }] })).total).toBe(12500);
      expect((await repo(Shipment).findOneByOrFail({ id: a.id })).charge).toBe(12000);
    });

    it('what the receiver paid at the door is never invoiced, waiting is', async () => {
      const a = await ship({ feeFrom: 'receiver' });
      expect(await waiting()).toEqual([]);
      await repo(Shipment).update(a.id, { waitingCharge: 700 });
      expect((await make({ deliveries: [{ shipmentId: a.id, price: 99 }] })).total).toBe(700);
    });

    it('two people at the same moment, other customers, branches and businesses', async () => {
      const a = await ship(), other = await repo(Partner).save({ tenantId: T, code: 'CUS-2', name: 'Kemi Stores' });
      const b = await ship({ customerPartnerId: other.id }), c = await ship({ customerPartnerId: null }), d = await ship({ status: 'cancelled' }), k = await ship({ branchId: KANO });
      const pick = (...x: any[]) => ({ deliveries: x.map((y) => ({ shipmentId: y.id })) });
      for (const bad of [pick(a, b), pick(a, k), { ...pick(a), customerPartnerId: other.id }]) await expect(make(bad)).rejects.toMatchObject(code('DELIVERIES_DIFFER'));
      await expect(make(pick(c))).rejects.toMatchObject(code('DELIVERY_NO_CUSTOMER'));
      await expect(make(pick(d))).rejects.toMatchObject(code('DELIVERY_NOT_FOUND'));
      await expect(make(pick(a), bisi, [KANO])).rejects.toMatchObject(code('DELIVERY_NOT_FOUND'));
      await expect(make(pick(a), { ...bisi, tenantId: OTHER })).rejects.toMatchObject(code('DELIVERY_NOT_FOUND'));
      const done = await Promise.allSettled([make(pick(a)), make(pick(a), amaka), make(pick(a))]);
      expect(done.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    });
  });

  describe('payments', () => {
    it('one transfer pays the oldest invoices first, or the one it was for', async () => {
      const mk = (unitPrice: number, issuedOn: string) => make({ customerPartnerId: shop.id, branchId: LAGOS, issuedOn, extras: [{ text: 'Express run', unitPrice }] });
      const a = await mk(1000.1, '2026-01-01'), b = await mk(2000.2, '2026-02-01'), c = await mk(3000, '2026-03-01');
      expect((await pay(1500.1)).parts).toEqual([{ invoiceId: a.id, amount: 1000.1 }, { invoiceId: b.id, amount: 500 }]);
      expect([(await again(a)).status, (await again(b)).left]).toEqual(['paid', 1500.2]);
      expect((await pay(3500, { invoiceId: c.id })).parts).toEqual([{ invoiceId: c.id, amount: 3000 }, { invoiceId: b.id, amount: 500 }]);
      await expect(pay(1000.21)).rejects.toMatchObject(code('PAYMENT_TOO_MUCH'));
      await pay(1000.2);
      expect((await again(b)).status).toBe('paid');
      await expect(pay(1)).rejects.toMatchObject(code('NOTHING_OWED'));
      expect((await invoices.payments(T, { page: 1, limit: 20 } as any, 'all')).data).toHaveLength(3);
      expect(await invoices.summary(T, 'all', { customerPartnerId: shop.id })).toMatchObject({ owed: 0, received: 6000.3 });
    });

    it('money that arrives twice at the same moment is counted once', async () => {
      const i = await bill();
      const done = await Promise.allSettled([pay(500000.5), pay(500000.5), pay(500000.5)]);
      expect(done.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect((await again(i)).paid).toBe(500000.5);
    });

    it('the same bank reference is questioned, a future date refused', async () => {
      await bill();
      await pay(100, { reference: 'GTB-778' });
      await expect(pay(100, { reference: 'gtb-778' })).rejects.toMatchObject(code('PAYMENT_REFERENCE_USED'));
      await pay(100, { reference: 'gtb-778', confirmDuplicate: true });
      await expect(pay(100, { paidOn: '2099-01-01' })).rejects.toMatchObject(code('DATE_IN_FUTURE'));
    });

    it('a reversed payment stays in sight, its invoices open again, and the owners hear', async () => {
      const i = await bill(), p = await pay(500000.5);
      await invoices.reverse(bisi, p.id, 'Cheque bounced', 'all');
      expect(await again(i)).toMatchObject({ status: 'open', paid: 0, payments: [{ number: p.number, reverseReason: 'Cheque bounced', reversedBy: 'Bisi Ola' }] });
      expect(told).toMatchObject([{ ids: [amaka.userId], detail: 'Cheque bounced' }]);
      await expect(invoices.reverse(bisi, p.id, 'Again', 'all')).rejects.toMatchObject(code('PAYMENT_REVERSED'));
      expect(await invoices.summary(T, 'all', {})).toMatchObject({ received: 0 });
    });

    it('a new bank account on the invoices is told to the other owners', async () => {
      await invoices.saveSettings(bisi, { bankName: 'GTBank', accountNumber: '0123456789' });
      expect(told).toMatchObject([{ ids: [amaka.userId], title: 'The bank account on your invoices was changed', email: true }]);
      await invoices.saveSettings(bisi, { daysToPay: 30 });
      expect(told).toHaveLength(1);
      expect(await invoices.settingsOf(T)).toMatchObject({ bankName: 'GTBank', daysToPay: 30, taxName: 'VAT' });
    });
  });
});
