/** What riders earn, closing the day and the evening summary, against a real Postgres database (atlas_test_rider_pay). */
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { TenantSequence } from '../../common/sequences/sequence.entity';
import { SequencesService } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { User } from '../auth/entities/user.entity';
import { addDays, todayIn } from '../billing/days';
import { Branch } from '../branches/entities/branch.entity';
import { CASH_ENTITIES } from '../cash/cash.entity';
import { collectAtDoor } from '../cash/collect';
import { openOf, ridersOf } from '../day/close';
import { DayController } from '../day/day.controller';
import { CloseDayService } from '../day/close-day.service';
import { EveningService } from '../day/evening.service';
import { Driver } from '../drivers/entities/driver.entity';
import { SalesInvoice, SalesInvoiceLine } from '../invoices/invoice.entity';
import { Partner } from '../partners/entities/partner.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { ROAD_ENTITIES } from '../road/road.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { FailedVisit, Shipment } from '../shipments/shipment.entity';
import { earn } from './earn';
import { RIDER_PAY_ENTITIES } from './rider-pay.entity';
import { checkRate } from './rider-pay.errors';
import { RiderPayService } from './rider-pay.service';

jest.setTimeout(60_000);
const T = randomUUID(), OTHER = randomUUID(), today = todayIn('Africa/Lagos');
const code = (c: string) => ({ response: { code: c } });
const P: any = { page: 1, limit: 20 };

describe('Rider pay and closing the day (real database)', () => {
  let db: DataSource, pay: RiderPayService, amaka: any, IKEJA: string, LEKKI: string, musa: string, emeka: string, tolu: string, n = 0;
  const told: any[] = [], repo = (e: any) => db.getRepository<any>(e);
  const usual = (riderPay: string, riderPayValue: number) => repo(OrganisationSettings).update({ tenantId: T }, { settings: { riderPay, riderPayValue } as any });

  beforeAll(async () => {
    db = await openTestDb('atlas_test_rider_pay', [...RIDER_PAY_ENTITIES, ...CASH_ENTITIES, ...ROAD_ENTITIES, SalesInvoice, SalesInvoiceLine, Shipment, FailedVisit, Driver, Partner, Branch, OrganisationSettings, TenantSequence, User, Role, RoleAssignment, PlatformAdmin]);
    for (const tenantId of [T, OTHER]) await repo(OrganisationSettings).save({ tenantId, tradingName: 'Horizon Dispatch', country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', settings: {} });
    [IKEJA, LEKKI] = (await repo(Branch).save([{ tenantId: T, code: 'IKJ', name: 'Ikeja', status: 'active' }, { tenantId: T, code: 'LEK', name: 'Lekki', status: 'active' }])).map((b: any) => b.id);
    const d = async (fullName: string) => (await repo(Driver).save({ tenantId: T, branchId: IKEJA, code: `D${++n}`, fullName, phone: '0803', licenceNumber: `L${n}`, licenceExpiresAt: '2032-01-01', employmentType: 'employee' })).id;
    musa = await d('Musa Bello'); emeka = await d('Emeka Obi'); tolu = (await repo(Partner).save({ tenantId: T, code: 'C1', name: 'Mama Tolu Cakes', status: 'active' })).id;
    pay = new RiderPayService(db, new SequencesService(db), { tell: async (_t: string, ids: string[], what: any) => void told.push({ ids, ...what }) } as any, { record: async () => undefined } as any);
    const own = await repo(User).save({ tenantId: T, fullName: 'Amaka Eze', email: 'amaka@example.com', passwordHash: 'x', status: 'active' });
    const role = await repo(Role).save({ tenantId: T, name: 'Owner', isSystem: true, permissions: [] });
    await repo(RoleAssignment).save({ tenantId: T, userId: own.id, roleId: role.id, scopeType: 'tenant', branchIds: [] });
    amaka = { userId: own.id, tenantId: T, email: 'amaka@example.com' };
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => { await db.query('TRUNCATE rider_rates, rider_earnings, rider_payments, cash_collections, cash_handovers, shipments, failed_visits'); told.length = 0; await usual('fixed', 1000); });

  const make = (more: object = {}) => repo(Shipment).save({ tenantId: T, number: `SHP-${++n}`, branchId: IKEJA, customerPartnerId: tolu, driverId: musa, receiverName: 'Ada Obi', destinationAddress: { line1: '4 Allen Avenue' }, status: 'dispatched', charge: 3000, feeFrom: 'client', ...more });
  /** What Shipments does in one transaction. */
  const bring = async (more: any = {}, paid?: any, tenantId = T) => {
    const s = await make({ tenantId, status: 'delivered', deliveredAt: new Date(), ...more });
    await db.transaction(async (m) => { await collectAtDoor(m, s, paid, null); await earn(m, s); });
    return s;
  };

  it('knows what makes sense', () => {
    expect(() => checkRate('fixed', 0)).toThrow(); expect(() => checkRate('percent', 101)).toThrow();
    checkRate('none', 0); checkRate('percent', 30);
  });

  it('pays so much for each, a percentage, or nothing, and one rider another way', async () => {
    await bring();
    await usual('percent', 30); await bring();
    await usual('none', 0); await bring();
    await bring({ driverId: null, truckDriver: 'Sani' });
    expect(await pay.one(T, musa, 'all')).toMatchObject({ owed: 1900, rate: { how: 'none', own: false } }); // the older ones keep their way
    expect(await pay.setRate(amaka, musa, { how: 'fixed', value: 1500 }, 'all')).toMatchObject({ rate: { how: 'fixed', value: 1500, own: true, business: { how: 'none' } } });
    await bring(); await bring({ driverId: emeka });
    expect((await pay.owed(T, P, 'all')).data).toMatchObject([{ who: 'Musa Bello', owed: 3400, deliveries: 3 }]);
    await pay.setRate(amaka, musa, { how: 'usual' }, 'all'); await usual('fixed', 700); await bring();
    expect((await pay.one(T, musa, 'all')).owed).toBe(4100);
    await expect(pay.setRate(amaka, musa, { how: 'percent', value: 120 }, 'all')).rejects.toMatchObject(code('RIDER_PAY_PERCENT'));
    expect((await pay.owed(OTHER, P, 'all')).data).toEqual([]);
    await expect(pay.one(OTHER, musa, 'all')).rejects.toMatchObject(code('RIDER_NOT_FOUND'));
  });

  it('follows the price until it is paid, and waits for one that is missing', async () => {
    await usual('percent', 33.33);
    const s = await bring({ charge: 1000 }), later = await bring({ charge: null });
    expect(await pay.one(T, musa, 'all')).toMatchObject({ owed: 333.3, unpriced: 1 });
    await repo(Shipment).update(s.id, { charge: 2000 });
    const paid = await pay.pay(amaka, { driverId: musa, amount: 666.6, method: 'cash', paidOn: today } as any, 'all');
    expect(paid).toMatchObject({ number: 'RPY-00001', who: 'Musa Bello', amount: 666.6, deliveries: [{ number: s.number, amount: 666.6 }] });
    await repo(Shipment).update(s.id, { charge: 9000 }); // paid is paid
    await repo(Shipment).update(later.id, { charge: 300 });
    expect((await pay.one(T, musa, 'all')).owed).toBe(99.99);
  });

  it('is paid once, and what is taken back is owed again', async () => {
    await bring(); await bring();
    const dto: any = { driverId: musa, amount: 2000, method: 'transfer', paidOn: today, reference: 'GTB-1' };
    await expect(pay.pay(amaka, { ...dto, amount: 1000 }, 'all')).rejects.toMatchObject(code('RIDER_PAY_CHANGED'));
    await expect(pay.pay(amaka, { ...dto, paidOn: addDays(today, 1) }, 'all')).rejects.toMatchObject(code('RIDER_PAY_FUTURE'));
    const both = await Promise.allSettled([pay.pay(amaka, dto, 'all'), pay.pay(amaka, dto, 'all')]);
    expect(both.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    await bring();
    await expect(pay.pay(amaka, { ...dto, amount: 1000 }, 'all')).rejects.toMatchObject(code('RIDER_PAY_SAME_REFERENCE'));
    const id = (await pay.payments(T, P, 'all')).data[0].id;
    expect(await pay.takeBack(amaka, id, 'Sent to the wrong account', 'all')).toMatchObject({ reversedBy: 'Amaka Eze', deliveryCount: 2 });
    await expect(pay.takeBack(amaka, id, 'Again', 'all')).rejects.toMatchObject(code('RIDER_PAY_REVERSED'));
    expect((await pay.one(T, musa, 'all')).owed).toBe(3000);
  });

  it('stays inside the branches somebody works in', async () => {
    await bring(); await bring({ branchId: LEKKI });
    expect((await pay.owed(T, P, [LEKKI])).data).toMatchObject([{ owed: 1000 }]);
    expect(await pay.pay(amaka, { driverId: musa, branchId: LEKKI, amount: 1000, method: 'cash', paidOn: today } as any, 'all')).toMatchObject({ deliveryCount: 1 });
    await expect(pay.one(T, musa, [LEKKI])).rejects.toMatchObject(code('RIDER_NOT_FOUND')); // Musa belongs to Ikeja
    expect((await ridersOf(db, T, { scope: [LEKKI] }))).toMatchObject([{ who: 'Musa Bello', delivered: 1, earned: 1000, owed: 0 }]);
  });

  it('shows what every rider still has at the end of the day, and what waits for the office', async () => {
    await bring({ feeFrom: 'receiver', collectGoods: 20000 }, { amount: 23000, method: 'cash' });
    await bring({ feeFrom: 'receiver' }, { amount: 3000, method: 'transfer' });
    await bring({ driverId: emeka }); await bring({ driverId: emeka, charge: null });
    await bring({ driverId: null, truckDriver: 'Sani', feeFrom: 'receiver' }, { amount: 3000, method: 'cash' });
    await make(); const back = await make({ status: 'delivery_failed' }); await make({ status: 'draft', driverId: null, expectedDeliveryTo: today });
    await repo(FailedVisit).save({ tenantId: T, shipmentId: back.id, driverId: musa, reason: 'Not at home' });
    await bring({ driverId: emeka, deliveredAt: new Date(Date.now() - 2 * 86_400_000) });
    const riders = await ridersOf(db, T);
    expect(riders).toMatchObject([
      { who: 'Musa Bello', delivered: 2, failedToday: 1, road: 1, back: 1, cash: 23000, transfers: 3000, earned: 2000, owed: 2000 },
      { who: 'Sani', driverId: null, delivered: 1, cash: 3000, earned: 0 },
      { who: 'Emeka Obi', delivered: 2, cash: 0, road: 0, earned: 2000, owed: 3000 },
    ]);
    expect(await openOf(db, T)).toMatchObject({ transfers: 1, transferSum: 3000, clients: 0, riders: 2, riderSum: 5000, bills: 2, billSum: 6000, unpriced: 1, failed: 1, waiting: 1, collected: 29000, delivered: 5 });
    expect(await ridersOf(db, OTHER)).toEqual([]);

    const controller = (rights: [string, any][]) => new DayController(new CloseDayService(db, { getAccess: async () => new Map(rights), requireScope: async () => 'all' } as any)).close(amaka, {});
    expect((await controller([['cash.view', 'all']])).riders[0]).toMatchObject({ cash: 23000, earned: null, owed: null });
    expect((await controller([['cash.view', 'all'], ['cash.payout', [IKEJA]]])).open).toMatchObject({ riderSum: null, billSum: null, transfers: 1 });
    expect((await controller([['cash.view', 'all'], ['cash.payout', 'all'], ['invoices.view', 'all']]))).toMatchObject({ open: { riderSum: 5000, billSum: 6000 }, unpriced: [{ client: 'Mama Tolu Cakes' }] });

    const lines = (await new EveningService(db, null as any, null as any, null as any).lines(T)).map((l) => l.text.replace(/\u00a0/g, ' '));
    expect(lines).toEqual(expect.arrayContaining(['₦29,000 was collected at the door', '₦26,000 in cash is still with riders: Musa Bello ₦23,000, Sani ₦3,000', '1 transfer of ₦3,000 to look up in the bank', '₦5,000 is owed to 2 riders', '1 delivery has no price yet']));
    const evening = () => new EveningService(db, null as any, null as any, null as any).lines(T);
    const [{ id, number }] = await db.query(`SELECT id, number FROM shipments WHERE tenant_id = $1 AND driver_id = $2 AND status = 'delivered' LIMIT 1`, [T, musa]);
    await db.query(`INSERT INTO road_events (tenant_id, shipment_id, kind, note, started_at) VALUES ($1, $2, 'no_code', 'Their phone is off', now())`, [T, id]);
    await db.query(`UPDATE organisation_settings SET settings = settings || '{"closeDay":false}' WHERE tenant_id = $1`, [T]);
    const said = await evening();
    expect(said.find((l) => /instead of the code/.test(l.text))).toMatchObject({ text: `1 delivery closed with a photo instead of the code: ${number} by Musa`, href: '/command-center' });
    expect(said.some((l) => l.href === '/today/close')).toBe(false); // that page is off
    expect(await new EveningService(db, null as any, null as any, null as any).lines(OTHER)).toEqual([]);
  });
});
