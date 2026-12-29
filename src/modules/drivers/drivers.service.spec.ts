/**
 * DriversService and bulk driver import tests, using small in-memory repositories.
 */
import { HttpException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { FindOperator } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { BulkJobStatus, BulkRowStatus } from '../../common/bulk/bulk-job.entity';
import { BulkJobsService } from '../../common/bulk/bulk-jobs.service';
import { BranchStatus } from '../branches/entities/branch.entity';
import { rulesOf } from '../settings/form-fields';
import { SettingsService } from '../settings/settings.service';
import { BulkDriversService } from './bulk/bulk-drivers.service';
import { DriversService } from './drivers.service';
import { DriverAvailability, DriverStatus } from './entities/driver.entity';

function matches(row: any, where: any = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v instanceof FindOperator) {
      const val: any = (v as any).value;
      if (v.type === 'or') return val.some((w: any) => matches(row, { [k]: w }));
      if (v.type === 'isNull') return row[k] == null;
      if (v.type === 'in') return val.includes(row[k]);
      if (v.type === 'lessThanOrEqual') return row[k] <= val;
      if (v.type === 'moreThanOrEqual') return row[k] >= val;
      if (v.type === 'ilike') return String(row[k] ?? '').toLowerCase().includes(String(val).replace(/[%\\]/g, '').toLowerCase());
      throw new Error(`unsupported operator ${v.type}`);
    }
    return row[k] === v;
  });
}

class FakeRepo {
  count = async ({ where }: any) => (await this.find({ where } as any)).length;
  rows: any[] = [];
  constructor(private readonly defaults: object = {}) {}
  create = (d: any) => ({ ...this.defaults, ...d });
  save = async (d: any) => { if (!d.id) { d.id = randomUUID(); this.rows.push(d); } return d; };
  insert = async (rows: any[]) => rows.forEach((r) => this.rows.push({ id: randomUUID(), errorCode: null, errorMessage: null, ...r }));
  find = async (o: any = {}) => this.filter(o.where).sort((a, b) => (a.rowNumber ?? 0) - (b.rowNumber ?? 0)).slice(0, o.take);
  findOne = async (o: any) => this.filter(o.where)[0] ?? null;
  exists = async (o: any) => this.filter(o.where).length > 0;
  findAndCount = async (o: any) => { const r = this.filter(o.where); return [r, r.length]; };
  update = async (where: any, patch: any) => { const hits = this.filter(where); hits.forEach((r) => Object.assign(r, patch)); return { affected: hits.length }; };
  /** The 30-day work beside each driver is plain SQL: nobody has any here. */
  query = async () => [];
  private filter(where: any) {
    const ors = Array.isArray(where) ? where : [where];
    return this.rows.filter((r) => ors.some((w) => matches(r, w)));
  }
}

async function expectError(p: Promise<unknown>, code: string, message?: string) {
  const err = await p.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getResponse()).toMatchObject({ code, ...(message && { message }) });
}

const ada = { userId: 'u-ada', tenantId: 't-1', email: 'ada@chifoods.com' };
const kofi = { userId: 'u-kofi', tenantId: 't-2', email: 'kofi@haulage.com.gh' };
const page = { page: 1, limit: 20 };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const branchRows = [
  { id: '00000000-0000-4000-8000-000000000001', tenantId: 't-1', code: 'HQ', name: 'Head Office', status: BranchStatus.ACTIVE },
  { id: '00000000-0000-4000-8000-000000000002', tenantId: 't-1', code: 'LAG', name: 'Lagos Branch', status: BranchStatus.ACTIVE },
  { id: '00000000-0000-4000-8000-000000000003', tenantId: 't-1', code: 'ABJ', name: 'Abuja Branch', status: BranchStatus.INACTIVE },
  { id: '00000000-0000-4000-8000-000000000004', tenantId: 't-2', code: 'ACC', name: 'Accra', status: BranchStatus.ACTIVE },
];

describe('DriversService', () => {
  let drivers: FakeRepo;
  let service: DriversService;
  let settings: any;

  beforeEach(() => {
    drivers = new FakeRepo({ availability: DriverAvailability.AVAILABLE, status: DriverStatus.ACTIVE, suspensionReason: null });
    const branches = {
      get: async (tenantId: string, id: string, scope: 'all' | string[] = 'all') => {
        const b = branchRows.find((r) => r.id === id && r.tenantId === tenantId);
        if (!b || (scope !== 'all' && !scope.includes(id))) throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
        return b;
      },
    };
    const counters = new Map<string, number>();
    const sequences = { next: async (t: string, p: string) => { const n = (counters.get(t + p) ?? 0) + 1; counters.set(t + p, n); return `${p}-${String(n).padStart(5, '0')}`; } };
    settings = { getOrganisation: async (t: string) => ({ country: t === 't-2' ? 'GH' : 'NG' }), normalisePhone: SettingsService.prototype.normalisePhone, fieldRules: async (t: string) => rulesOf(t === 't-1' ? 'others' : 'own'), assertFields: SettingsService.prototype.assertFields };
    service = new DriversService(drivers as any, branches as any, sequences as any, settings, { record: jest.fn() } as unknown as AuditService);
  });

  const musa = (extra: object = {}) => ({
    branchId: '00000000-0000-4000-8000-000000000002', fullName: 'Musa Bello', phone: '0803 123 4567', licenceNumber: 'ABC123', licenceExpiresAt: day(365), ...extra,
  });

  it('gives codes, saves the phone internationally, and refuses a duplicate licence', async () => {
    const d = await service.create(ada, musa());
    expect(d).toMatchObject({ code: 'DRV-00001', phone: '+2348031234567' });
    await expectError(service.create(ada, musa({ fullName: 'Copy' })), 'LICENCE_NUMBER_TAKEN', 'Licence ABC123 is already registered to Musa Bello.');
    await expect(service.create(kofi, musa({ branchId: '00000000-0000-4000-8000-000000000004', phone: '024 123 4567' }))).resolves.toMatchObject({ code: 'DRV-00001' });
  });

  it('needs a licence where the forms ask for it, and only there', async () => {
    const none = { licenceNumber: undefined, licenceExpiresAt: undefined };
    await expectError(service.create(ada, musa(none)), 'FIELD_REQUIRED', 'Fill this in too: licence number and expiry date.');
    const accra = { branchId: '00000000-0000-4000-8000-000000000004', phone: '024 123 4567' };
    const d = await service.create(kofi, musa({ ...accra, ...none }));
    await service.create(kofi, musa({ ...accra, ...none, fullName: 'Yaw Mensah' }));
    expect(d).toMatchObject({ licenceNumber: null, licenceExpiresAt: null });
    await expect(service.assertAssignable('t-2', d.id)).resolves.toMatchObject({ id: d.id });
    // One that is filled in still counts, and a dispatch company can't empty it again.
    await service.update(kofi, d.id, { licenceNumber: 'OLD1', licenceExpiresAt: '2020-01-01' });
    await expectError(service.assertAssignable('t-2', d.id), 'LICENCE_EXPIRED');
    const m = await service.create(ada, musa());
    await expectError(service.update(ada, m.id, { licenceNumber: null }), 'FIELD_REQUIRED');
    await expect(service.update(ada, m.id, { fullName: 'Musa B. Bello' })).resolves.toMatchObject({ fullName: 'Musa B. Bello' });
  });

  it('searches who can take a trip, and gives no more than asked for', async () => {
    const d = await service.create(ada, musa());
    const other = await service.create(ada, musa({ fullName: 'Emeka Obi', licenceNumber: 'EMK001' }));
    expect((await service.assignable('t-1', { q: 'emeka' })).map((x) => x.id)).toEqual([other.id]);
    expect((await service.assignable('t-1', { limit: 1 })).map((x) => x.id)).toEqual([d.id]);
    expect(await service.assignable('t-1', { q: 'nobody' })).toEqual([]);
  });

  it('keeps expired licences out of "assignable" and explains why', async () => {
    const ok = await service.create(ada, musa());
    const expired = await service.create(ada, musa({ fullName: 'Emeka Obi', licenceNumber: 'OLD999', licenceExpiresAt: '2026-01-03' }));
    expect((await service.assignable('t-1', {})).map((d) => d.id)).toEqual([ok.id]);
    await expectError(service.assertAssignable('t-1', expired.id), 'LICENCE_EXPIRED', "Emeka Obi's licence expired on 3 Jan 2026 and can't be assigned.");
    // Valid today, but not on a trip date after expiry.
    const soon = await service.create(ada, musa({ fullName: 'Soon', licenceNumber: 'SOON1', licenceExpiresAt: day(5) }));
    await expectError(service.assertAssignable('t-1', soon.id, day(10)), 'LICENCE_EXPIRED');
    expect((await service.list('t-1', { ...page, licenceExpiringWithinDays: 30 })).data.map((d) => d.fullName).sort()).toEqual(['Emeka Obi', 'Soon']);
  });

  it('refuses a suspended driver with the reason, and needs a reason to suspend', async () => {
    const d = await service.create(ada, musa());
    await expectError(service.suspend(ada, d.id, '  '), 'SUSPENSION_REASON_REQUIRED');
    await service.suspend(ada, d.id, 'Reckless driving report');
    await expectError(service.assertAssignable('t-1', d.id), 'DRIVER_NOT_ACTIVE', 'Musa Bello is suspended: Reckless driving report.');
    await service.reinstate(ada, d.id);
    expect((await service.get('t-1', d.id)).suspensionReason).toBeNull();
  });

  it('never sets "on trip" by hand, and refuses deactivating a driver on a trip', async () => {
    const d = await service.create(ada, musa());
    await expectError(service.setAvailability(ada, d.id, DriverAvailability.ON_TRIP), 'DRIVER_ON_TRIP');
    await service.setAvailability(ada, d.id, DriverAvailability.OFF_DUTY);
    await expectError(service.assertAssignable('t-1', d.id), 'DRIVER_OFF_DUTY');
    await drivers.update({ id: d.id }, { availability: DriverAvailability.ON_TRIP }); // as Shipments would
    await expectError(service.setAvailability(ada, d.id, DriverAvailability.AVAILABLE), 'DRIVER_ON_TRIP');
    await expectError(service.deactivate(ada, d.id), 'DRIVER_ON_TRIP');
  });

  it('limits a Lagos-only user to Lagos drivers, and checks branch and dates', async () => {
    const hq = await service.create(ada, musa({ branchId: '00000000-0000-4000-8000-000000000001', licenceNumber: 'HQ1' }));
    await service.create(ada, musa());
    expect((await service.list('t-1', page, ['00000000-0000-4000-8000-000000000002'])).data.map((d) => d.licenceNumber)).toEqual(['ABC123']);
    await expectError(service.get('t-1', hq.id, ['00000000-0000-4000-8000-000000000002']), 'DRIVER_NOT_FOUND');
    await expectError(service.create(ada, musa({ branchId: '00000000-0000-4000-8000-000000000001', licenceNumber: 'X1' }), ['00000000-0000-4000-8000-000000000002']), 'BRANCH_NOT_FOUND');
    await expectError(service.create(ada, musa({ branchId: '00000000-0000-4000-8000-000000000003', licenceNumber: 'X2' })), 'BRANCH_INACTIVE');
    await expectError(service.create(ada, musa({ licenceNumber: 'X3', licenceIssuedAt: '2027-01-01', licenceExpiresAt: '2026-06-01' })), 'LICENCE_DATES_INVALID');
  });

  describe('bulk import', () => {
    let jobs: FakeRepo, rows: FakeRepo, bulk: BulkDriversService;
    const header = 'branch,full_name,phone,email,licence_number,licence_class,licence_issued_at,licence_expires_at,employment_type,emergency_contact_name,emergency_contact_phone\n';
    const file = (text: string) => ({ originalname: 'drivers.csv', buffer: Buffer.from(header + text, 'utf8') });

    beforeEach(() => {
      jobs = new FakeRepo({ status: BulkJobStatus.READY, successCount: 0, failedCount: 0 });
      rows = new FakeRepo();
      const branchRepo = { find: async ({ where }: any) => branchRows.filter((b) => b.tenantId === where.tenantId) };
      bulk = new BulkDriversService(new BulkJobsService(jobs as any, rows as any, { record: jest.fn() } as unknown as AuditService, { add: jest.fn() } as any), service, settings, branchRepo as any);
    });

    it('checks each row (with branch scope) and creates the valid ones', async () => {
      await service.create(ada, musa());
      const job = await bulk.upload(ada, file([
        `lag,Tunde Ade,0805 111 2222,,xyz 789,E,2023-01-01,${day(400)},contractor,,`, // 2 ok
        `HQ,Out Of Scope,0805 111 3333,,HQ777,,,${day(400)},,,`,                       // 3 HQ not in scope
        `ABJ,Inactive Branch,0805 111 4444,,ABJ1,,,${day(400)},,,`,                     // 4 not in scope either
        `LAG,Bad Date,0805 111 5555,,BD1,,,14/01/2028,,,`,                              // 5 bad date
        `LAG,Copy Musa,0805 111 6666,,abc123,,,${day(400)},,,`,                         // 6 licence taken
        `LAG,Twin,0805 111 7777,,XYZ789,,,${day(400)},,,`,                              // 7 duplicate in file
        `LAG,Bad Phone,12,,BP111,,,${day(400)},,,`,                                       // 8 bad phone
      ].join('\n')), ['00000000-0000-4000-8000-000000000002']);

      const invalid = await bulk.listRows('t-1', job.id, BulkRowStatus.INVALID);
      expect(invalid.map((r) => [r.rowNumber, r.errorCode])).toEqual([
        [3, 'BRANCH_NOT_FOUND'], [4, 'BRANCH_NOT_FOUND'], [5, 'ROW_INVALID'], [6, 'LICENCE_NUMBER_TAKEN'], [7, 'ROW_DUPLICATE_IN_FILE'], [8, 'INVALID_PHONE'],
      ]);

      await jobs.update({ id: job.id }, { status: BulkJobStatus.RUNNING });
      await bulk.run(ada, job, ['00000000-0000-4000-8000-000000000002']);
      expect(await bulk.get('t-1', job.id)).toMatchObject({ successCount: 1, failedCount: 0 });
      expect(await service.findByLicence('t-1', 'XYZ789')).toMatchObject({ code: 'DRV-00002', employmentType: 'contractor', phone: '+2348051112222' });
    });
  });
});
