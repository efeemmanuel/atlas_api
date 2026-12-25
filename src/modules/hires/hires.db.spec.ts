/** Vehicles given out and what they owe, against a real Postgres database (atlas_test_hires). */
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { User } from '../auth/entities/user.entity';
import { addDays, addMonths, todayIn } from '../billing/days';
import { Branch } from '../branches/entities/branch.entity';
import { DriversService } from '../drivers/drivers.service';
import { Driver } from '../drivers/entities/driver.entity';
import { Partner } from '../partners/entities/partner.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { TenantModule } from '../settings/entities/tenant-module.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { withGiven } from '../vehicles/given-out';
import { VehiclesService } from '../vehicles/vehicles.service';
import { RULES } from '../warnings/rules';
import { HIRE_ENTITIES } from './hire.entity';
import { dueDay, HiresService } from './hires.service';

jest.setTimeout(60_000);
const T = randomUUID(), OTHER = randomUUID(), LAGOS = randomUUID(), KANO = randomUUID();
const code = (c: string) => ({ response: { code: c } });
const today = todayIn('Africa/Lagos');

it('finds each payment day, and keeps the last day of the month', () => {
  expect([0, 1, 2].map((n) => dueDay('2027-01-01', 'week', n))).toEqual(['2027-01-01', '2027-01-08', '2027-01-15']);
  expect([0, 1, 2].map((n) => dueDay('2027-01-31', 'month', n))).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
  expect(dueDay('2027-12-31', 'day', 1)).toBe('2028-01-01');
});

describe('Vehicles given out (real database)', () => {
  let db: DataSource, hires: HiresService, vehicles: VehiclesService, drivers: DriversService, amaka: any, bisi: any, bike: Vehicle, van: Vehicle, musa: Driver, emeka: Driver, client: Partner, n = 0;
  const told: any[] = [];
  const repo = (e: any) => db.getRepository<any>(e);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_hires', [...HIRE_ENTITIES, Vehicle, Driver, Partner, Branch, OrganisationSettings, TenantModule, TenantSequence, User, Role, RoleAssignment, PlatformAdmin]);
    for (const tenantId of [T, OTHER]) {
      await repo(OrganisationSettings).save({ tenantId, tradingName: 'Horizon Dispatch', country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY' });
      await repo(TenantModule).save({ tenantId, moduleKey: 'hires', enabled: true });
    }
    const audit: any = { record: async () => undefined }, sequences = new SequencesService(db);
    vehicles = new VehiclesService(repo(Vehicle), {} as any, {} as any, sequences, audit);
    drivers = Object.assign(Object.create(DriversService.prototype), { drivers: repo(Driver), audit });
    hires = new HiresService(db, vehicles, { assertActiveCustomer: async (tenantId: string, id: string) => repo(Partner).findOneByOrFail({ id, tenantId }) } as any, sequences, { tell: async (_t: string, ids: string[], what: any) => void told.push({ ids, ...what }) } as any, audit);
    const person = async (fullName: string, isSystem: boolean) => {
      const id = (await repo(User).save({ tenantId: T, fullName, email: `h${++n}@example.com`, passwordHash: 'x', status: 'active' })).id;
      const role = await repo(Role).save({ tenantId: T, name: fullName, isSystem, permissions: [] });
      await repo(RoleAssignment).save({ tenantId: T, userId: id, roleId: role.id, scopeType: 'tenant', branchIds: [] });
      return { userId: id, tenantId: T, email: 'x@example.com' };
    };
    amaka = await person('Amaka Eze', true); bisi = await person('Bisi Ola', false);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    await db.query('DELETE FROM hire_payments; DELETE FROM hire_charges; DELETE FROM vehicle_hires; DELETE FROM vehicles; DELETE FROM drivers; DELETE FROM partners');
    told.length = 0;
    const v = (registrationNumber: string, type: string) => repo(Vehicle).save({ tenantId: T, branchId: LAGOS, code: `V${++n}`, registrationNumber, type, ownership: 'owned' });
    const d = (fullName: string) => repo(Driver).save({ tenantId: T, branchId: LAGOS, code: `D${++n}`, fullName, phone: '0803', licenceNumber: `L${n}`, licenceExpiresAt: '2032-01-01', employmentType: 'pays_for_vehicle' });
    bike = await v('KJA-200-HD', 'motorbike'); van = await v('KJA-300-HD', 'van'); musa = await d('Musa Bello'); emeka = await d('Emeka Obi');
    client = await repo(Partner).save({ tenantId: T, code: 'CUS-1', name: 'Company A', isCustomer: true, phone: '+2348031234567' });
  });

  /** Musa has the bike since 15 days, and pays 25,000 every week; the first payment day was 14 days ago. */
  const give = (more: object = {}, by = bisi, scope: any = 'all') => hires.giveOut(by, { vehicleId: bike.id, driverId: musa.id, startsOn: addDays(today, -15), firstDueOn: addDays(today, -14), every: 'week', amount: 25000, ...more } as any, scope);
  const pay = (id: string, amount: number, more: object = {}) => hires.pay(bisi, id, { amount, method: 'cash', paidOn: today, ...more } as any, 'all');
  const list = (q: object = {}, scope: any = 'all', t = T) => hires.list(t, { page: 1, limit: 20, ...q } as any, scope);

  it('gives a bike to a driver who pays for it: it is assigned, and the days that passed are owed', async () => {
    const h = await give();
    expect(h).toMatchObject({ number: expect.stringMatching(/^HIR-/), to: 'driver', who: 'Musa Bello', vehicle: 'KJA-200-HD', status: 'running', owed: 75000, late: 50000, lateSince: addDays(today, -14), nextDueOn: addDays(today, 7), by: 'Bisi Ola' });
    expect(h.charges.map((c: any) => [c.dueOn, c.late])).toEqual([[today, false], [addDays(today, -7), true], [addDays(today, -14), true]]);
    expect((await vehicles.get(T, bike.id)).assignedDriverId).toBe(musa.id);
    expect(await hires.summary(T, {}, 'all')).toMatchObject({ running: 1, clients: 0, owed: 75000, late: 50000, lateCount: 1, received: 0, back: 0 });
    const [row] = await withGiven(db, T, [{ id: bike.id }], new Set(['drivers.view']));
    expect(row.given).toMatchObject({ id: h.id, to: 'driver', name: 'Musa Bello' });
    expect(await withGiven(db, T, [{ id: bike.id }], new Set(['partners.view']))).toEqual([{ id: bike.id }]);
  });

  it('pays the oldest day first, can pay ahead, and never more than a while ahead', async () => {
    const h = await give();
    let x = await pay(h.id, 30000);
    expect(x.charges.map((c: any) => c.paid)).toEqual([0, 5000, 25000]);
    expect(x).toMatchObject({ owed: 45000, late: 20000, paid: 30000 });
    x = await pay(h.id, 80000); // the 45,000 that is owed, and 35,000 for the next two weeks
    expect(x).toMatchObject({ owed: 0, late: 0, nextDueOn: addDays(today, 14) });
    expect(x.charges.slice(0, 2).map((c: any) => [c.dueOn, c.paid, c.status, c.coming])).toEqual([[addDays(today, 14), 10000, 'open', true], [addDays(today, 7), 25000, 'paid', true]]);
    await expect(pay(h.id, 1e7)).rejects.toMatchObject(code('PAYMENT_TOO_MUCH'));
    expect((await hires.get(T, h.id, 'all')).charges).toHaveLength(5); // the refused one left nothing behind
    await expect(pay(h.id, 1, { paidOn: addDays(today, 1) })).rejects.toMatchObject(code('DATE_IN_FUTURE'));
  });

  it('two payments at once don\'t pay the same day twice, and the same reference is questioned', async () => {
    const h = await give({ endsOn: today });
    const done = await Promise.allSettled([pay(h.id, 50000), pay(h.id, 50000)]);
    expect(done.map((d) => d.status).sort()).toEqual(['fulfilled', 'rejected']);
    await pay(h.id, 10000, { reference: 'TRF-1' });
    await expect(pay(h.id, 10000, { reference: 'trf-1' })).rejects.toMatchObject(code('PAYMENT_REFERENCE_USED'));
    await pay(h.id, 15000, { reference: 'trf-1', confirmDuplicate: true });
    await expect(pay(h.id, 1)).rejects.toMatchObject(code('NOTHING_OWED'));
  });

  it('a payment is only taken back, and a day let off can be asked again; the other owners hear both', async () => {
    const h = await give();
    const x = await pay(h.id, 30000), p = x.payments[0];
    const y = await hires.reverse(bisi, h.id, p.id, 'Written on the wrong bike', 'all');
    expect(y).toMatchObject({ owed: 75000, paid: 0, payments: [{ reverseReason: 'Written on the wrong bike' }] });
    await expect(hires.reverse(bisi, h.id, p.id, 'Again', 'all')).rejects.toMatchObject(code('PAYMENT_REVERSED'));
    const oldest = y.charges.at(-1);
    expect(await hires.letOff(bisi, h.id, oldest.id, 'The bike was being repaired', 'all')).toMatchObject({ owed: 50000, late: 25000, letOff: 25000 });
    await expect(hires.letOff(bisi, h.id, oldest.id, 'Again', 'all')).rejects.toMatchObject(code('HIRE_CHARGE_NOT_OPEN'));
    expect(told.map((t) => [t.ids, t.title.slice(0, 11)])).toEqual([[[amaka.userId], 'Payment HPY'], [[amaka.userId], expect.stringContaining('25,000')]]);
    expect(await hires.askAgain(bisi, h.id, oldest.id, 'all')).toMatchObject({ owed: 75000, letOff: 0 });
  });

  it('coming back stops the days after it, keeps what is owed, and frees the driver', async () => {
    const h = await give();
    await expect(hires.end(bisi, h.id, { endedOn: addDays(today, 1) } as any, 'all')).rejects.toMatchObject(code('DATE_IN_FUTURE'));
    const e = await hires.end(bisi, h.id, { endedOn: addDays(today, -5), lastAmount: 7000 } as any, 'all');
    expect(e).toMatchObject({ status: 'ended', endedOn: addDays(today, -5), owed: 57000, late: 57000, nextDueOn: null });
    expect(e.charges[0]).toMatchObject({ last: true, amount: 7000 });
    expect((await vehicles.get(T, bike.id)).assignedDriverId).toBeNull();
    expect(await pay(h.id, 57000)).toMatchObject({ owed: 0 });
    await expect(pay(h.id, 1)).rejects.toMatchObject(code('NOTHING_OWED')); // nothing comes after the end
    await expect(hires.end(bisi, h.id, { endedOn: today } as any, 'all')).rejects.toMatchObject(code('HIRE_ENDED'));
    await give(); // and the bike can go out again
  });

  it('money for days after it came back has to be settled first', async () => {
    const h = await give();
    await pay(h.id, 100000);
    await expect(hires.end(bisi, h.id, { endedOn: today } as any, 'all')).rejects.toMatchObject(code('HIRE_PAID_AHEAD'));
    expect((await hires.get(T, h.id, 'all')).status).toBe('running');
  });

  it('a van goes to a client for a month: payment days stop at the end, and it says it should be back', async () => {
    const start = addDays(today, -10), h = await give({ vehicleId: van.id, driverId: emeka.id, customerPartnerId: client.id, startsOn: start, firstDueOn: start, endsOn: addDays(today, -1), every: 'month', amount: 600000 });
    expect(h).toMatchObject({ to: 'client', who: 'Company A', owed: 600000, nextDueOn: null, backLate: true, drivenBy: { name: 'Emeka Obi' } });
    expect((await list({ show: 'back' })).total).toBe(1);
    const more = await hires.change(bisi, h.id, { endsOn: addDays(today, 40), amount: 650000 } as any, 'all');
    expect(more).toMatchObject({ backLate: false, owed: 600000, nextDueOn: addMonths(start, 1) });
    await hires.end(bisi, h.id, { endedOn: today } as any, 'all');
    expect((await vehicles.get(T, van.id)).assignedDriverId).toBe(emeka.id); // our driver stays with our van
  });

  it('a new amount counts for the days to come only', async () => {
    const h = await give();
    await hires.change(bisi, h.id, { amount: 27000 } as any, 'all');
    const x = await pay(h.id, 102000);
    expect(x.charges.map((c: any) => c.amount)).toEqual([27000, 25000, 25000, 25000]);
    await expect(hires.change(bisi, h.id, { endsOn: addDays(today, 3) } as any, 'all')).rejects.toMatchObject(code('HIRE_PAID_AHEAD'));
    await expect(hires.change(bisi, h.id, { endsOn: addDays(today, -3) } as any, 'all')).rejects.toMatchObject(code('HIRE_END_IN_PAST'));
  });

  it('writes down each payment day once, however often it looks', async () => {
    const h = await give();
    await db.query(`UPDATE hire_charges SET due_on = due_on - 7`); await db.query(`UPDATE vehicle_hires SET next_due_on = next_due_on - 7, first_due_on = first_due_on - 7`); // a week goes by
    await Promise.all([hires.tick(), hires.tick()]);
    expect(await hires.get(T, h.id, 'all')).toMatchObject({ days: 4, owed: 100000, nextDueOn: addDays(today, 7) });
    await db.query(`UPDATE vehicle_hires SET next_due_on = next_due_on - 7`);
    await db.query(`UPDATE tenant_modules SET enabled = false WHERE tenant_id = $1`, [T]);
    await hires.tick();
    expect((await hires.get(T, h.id, 'all')).days).toBe(4); // switched off: nothing new is asked
    await db.query(`UPDATE tenant_modules SET enabled = true WHERE tenant_id = $1`, [T]);
  });

  it('one vehicle is with one at a time, and nobody loses it behind the arrangement\'s back', async () => {
    await give();
    await expect(give({ driverId: undefined, customerPartnerId: client.id })).rejects.toMatchObject(code('VEHICLE_GIVEN_OUT'));
    await expect(give({ vehicleId: van.id })).rejects.toMatchObject(code('DRIVER_HAS_VEHICLE'));
    await expect(give({ vehicleId: van.id, move: true })).rejects.toMatchObject(code('VEHICLE_GIVEN_OUT'));
    await expect(vehicles.assignDriver(bisi, bike.id, { driverId: emeka.id })).rejects.toMatchObject(code('VEHICLE_GIVEN_OUT'));
    await expect(vehicles.retire(bisi, bike.id)).rejects.toMatchObject(code('VEHICLE_GIVEN_OUT'));
    await expect(drivers.deactivate(bisi, musa.id)).rejects.toMatchObject(code('VEHICLE_GIVEN_OUT'));
    const both = await Promise.allSettled([1, 2].map(() => give({ vehicleId: van.id, driverId: undefined, customerPartnerId: client.id })));
    expect(both.map((b) => b.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((both.find((b) => b.status === 'rejected') as any).reason).toMatchObject(code('VEHICLE_GIVEN_OUT'));
  });

  it('refuses dates that make no sense', async () => {
    await expect(give({ driverId: undefined })).rejects.toMatchObject(code('HIRE_WHO_REQUIRED'));
    await expect(give({ startsOn: addDays(today, 1), firstDueOn: addDays(today, 1) })).rejects.toMatchObject(code('HIRE_START_IN_FUTURE'));
    await expect(give({ firstDueOn: addDays(today, -16) })).rejects.toMatchObject(code('HIRE_FIRST_BEFORE_START'));
    await expect(give({ endsOn: addDays(today, -20) })).rejects.toMatchObject(code('HIRE_END_BEFORE_START'));
    await expect(give({ startsOn: '2020-01-01', firstDueOn: '2020-01-01' })).rejects.toMatchObject(code('HIRE_TOO_LONG_AGO'));
    expect(await give({ startsOn: '2020-01-01', firstDueOn: today })).toMatchObject({ owed: 25000 }); // an old arrangement goes on from now
  });

  it('says what the terms come to', async () => {
    const terms = { startsOn: today, firstDueOn: today, every: 'week', amount: 25000 } as any;
    expect(await hires.preview(T, { ...terms, endsOn: addDays(today, 20) })).toEqual({ currency: 'NGN', days: [today, addDays(today, 7), addDays(today, 14)], owed: 25000, count: 3, total: 75000 });
    expect(await hires.preview(T, terms)).toMatchObject({ days: [today, addDays(today, 7), addDays(today, 14)], count: null, total: null });
  });

  it('shows each person their branches and their business only', async () => {
    const h = await give();
    expect((await list({}, [KANO])).total).toBe(0);
    expect((await list({}, [LAGOS])).total).toBe(1);
    expect((await list({}, 'all', OTHER)).total).toBe(0);
    await expect(hires.get(T, h.id, [KANO])).rejects.toMatchObject(code('HIRE_NOT_FOUND'));
    await expect(hires.get(OTHER, h.id, 'all')).rejects.toMatchObject(code('HIRE_NOT_FOUND'));
    await expect(hires.pay({ ...bisi, tenantId: OTHER }, h.id, { amount: 1, method: 'cash', paidOn: today } as any, 'all')).rejects.toMatchObject(code('HIRE_NOT_FOUND'));
    await expect(give({ vehicleId: van.id, driverId: emeka.id }, bisi, [KANO])).rejects.toMatchObject(code('VEHICLE_NOT_FOUND'));
    for (const q of [{ search: 'musa' }, { search: 'kja-200' }, { driverId: musa.id }, { vehicleId: bike.id }, { show: 'late' }]) expect((await list(q)).total).toBe(1);
    expect((await list({ show: 'ended' })).total).toBe(0);
  });

  it('warns when money is more than a week late, and when a vehicle should be back', async () => {
    const [late, back] = RULES.filter((r) => r.module === 'hires');
    const ask = (r: any) => db.query(r.sql, [T, today, 'Africa/Lagos']);
    expect([await ask(late), await ask(back)]).toEqual([[], []]);
    await give({ endsOn: today });
    const [row] = await ask(late);
    expect(late.hit(row, { cash: (x) => `₦${x}`, num: String })).toMatchObject({ title: '₦25000 for vehicles given out is more than a week late.', why: 'It is owed by one driver or client, the oldest since 14 days.' });
    await db.query('UPDATE vehicle_hires SET ends_on = ends_on - 1');
    expect(back.hit((await ask(back))[0], {} as any).why).toContain('yesterday');
  });
});
