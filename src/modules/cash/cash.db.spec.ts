/** Money collected at the door, from the delivery to the client, against a real Postgres database (atlas_test_cash). */
import { SalesInvoice, SalesInvoiceLine } from '../invoices/invoice.entity';
import { randomUUID } from 'crypto';
import { KnownPlace } from '../shipments/known-place.entity';
import { DataSource } from 'typeorm';
import { TenantSequence } from '../../common/sequences/sequence.entity';
import { SequencesService } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { User } from '../auth/entities/user.entity';
import { todayIn } from '../billing/days';
import { RIDER_PAY_ENTITIES } from '../rider-pay/rider-pay.entity';
import { Branch } from '../branches/entities/branch.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { Partner } from '../partners/entities/partner.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { ROAD_ENTITIES } from '../road/road.entity';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { CASH_ENTITIES } from './cash.entity';
import { CashService } from './cash.service';
import { share, toCollect } from './collect';

jest.setTimeout(60_000);
const T = randomUUID(), OTHER = randomUUID();
const code = (c: string) => ({ response: { code: c } });
const today = todayIn('Africa/Lagos');
const PERMS = ['cash.view', 'cash.receive', 'cash.confirm', 'cash.payout', 'money.correct'];

it('works out what is collected and whose it is', () => {
  const t = (feeFrom: any, charge: number | null = 3000, collectGoods: number | null = 20000) => toCollect({ feeFrom, charge, collectGoods });
  expect([t('receiver'), t('goods'), t('client'), t('paid'), t('receiver', 3000, null), t(null, null, null)]).toEqual([23000, 20000, 20000, 20000, 3000, 0]);
  expect(share('receiver', 3000, 23000)).toEqual({ feeKept: 3000, forClient: 20000 });
  expect(share('goods', 3000, 20000)).toEqual({ feeKept: 3000, forClient: 17000 });
  expect(share('client', 3000, 20000)).toEqual({ feeKept: 0, forClient: 20000 });
  expect(share('receiver', 3000, 2000)).toEqual({ feeKept: 2000, forClient: 0 });
  expect(share('receiver', 0.1, 0.3)).toEqual({ feeKept: 0.1, forClient: 0.2 });
});

describe('Cash on delivery (real database)', () => {
  let db: DataSource, cash: CashService, shipments: ShipmentsService, amaka: any, bisi: any, kemi: any, IKEJA: string, LEKKI: string, musa: string, emeka: string, bike: string, van: string, tolu: string, shop: string, n = 0;
  const told: any[] = [], held = new Map<string, Map<string, any>>();
  const repo = (e: any) => db.getRepository<any>(e);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_cash', [KnownPlace, ...RIDER_PAY_ENTITIES, SalesInvoice, SalesInvoiceLine, ...CASH_ENTITIES, ...ROAD_ENTITIES, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason, Driver, Vehicle, Partner, Branch, OrganisationSettings, TenantSequence, User, Role, RoleAssignment, PlatformAdmin]);
    for (const tenantId of [T, OTHER]) await repo(OrganisationSettings).save({ tenantId, tradingName: 'Horizon Dispatch', country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', settings: { approvals: 'all' } as any });
    [IKEJA, LEKKI] = (await repo(Branch).save([{ tenantId: T, code: 'IKJ', name: 'Ikeja', status: 'active' }, { tenantId: T, code: 'LEK', name: 'Lekki', status: 'active' }])).map((b: any) => b.id);
    const d = async (fullName: string) => (await repo(Driver).save({ tenantId: T, branchId: IKEJA, code: `D${++n}`, fullName, phone: '0803', licenceNumber: `L${n}`, licenceExpiresAt: '2032-01-01', employmentType: 'employee' })).id;
    const v = async (registrationNumber: string) => (await repo(Vehicle).save({ tenantId: T, branchId: IKEJA, code: `V${++n}`, registrationNumber, type: 'motorbike', ownership: 'owned' })).id;
    const c = async (name: string) => (await repo(Partner).save({ tenantId: T, code: `C${++n}`, name, status: 'active' })).id;
    musa = await d('Musa Bello'); emeka = await d('Emeka Obi'); bike = await v('KJA-1'); van = await v('KJA-2'); tolu = await c('Mama Tolu Cakes'); shop = await c('Ade Shoes');
    const audit: any = { record: async () => undefined }, sequences = new SequencesService(db);
    const crew: any = { get: async (_t: string, id: string) => ({ id, fullName: 'x', registrationNumber: 'x' }), assertAssignable: async () => undefined, markOnTrip: async () => undefined, markAvailable: async () => undefined };
    shipments = new ShipmentsService(db, repo(Shipment), repo(ShipmentLine), repo(ShipmentEvent), repo(ShipmentReason), crew, crew,
      { assertFields: async () => {}, getOperational: async () => ({ proofOfDeliveryRequired: false }), getOrganisation: async () => ({ country: 'NG' }) } as any, sequences, audit, ...([] as unknown as [any]));
    // Two at one door would be a different story; here only money matters.
    Object.assign(shipments, { assertFree: async () => undefined, freeCrew: async () => undefined, tellFollower: async () => undefined });
    cash = new CashService(db, { getAccess: async (_t: string, u: string) => held.get(u) } as any, sequences, { tell: async (_t: string, ids: string[], what: any) => void told.push({ ids, ...what }) } as any, audit);
    const person = async (fullName: string, isSystem: boolean, permissions: string[]) => {
      const id = (await repo(User).save({ tenantId: T, fullName, email: `c${++n}@example.com`, passwordHash: 'x', status: 'active' })).id;
      const role = await repo(Role).save({ tenantId: T, name: fullName, isSystem, permissions });
      await repo(RoleAssignment).save({ tenantId: T, userId: id, roleId: role.id, scopeType: 'tenant', branchIds: [] });
      held.set(id, new Map((isSystem ? PERMS : permissions).map((k) => [k, 'all'])));
      return { userId: id, tenantId: T, email: 'x@example.com' };
    };
    amaka = await person('Amaka Eze', true, []); bisi = await person('Bisi Ola', false, ['cash.view', 'cash.receive', 'cash.confirm']); kemi = await person('Kemi Ade', false, ['cash.view', 'cash.confirm', 'cash.payout']);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    await db.query('TRUNCATE cash_collections, cash_handovers, cash_payouts, shipments, shipment_lines, shipment_events');
    await db.query(`UPDATE users SET status = 'active'`);
    told.length = 0;
  });

  /** A cake of 20,000 for Mama Tolu, and 3,000 for bringing it, on top. */
  const make = (more: object = {}) => shipments.createDirect(bisi, { branchId: IKEJA, customerId: tolu, receiverName: 'Ada Obi', address: { line1: '4 Allen Avenue' }, items: [{ description: 'Cake', quantity: 1 }], driverId: musa, vehicleId: bike, charge: 3000, feeFrom: 'receiver', collectGoods: 20000, ...more } as any);
  const bring = async (paid: any = { amount: 23000, method: 'cash' }, more: object = {}) => {
    const s = await make(more);
    await repo(Shipment).update({ id: s.id }, { status: 'dispatched' });
    await db.query('UPDATE shipment_lines SET quantity_loaded = quantity_planned');
    await shipments.deliver(bisi, s.id, { paid } as any);
    return (await cash.collections(T, { shipmentId: s.id, page: 1, limit: 5 } as any, 'all')).data[0] as any;
  };
  const give = (list: any[], counted: number, by = bisi, scope: any = 'all') => cash.giveIn(by, { driverId: musa, collections: list.map((c) => c.id), counted } as any, scope);
  const sums = (scope: any = 'all') => cash.summary(T, {}, scope);
  const P: any = { page: 1, limit: 20 };

  it('asks for sensible terms before anybody goes to the door', async () => {
    await expect(make({ customerId: undefined })).rejects.toMatchObject(code('CASH_NEEDS_CLIENT'));
    await expect(make({ feeFrom: 'goods', charge: 30000 })).rejects.toMatchObject(code('CASH_FEE_TOO_HIGH'));
    await expect(make({ feeFrom: 'goods', collectGoods: undefined })).rejects.toMatchObject(code('CASH_GOODS_NEEDED'));
    await expect(make({ charge: undefined })).rejects.toMatchObject(code('CASH_FEE_NEEDED'));
    expect(await make({ customerId: undefined, collectGoods: undefined })).toMatchObject({ charge: 3000, feeFrom: 'receiver', collectGoods: null });
    expect(await make({ feeFrom: 'client', collectGoods: undefined })).toMatchObject({ charge: 3000, feeFrom: 'client' });
  });

  it('leaves prices alone when somebody who can’t see them puts the address right', async () => {
    const s = await make();
    const again = { customerId: tolu, receiverName: 'Ada Obi', address: { line1: '5 Allen Avenue' }, items: [{ description: 'Cake', quantity: 1 }] } as any;
    expect(await shipments.updateDirect({ ...bisi, hidden: ['prices'] }, s.id, again)).toMatchObject({ charge: 3000, collectGoods: 20000, feeFrom: 'receiver', destinationAddress: { line1: '5 Allen Avenue' } });
    expect(await shipments.updateDirect(bisi, s.id, again)).toMatchObject({ charge: null, collectGoods: null, feeFrom: null });
  });

  it('is only delivered once somebody says what was paid', async () => {
    const s = await make();
    await repo(Shipment).update({ id: s.id }, { status: 'dispatched' });
    await db.query('UPDATE shipment_lines SET quantity_loaded = quantity_planned');
    const deliver = (paid?: any) => shipments.deliver(bisi, s.id, { paid } as any);
    await expect(deliver()).rejects.toMatchObject(code('CASH_PAID_REQUIRED'));
    await expect(deliver({ amount: 24000, method: 'cash' })).rejects.toMatchObject(code('CASH_TOO_MUCH'));
    await expect(deliver({ amount: 20000, method: 'cash', note: ' ' })).rejects.toMatchObject(code('CASH_WHY_LESS'));
    expect((await shipments.get(T, s.id)).status).toBe('dispatched');
    expect(await deliver({ amount: 20000, method: 'cash', note: 'She had no more' })).toMatchObject({ status: 'delivered' });
    expect((await cash.collections(T, { ...P, shipmentId: s.id }, 'all')).data).toMatchObject([{ expected: 23000, collected: 20000, feeKept: 3000, forClient: 17000, note: 'She had no more', who: 'Musa Bello', client: 'Mama Tolu Cakes', status: 'driver' }]);
  });

  it('one count is enough for an owner, or for small amounts that are all there', async () => {
    const rules = (s: object) => repo(OrganisationSettings).update({ tenantId: T }, { settings: s as any });
    try {
      await rules({ approvals: 'important', cashSecondCountFrom: 25000 });
      expect(await give([await bring()], 23000)).toMatchObject({ status: 'confirmed', confirmedBy: null, short: 0 });
      expect(await give([await bring()], 22000)).toMatchObject({ status: 'waiting' }); // something is missing
      await rules({ approvals: 'important', cashSecondCountFrom: 23000 });
      expect(await give([await bring()], 23000)).toMatchObject({ status: 'waiting' });
      await rules({ approvals: 'none' });
      const h = await give([await bring()], 22000);
      expect(h).toMatchObject({ status: 'confirmed', short: 1000 });
    } finally { await rules({ approvals: 'all' }); }
  });

  it('goes from the driver over two counts to the client', async () => {
    const a = await bring(), b = await bring({ amount: 10000, method: 'cash' }, { feeFrom: 'goods', collectGoods: 10000 });
    expect(await sums()).toMatchObject({ held: 33000, holders: 1, clients: 0, waiting: 0, short: 0 });
    expect((await cash.holders(T, P, 'all')).data).toMatchObject([{ who: 'Musa Bello', cash: 33000, deliveries: 2, short: 0 }]);
    const h = await give([a, b], 33000);
    expect(h).toMatchObject({ number: expect.stringMatching(/^CSH-/), status: 'waiting', expected: 33000, counted: 33000, you: { first: true, confirm: false, cancel: true } });
    expect(told).toMatchObject([{ ids: expect.arrayContaining([amaka.userId, kemi.userId]), detail: expect.not.stringMatching(/33/) }]);
    expect(told[0].ids).not.toContain(bisi.userId);
    // The second person learns no amount from anywhere in the answer.
    const seen = await cash.handover(kemi, h.id, 'all');
    expect(seen).toMatchObject({ expected: null, counted: null, you: { first: false, confirm: true, cancel: false } });
    expect(JSON.stringify(seen)).not.toMatch(/33000|23000|20000|10000|7000/);
    expect((await cash.handovers(kemi, P, 'all')).data[0]).toMatchObject({ expected: null, counted: null });
    expect((await cash.collections(T, { ...P, driverId: (await cash.handovers(kemi, P, 'all')).data[0].driverId } as any, 'all')).data.filter((c: any) => c.status === 'handing').every((c: any) => c.collected === null && c.expected === null && c.forClient === null)).toBe(true);
    await expect(cash.confirm(bisi, h.id, 33000, 'all')).rejects.toMatchObject(code('CASH_SECOND_PERSON'));
    expect((await cash.clients(T, P, 'all')).data).toMatchObject([{ client: 'Mama Tolu Cakes', ready: 0, coming: 27000 }]);
    expect(await cash.confirm(kemi, h.id, 33000, 'all')).toMatchObject({ status: 'confirmed', short: 0, counted: 33000, confirmedBy: 'Kemi Ade' });
    await expect(cash.confirm(kemi, h.id, 33000, 'all')).rejects.toMatchObject(code('CASH_NOT_WAITING'));
    expect(await sums()).toMatchObject({ held: 0, holders: 0, clients: 27000, clientCount: 1 });

    const pay = (amount: number, more: object = {}) => cash.pay(kemi, { customerPartnerId: tolu, amount, method: 'transfer', paidOn: today, reference: 'GTB-1', ...more } as any, 'all');
    await expect(pay(20000)).rejects.toMatchObject(code('CASH_PAYOUT_CHANGED'));
    const o = await pay(27000);
    expect(o).toMatchObject({ number: expect.stringMatching(/^CPO-/), amount: 27000, client: 'Mama Tolu Cakes', collections: [{ forClient: 20000 }, { forClient: 7000 }] });
    await expect(pay(27000)).rejects.toMatchObject(code('CASH_NOTHING_FOR_CLIENT'));
    expect(await cash.reverse(amaka, o.id, 'Wrong account', 'all')).toMatchObject({ reverseReason: 'Wrong account', collections: [{ payoutId: null }, { payoutId: null }] });
    await expect(cash.reverse(amaka, o.id, 'Again', 'all')).rejects.toMatchObject(code('PAYMENT_REVERSED'));
    expect((await pay(27000)).amount).toBe(27000);
    expect((await cash.payouts(T, P, 'all')).total).toBe(2);
  });

  it('asks both to count again when they differ, and tells the owners when it goes on', async () => {
    const h = await give([await bring()], 22000);
    for (const wrong of [23000, 21000, 23000]) await expect(cash.confirm(kemi, h.id, wrong, 'all')).rejects.toMatchObject({ response: { code: 'CASH_COUNTS_DIFFER', message: expect.not.stringMatching(/22,000/) } });
    expect(told.filter((x) => /coming out differently/.test(x.title))).toMatchObject([{ ids: [amaka.userId] }]);
    await expect(cash.cancel(kemi, h.id, 'all')).rejects.toMatchObject(code('CASH_HANDOVER_NOT_FOUND'));
    expect(await cash.cancel(bisi, h.id, 'all')).toMatchObject({ status: 'cancelled' });
    expect(await sums()).toMatchObject({ held: 23000, waiting: 0 });
  });

  it('keeps what is missing on the driver until it is brought or let off, and the client gets all of theirs', async () => {
    const h = await give([await bring()], 21000);
    expect(await cash.confirm(kemi, h.id, 21000, 'all')).toMatchObject({ short: 2000, you: { paid: false, letOff: false } });
    expect(told.at(-1)).toMatchObject({ ids: [amaka.userId], title: expect.stringMatching(/2,000 is missing/) });
    expect(await sums()).toMatchObject({ short: 2000, shortCount: 1, clients: 20000 });
    expect((await cash.holders(T, P, 'all')).data).toMatchObject([{ who: 'Musa Bello', cash: 0, short: 2000, since: null }]);
    await expect(cash.settle(bisi, h.id, { kind: 'paid', amount: 2500 }, 'all')).rejects.toMatchObject(code('CASH_SHORT_TOO_MUCH'));
    expect(await cash.settle(bisi, h.id, { kind: 'paid', amount: 1500 }, 'all')).toMatchObject({ short: 500 });
    expect(await cash.settle(amaka, h.id, { kind: 'let_off', amount: 500, note: 'Fuel he paid himself' }, 'all')).toMatchObject({ short: 0, settled: [{ kind: 'paid', by: 'Bisi Ola' }, { kind: 'let_off', by: 'Amaka Eze', note: 'Fuel he paid himself' }] });
    await expect(cash.settle(bisi, h.id, { kind: 'paid', amount: 1 }, 'all')).rejects.toMatchObject(code('CASH_NOT_SHORT'));
    const more = await give([await bring()], 24000);
    expect(await cash.confirm(kemi, more.id, 24000, 'all')).toMatchObject({ short: 0, counted: 24000 });
  });

  it('a transfer counts once somebody saw it in the bank; one that never came is asked from the driver', async () => {
    const [a, b] = [await bring({ amount: 23000, method: 'transfer' }), await bring({ amount: 23000, method: 'transfer' })];
    expect(await sums()).toMatchObject({ held: 0, transfers: 46000, transferCount: 2, clients: 0 });
    await expect(give([a], 23000)).rejects.toMatchObject(code('CASH_NOTHING_HELD'));
    expect(await cash.arrived(kemi, a.id, true, 'all')).toMatchObject({ status: 'office' });
    expect(await cash.arrived(kemi, b.id, false, 'all')).toMatchObject({ status: 'driver', method: 'cash' });
    await expect(cash.arrived(kemi, a.id, true, 'all')).rejects.toMatchObject(code('CASH_ALREADY_IN'));
    await expect(cash.arrived(kemi, b.id, true, 'all')).rejects.toMatchObject(code('CASH_NOT_TRANSFER'));
    expect(await sums()).toMatchObject({ held: 23000, transfers: 0, clients: 20000 });
  });

  it('puts right an amount typed wrong, only until it is counted', async () => {
    const c = await bring({ amount: 2300, method: 'cash', note: 'typed too fast' });
    expect(c).toMatchObject({ feeKept: 2300, forClient: 0 });
    expect(await cash.correct(amaka, c.id, { amount: 23000, reason: 'A zero was missing' }, 'all')).toMatchObject({ collected: 23000, feeKept: 3000, forClient: 20000, note: 'A zero was missing' });
    await give([c], 23000);
    await expect(cash.correct(amaka, c.id, { amount: 1, reason: 'x' }, 'all')).rejects.toMatchObject(code('CASH_ALREADY_IN'));
  });

  it('lets the only person who counts confirm alone, and never gives the same cash in twice', async () => {
    await db.query(`UPDATE users SET status = 'deactivated' WHERE id <> $1`, [amaka.userId]);
    const c = await bring();
    const both = await Promise.allSettled([give([c], 23000, amaka), give([c], 23000, amaka)]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const h: any = (both.find((r) => r.status === 'fulfilled') as any).value;
    expect(h.you.confirm).toBe(true);
    expect(await cash.confirm(amaka, h.id, 23000, 'all')).toMatchObject({ status: 'confirmed', samePerson: true, countedBy: 'Amaka Eze', confirmedBy: 'Amaka Eze' });
  });

  it('takes no money at the door while the business has that off', async () => {
    const real = (shipments as any).settings.getOperational;
    (shipments as any).settings.getOperational = async () => ({ cashAtDoor: false });
    await expect(make({ feeFrom: 'client' })).rejects.toMatchObject(code('CASH_OFF'));
    await expect(make({ collectGoods: undefined })).rejects.toMatchObject(code('CASH_OFF'));
    expect(await make({ feeFrom: 'client', collectGoods: undefined })).toMatchObject({ charge: 3000, feeFrom: 'client', collectGoods: null });
    (shipments as any).settings.getOperational = real;
  });

  it('keeps everything for a business that delivers its own goods: no client, nothing owed to anybody', async () => {
    const real = (shipments as any).settings.getOperational;
    (shipments as any).settings.getOperational = async () => ({ delivers: 'own' });
    try {
      await expect(make()).rejects.toMatchObject(code('NO_CLIENTS'));
      for (const feeFrom of ['client', 'goods']) await expect(make({ customerId: undefined, feeFrom })).rejects.toMatchObject(code('CASH_OWN_FEE'));
      const c = await bring({ amount: 23000, method: 'cash' }, { customerId: undefined });
      expect(c).toMatchObject({ expected: 23000, collected: 23000, feeKept: 23000, forClient: 0, customerPartnerId: null });
      const paidBefore = await bring({ amount: 15000, method: 'cash', note: 'One box was not there' }, { customerId: undefined, charge: undefined, feeFrom: undefined });
      expect(paidBefore).toMatchObject({ collected: 15000, feeKept: 15000, forClient: 0, feeFrom: 'paid' });
      const h: any = await give([c, paidBefore], 38000);
      await cash.confirm(kemi, h.id, 38000, 'all');
      expect(await sums()).toMatchObject({ held: 0, clients: 0, clientCount: 0 });
    } finally { (shipments as any).settings.getOperational = real; }
  });

  it('pays a client once, also when two people press at the same moment', async () => {
    const h = await give([await bring()], 23000);
    await cash.confirm(kemi, h.id, 23000, 'all');
    const pay = () => cash.pay(kemi, { customerPartnerId: tolu, amount: 20000, method: 'transfer', paidOn: today } as any, 'all');
    expect((await Promise.allSettled([pay(), pay(), pay()])).map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected', 'rejected']);
  });

  it('keeps drivers, clients, branches and businesses apart', async () => {
    const a = await bring(), b = await bring({ amount: 23000, method: 'cash' }, { driverId: emeka, vehicleId: van, customerId: shop });
    const c = await bring({ amount: 23000, method: 'cash' }, { branchId: LEKKI });
    await expect(give([a, b], 46000)).rejects.toMatchObject(code('CASH_NOTHING_HELD'));
    await expect(give([a, c], 46000)).rejects.toMatchObject(code('CASH_ONE_BRANCH'));
    await expect(give([c], 23000, bisi, [IKEJA])).rejects.toMatchObject(code('CASH_NOTHING_HELD'));
    expect([(await sums([LEKKI])).held, (await sums([IKEJA])).held, (await cash.summary(OTHER, {}, 'all')).held]).toEqual([23000, 46000, 0]);
    const h = await give([c], 23000);
    await expect(cash.handover(kemi, h.id, [IKEJA])).rejects.toMatchObject(code('CASH_HANDOVER_NOT_FOUND'));
    await expect(cash.handover({ ...kemi, tenantId: OTHER }, h.id, 'all')).rejects.toMatchObject(code('CASH_HANDOVER_NOT_FOUND'));
    expect((await cash.collections(T, { ...P, customerPartnerId: shop, search: 'emeka' }, 'all')).total).toBe(1);
  });
});
