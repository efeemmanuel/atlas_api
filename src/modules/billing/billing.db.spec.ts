/** Billing against a real Postgres: invoices by themselves and by hand, payments, reminders, and locking out and back in. */
import { HttpException, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditLog } from '../../common/audit/audit-log.entity';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { Tenant, TenantStatus } from '../auth/entities/tenant.entity';
import { User, UserStatus } from '../auth/entities/user.entity';
import { Plan } from '../platform/entities/plan.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { SectorPack } from '../platform/entities/sector-pack.entity';
import { TenantSetup } from '../platform/entities/tenant-setup.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { AccountDto, BillingSettingsDto, ListInvoicesQuery } from './billing.dto';
import { BillingAccount, BillingInvoice, BillingPayment, BillingSettings, InvoiceStatus } from './billing.entity';
import { BillingRunner } from './billing.runner';
import { BillingService } from './billing.service';
import { addDays, addMonths } from './days';

const code = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (x) => x);
  if (!(e instanceof HttpException)) throw e ?? new Error('should have been refused');
  return (e.getResponse() as { code: string }).code;
};

describe('Billing', () => {
  jest.setTimeout(60_000);
  let db: DataSource, billing: BillingService, runner: BillingRunner, today: string, finance: AuthUser;
  const mails: { to: string; subject: string; html: string }[] = [];
  const again: object[] = [];
  let mailWorks = true;
  const base = { name: 'Atlas', prefix: 'INV', currency: 'NGN', timezone: 'Africa/Lagos', taxRate: 0, daysToPay: 7, trialDays: 14, emailInvoices: true, remindBefore: 2, remindEvery: 7, suspendAfter: null } as BillingSettingsDto;

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    db = await openTestDb('atlas_test_billing', [BillingSettings, BillingAccount, BillingInvoice, BillingPayment, Tenant, User, OrganisationSettings, TenantSetup, Plan, SectorPack, PlatformAdmin, TenantSequence, AuditLog]);
    const audit = new AuditService(db.getRepository(AuditLog));
    const config = { get: (k: string) => ({ NODE_ENV: 'test', WEB_APP_URL: 'http://web' } as Record<string, string>)[k] } as never;
    const mail = { email: async (_: string, to: string, subject: string, html: string) => (mailWorks && mails.push({ to, subject, html }), { sent: mailWorks }) } as never;
    billing = new BillingService(db, new SequencesService(db), mail, audit, config);
    runner = new BillingRunner(db, billing, audit, { add: async (_: string, payload: object) => void again.push(payload) } as any);
    const admin = await db.getRepository(PlatformAdmin).save({ email: 'funke@atlas.example.com', fullName: 'Funke Ade', passwordHash: 'x', roleIds: [], active: true } as Partial<PlatformAdmin> as PlatformAdmin);
    finance = { userId: admin.id, tenantId: '', email: admin.email, platform: true };
    today = await billing.today();
  });
  beforeEach(async () => {
    mails.length = 0;
    mailWorks = true;
    await billing.saveSettings(finance, base);
  });
  afterAll(() => db?.destroy());

  let count = 0;
  const business = async (price: number | null = 50000, change: Partial<Plan> = {}, limits = {}) => {
    const n = ++count;
    const t = await db.getRepository(Tenant).save({ name: `Business ${n}`, slug: `business-${n}`, country: 'NG' } as Tenant);
    const plan = price === null ? null : await db.getRepository(Plan).save({ name: `Growth ${n}`, price, ...change } as Plan);
    await db.getRepository(TenantSetup).save({ tenantId: t.id, planId: plan?.id ?? null, packIds: [], features: {}, limits });
    const owner = await db.getRepository(User).save({ tenantId: t.id, email: `ada${n}@business.example.com`, fullName: 'Ada Okafor', passwordHash: 'x', isOwner: true, status: UserStatus.ACTIVE } as User);
    return { id: t.id, plan, name: t.name, email: owner.email, ada: { userId: owner.id, tenantId: t.id, email: owner.email } as AuthUser };
  };
  const start = (id: string, change: Partial<AccountDto> = {}) => billing.saveAccount(finance, id, { nextInvoiceOn: today, extras: [], neverSuspend: false, ...change });
  const of = (tenantId: string, status?: ListInvoicesQuery['status']) => billing.list({ tenantId, status, page: 1, limit: 50 });
  const byHand = async (tenantId: string, amount = 10000, dueOn = addDays(today, 7)) => billing.create(finance, { tenantId, lines: [{ text: 'Training', amount }], dueOn });
  const late = async (id: string, days: number) => db.getRepository(BillingInvoice).update(id, { dueOn: addDays(today, -days), issuedOn: addDays(today, -days - 7) });
  const status = async (id: string) => (await db.getRepository(Tenant).findOneByOrFail({ id })).status;

  describe('invoices that make themselves', () => {
    it('charges for a feature, theme or 3D pack on top of the plan, and stops once the plan gives it', async () => {
      const addOns = { 'theme:tower': 5000, 'scene:night': 3000, 'feature:reports': 2000, 'theme:clean': 0 };
      const b = await business(0, { themes: ['glass'], scenePacks: ['city'], features: ['fleet'], addOns }, { extras: Object.keys(addOns), prices: { 'theme:tower': 4000 } });
      expect((await billing.accounts({ state: 'not_billed', q: b.name, page: 1, limit: 5 } as never)).total).toBe(1); // a free plan, but it has something to pay
      const next = async () => (await billing.account(b.id)).next;
      expect(await next()).toMatchObject({ total: 9000, lines: [{ text: 'Dashboard and reports', amount: 2000 }, { text: 'Night city 3D pack', amount: 3000 }, { text: 'Control Tower theme', amount: 4000 }] });
      const monthly = async () => ((await billing.summary()).money.find((m) => m.currency === 'NGN') as { monthly?: number } | undefined)?.monthly ?? 0;
      const before = await monthly();
      await start(b.id);
      expect((await monthly()) - before).toBe(9000);
      await runner.run();
      expect((await of(b.id)).data[0]).toMatchObject({ total: 9000 });
      await db.getRepository(Plan).update(b.plan!.id, { themes: null as never });
      expect((await next()).total).toBe(5000);
      await db.getRepository(TenantSetup).update(b.id, { limits: { extras: Object.keys(addOns), scenePacks: null } });
      expect((await next()).total).toBe(2000);
      const pack = await db.getRepository(SectorPack).save({ name: `Pack ${b.name}`, features: ['reports'] } as SectorPack);
      await db.getRepository(TenantSetup).update(b.id, { packIds: [pack.id] });
      expect((await next()).total).toBe(2000); // in its pack, but its plan holds it back
      await db.getRepository(Plan).update(b.plan!.id, { features: ['fleet', 'reports'] });
      expect((await next()).total).toBe(0);
      // A pack it asked for later: paid for as long as it has it.
      const extra = await db.getRepository(SectorPack).save({ name: `Extra ${b.name}`, key: 'logistics', features: [] } as unknown as SectorPack);
      await db.getRepository(TenantSetup).update(b.id, { limits: { extras: ['pack:logistics'], prices: { 'pack:logistics': 700 } } });
      expect((await next()).total).toBe(0);
      await db.getRepository(TenantSetup).update(b.id, { packIds: [extra.id] });
      expect((await next())).toMatchObject({ total: 700 });
    });

    it('charges the plan, extras and tax, moves the date on, and emails the owner once', async () => {
      const b = await business();
      await billing.saveSettings(finance, { ...base, taxRate: 7.5, bankName: 'Lagoon Bank', accountNumber: '0123456789' });
      await start(b.id, { extras: [{ text: 'Extra branch', amount: 10000 }, { text: 'Discount', amount: -5000 }] });
      expect(await runner.run()).toMatchObject({ made: 1, sent: 1 });
      const { data } = await of(b.id);
      expect(data).toHaveLength(1);
      const i = await billing.get(data[0].id);
      expect(i).toMatchObject({ subtotal: 55000, tax: 4125, total: 59125, paid: 0, status: 'open', overdue: false, issuedOn: today, dueOn: addDays(today, 7), periodFrom: today, periodTo: addDays(addMonths(today, 1), -1), createdBy: null });
      expect(i.lines[0]).toEqual({ text: `${b.plan!.name} plan`, amount: 50000 });
      expect(mails).toHaveLength(1);
      expect(mails[0]).toMatchObject({ to: b.email });
      expect(mails[0].html).toContain('0123456789');
      expect((await billing.account(b.id)).nextInvoiceOn).toBe(addMonths(today, 1));
      expect(await runner.run()).toEqual({ made: 0, sent: 0, lockedOut: 0 });
    });

    it('makes only one with several servers running at once, and numbers never repeat', async () => {
      const all = await Promise.all([business(), business(), business()]);
      for (const b of all) await start(b.id);
      const runs = await Promise.all([runner.run(), runner.run(), runner.run()]);
      expect(runs.reduce((s, r) => s + r.made, 0)).toBe(3);
      expect(mails).toHaveLength(3);
      const numbers = (await db.getRepository(BillingInvoice).find()).map((i) => i.number);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    it('uses the business’s own price and yearly plans, and skips one that costs nothing', async () => {
      const own = await business(50000, {}, { price: 30000 });
      const yearly = await business(600000, { period: 'yearly' });
      const free = await business(0);
      for (const b of [own, yearly, free]) await start(b.id);
      await runner.run();
      expect((await of(own.id)).data[0].total).toBe(30000);
      expect((await billing.account(yearly.id)).nextInvoiceOn).toBe(addMonths(today, 12));
      expect((await of(free.id)).total).toBe(0);
      expect((await billing.account(free.id)).nextInvoiceOn).toBe(addMonths(today, 1));
    });

    it('catches up after a stop, and an old invoice keeps its price when the plan changes', async () => {
      const b = await business();
      await start(b.id);
      await runner.run();
      await db.getRepository(Plan).update(b.plan!.id, { price: 80000 });
      const later = addMonths(today, 2);
      await runner.run(later);
      expect((await db.getRepository(BillingInvoice).find({ where: { tenantId: b.id }, order: { issuedOn: 'ASC' } })).map((i) => i.total)).toEqual([50000, 80000, 80000]);
    });

    it('waits while the business is locked out', async () => {
      const b = await business();
      await start(b.id);
      await db.getRepository(Tenant).update(b.id, { status: TenantStatus.SUSPENDED });
      await runner.run();
      expect((await of(b.id)).total).toBe(0);
      expect((await billing.account(b.id)).nextInvoiceOn).toBe(addDays(today, 1));
    });

    it('one business that fails does not stop the rest', async () => {
      const [bad, good] = [await business(), await business()];
      await start(bad.id);
      await start(good.id);
      await db.getRepository(BillingInvoice).insert({ tenantId: bad.id, number: `X-${count}`, billTo: 'x', currency: 'NGN', lines: [], subtotal: 1, tax: 0, total: 1, issuedOn: today, dueOn: today, periodFrom: today });
      expect((await runner.run()).made).toBe(1);
      expect((await of(good.id)).total).toBe(1);
    });

    it('refuses a first date in the past', async () => {
      const b = await business();
      expect(await code(start(b.id, { nextInvoiceOn: addDays(today, -1) }))).toBe('DATE_IN_PAST');
      expect(await code(start('5f0c1f7e-0000-4000-8000-000000000000'))).toBe('TENANT_NOT_FOUND');
    });
  });

  describe('payments', () => {
    it('part, then the rest; too much and future dates are refused', async () => {
      const b = await business();
      const { id } = await byHand(b.id);
      const pay = (amount: number, paidOn = today) => billing.pay(finance, id, { amount, paidOn, method: 'transfer', reference: 'TRF/1' });
      expect(await code(pay(10000.01))).toBe('PAYMENT_TOO_BIG');
      expect(await code(pay(100, addDays(today, 1)))).toBe('DATE_IN_FUTURE');
      expect(await pay(4000.5)).toMatchObject({ paid: 4000.5, status: 'open' });
      expect(await pay(5999.5)).toMatchObject({ paid: 10000, status: 'paid' });
      expect(await code(pay(1))).toBe('INVOICE_NOT_OPEN');
    });

    it('two people recording the same money: only one gets through', async () => {
      const b = await business();
      const { id } = await byHand(b.id);
      const both = await Promise.allSettled([1, 2].map(() => billing.pay(finance, id, { amount: 10000, paidOn: today, method: 'transfer' })));
      expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect((await billing.get(id)).paid).toBe(10000);
    });

    it('a mistake is reversed once and stays on record', async () => {
      const b = await business();
      const { id } = await byHand(b.id);
      const done = await billing.pay(finance, id, { amount: 10000, paidOn: today, method: 'cash' });
      const back = await billing.reverse(finance, done.payments[0].id, 'Wrong business');
      expect(back).toMatchObject({ paid: 0, status: 'open' });
      expect(back.payments[0]).toMatchObject({ reverseReason: 'Wrong business', reversedBy: 'Funke Ade' });
      expect(await code(billing.reverse(finance, done.payments[0].id, 'Again'))).toBe('ALREADY_REVERSED');
      expect((await billing.get(id, b.id)).payments).toHaveLength(0); // the business sees only what stands
    });

    it('the business says it paid: Atlas finds it first, and recording it clears the notice', async () => {
      const b = await business();
      const other = await business();
      const { id } = await byHand(b.id);
      expect(await code(billing.notice(other.ada, id, { amount: 10000, paidOn: today }))).toBe('INVOICE_NOT_FOUND');
      expect(await billing.notice(b.ada, id, { amount: 10000, paidOn: today, reference: 'GTB-77' })).toMatchObject({ noticeBy: 'Ada Okafor', status: 'open', paid: 0 });
      expect((await billing.summary()).told[0]).toMatchObject({ id, tenant: b.name, amount: 10000 });
      expect((await billing.list({ status: 'notice', page: 1, limit: 5 })).data[0].id).toBe(id);
      expect(await billing.clearNotice(finance, id)).toMatchObject({ notice: null });
      await billing.notice(b.ada, id, { amount: 10000, paidOn: today });
      expect(await billing.pay(finance, id, { amount: 10000, paidOn: today, method: 'transfer' })).toMatchObject({ notice: null, status: 'paid' });
    });
  });

  describe('changing and cancelling', () => {
    it('only while nothing was paid; more time is always allowed', async () => {
      const b = await business();
      const { id } = await byHand(b.id);
      expect(await billing.change(finance, id, { lines: [{ text: 'Training, two days', amount: 20000 }], dueOn: addDays(today, 3), note: 'As agreed' })).toMatchObject({ total: 20000, note: 'As agreed' });
      await billing.pay(finance, id, { amount: 5000, paidOn: today, method: 'transfer' });
      expect(await code(billing.change(finance, id, { lines: [{ text: 'Less', amount: 1 }], dueOn: today }))).toBe('INVOICE_HAS_PAYMENTS');
      expect(await billing.change(finance, id, { lines: [{ text: 'Training, two days', amount: 20000 }], dueOn: addDays(today, 30) })).toMatchObject({ dueOn: addDays(today, 30), paid: 5000 });
      expect(await code(billing.void(finance, id, 'No longer needed'))).toBe('INVOICE_HAS_PAYMENTS');
      expect(await code(billing.create(finance, { tenantId: b.id, lines: [{ text: 'Discount', amount: -5 }], dueOn: today }))).toBe('NOTHING_TO_BILL');
      expect(await code(byHand(b.id, 100, addDays(today, -1)))).toBe('DUE_BEFORE_ISSUE');
    });

    it('sending says when it could not go', async () => {
      const b = await business();
      const { id } = await byHand(b.id);
      expect(mails).toHaveLength(0);
      expect(await billing.sendNow(finance, id)).toEqual({ message: `Sent to ${b.email}.` });
      mailWorks = false;
      expect(await code(billing.sendNow(finance, id))).toBe('NOT_SENT');
      await db.getRepository(User).delete({ tenantId: b.id });
      expect(await code(billing.sendNow(finance, id))).toBe('NO_EMAIL');
    });
  });

  describe('late bills', () => {
    it('a reminder that could not go is asked for again, and dropped once it is paid', async () => {
      const b = await business();
      const { id } = await byHand(b.id);
      await late(id, 1);
      mailWorks = false;
      again.length = 0;
      await runner.run(today);
      expect(again).toContainEqual({ id, kind: 'overdue' });
      await expect(billing.emailAgain(id, 'overdue')).rejects.toThrow("didn't go");
      mailWorks = true;
      await billing.emailAgain(id, 'overdue');
      expect(mails).toHaveLength(1);
      await db.getRepository(BillingInvoice).update(id, { status: InvoiceStatus.PAID });
      await billing.emailAgain(id, 'overdue');
      expect(mails).toHaveLength(1);
    });

    it('reminds the billing address, but not a business that says it paid', async () => {
      const b = await business();
      await start(b.id, { nextInvoiceOn: null, email: 'accounts@business.example.com' });
      const { id } = await byHand(b.id);
      await late(id, 1);
      await runner.run();
      expect(mails.filter((m) => m.to === 'accounts@business.example.com').map((m) => m.subject)).toEqual([expect.stringContaining('past its due date')]);
      expect((await billing.waiting(b.id))[0]).toMatchObject({ id, overdue: true, left: 10000 });
      await billing.notice(b.ada, id, { amount: 10000, paidOn: today });
      expect(await billing.waiting(b.id)).toEqual([]);
    });

    it('never locks anyone out unless the settings say so', async () => {
      const b = await business();
      await late((await byHand(b.id)).id, 200);
      expect((await runner.run()).lockedOut).toBe(0);
      expect(await status(b.id)).toBe('active');
    });

    it('locks out after the extra days, once, and lets back in when it is all paid', async () => {
      const [b, safe, told] = [await business(), await business(), await business()];
      await start(safe.id, { nextInvoiceOn: null, neverSuspend: true });
      const bills = [await byHand(b.id), await byHand(b.id)];
      for (const i of bills) await late(i.id, 6);
      await late((await byHand(safe.id)).id, 6);
      const claim = await byHand(told.id);
      await late(claim.id, 6);
      await billing.notice(told.ada, claim.id, { amount: 10000, paidOn: today });
      await billing.saveSettings(finance, { ...base, suspendAfter: 6 });
      await runner.run();
      expect(await status(b.id)).toBe('active'); // the sixth day is still theirs
      await billing.saveSettings(finance, { ...base, suspendAfter: 5 });
      await runner.run();
      expect(await Promise.all([b, safe, told].map((x) => status(x.id)))).toEqual(['suspended', 'active', 'active']);

      const pay = (i: { id: string }) => billing.pay(finance, i.id, { amount: 10000, paidOn: today, method: 'transfer' });
      await pay(bills[0]);
      expect(await status(b.id)).toBe('suspended');
      await pay(bills[1]);
      expect(await status(b.id)).toBe('active');
    });

    it('letting back in by hand holds, and a lock put on by a person is not lifted by a payment', async () => {
      const b = await business();
      const i = await byHand(b.id);
      await late(i.id, 30);
      await billing.saveSettings(finance, { ...base, suspendAfter: 5 });
      await runner.run();
      expect(await status(b.id)).toBe('suspended');
      await db.getRepository(Tenant).update(b.id, { status: TenantStatus.ACTIVE, suspendedAt: null });
      await runner.run();
      expect(await status(b.id)).toBe('active');
      await db.getRepository(Tenant).update(b.id, { status: TenantStatus.SUSPENDED, suspendedAt: new Date(Date.now() + 1000), suspendedReason: 'Fraud' });
      await billing.pay(finance, i.id, { amount: 10000, paidOn: today, method: 'transfer' });
      expect(await status(b.id)).toBe('suspended');
    });

    it('more time lets a locked-out business back in', async () => {
      const b = await business();
      const i = await byHand(b.id);
      await late(i.id, 30);
      await billing.saveSettings(finance, { ...base, suspendAfter: 5 });
      await runner.run();
      await billing.change(finance, i.id, { lines: [{ text: 'Training', amount: 10000 }], dueOn: addDays(today, 5) });
      expect(await status(b.id)).toBe('active');
    });
  });

  it('keeps currencies apart, and finds businesses that should be billed but are not', async () => {
    const usd = await business(100, { currency: 'USD' });
    const never = await business(70000);
    await start(usd.id);
    await runner.run();
    const s = await billing.summary();
    expect(s.money[0].currency).toBe('NGN');
    expect(s.money.find((m) => m.currency === 'USD')).toMatchObject({ monthly: 100, owed: 100, late: 0, received: 0 });
    expect(s.months.filter((m: { currency: string }) => m.currency === 'USD')).toHaveLength(6);
    expect((await billing.accounts({ state: 'not_billed', q: never.name, page: 1, limit: 5 })).data[0]).toMatchObject({ tenantId: never.id, price: 70000 });
    expect((await billing.account(never.id)).suggestedOn).toBe(addDays(today, 14));
    const mine = await billing.mine(usd.id);
    expect(mine).toMatchObject({ price: 100, owing: [{ currency: 'USD', amount: 100 }], next: { on: addMonths(today, 1), total: 100 } });
    expect(await code(billing.get((await of(usd.id)).data[0].id, never.id))).toBe('INVOICE_NOT_FOUND');
  });
});
