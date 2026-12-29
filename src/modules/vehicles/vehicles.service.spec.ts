/**
 * VehiclesService, MaintenanceService and bulk vehicle import tests, using small in-memory repositories.
 */
import { HttpException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { FindOperator } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { BulkJobStatus, BulkRowStatus } from '../../common/bulk/bulk-job.entity';
import { BulkJobsService } from '../../common/bulk/bulk-jobs.service';
import { BranchStatus } from '../branches/entities/branch.entity';
import { BulkVehiclesService } from './bulk/bulk-vehicles.service';
import { DocumentStatus, VehicleAvailability, VehicleStatus, VehicleType } from './entities/vehicle.entity';
import { MaintenanceService, isoDay } from './maintenance.service';
import { VehiclesService } from './vehicles.service';

function matches(row: any, where: any = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v instanceof FindOperator) {
      const val: any = (v as any).value;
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
  query = async () => []; // nothing is given out here
  constructor(private readonly defaults: object = {}) {}
  create = (d: any) => ({ ...this.defaults, ...d });
  save = async (d: any) => { if (!d.id) { d.id = randomUUID(); this.rows.push(d); } return d; };
  insert = async (rows: any[]) => rows.forEach((r) => this.rows.push({ id: randomUUID(), errorCode: null, errorMessage: null, ...r }));
  find = async (o: any = {}) => this.filter(o.where).sort((a, b) => (a.rowNumber ?? 0) - (b.rowNumber ?? 0));
  findOne = async (o: any) => this.filter(o.where)[0] ?? null;
  exists = async (o: any) => this.filter(o.where).length > 0;
  findAndCount = async (o: any) => { const r = this.filter(o.where); return [r, r.length]; };
  update = async (where: any, patch: any) => { const hits = this.filter(where); hits.forEach((r) => Object.assign(r, patch)); return { affected: hits.length }; };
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
const HQ = '00000000-0000-4000-8000-000000000001';
const LAG = '00000000-0000-4000-8000-000000000002';
const ABJ = '00000000-0000-4000-8000-000000000003';
const branchRows = [
  { id: HQ, tenantId: 't-1', code: 'HQ', name: 'Head Office', status: BranchStatus.ACTIVE },
  { id: LAG, tenantId: 't-1', code: 'LAG', name: 'Lagos Branch', status: BranchStatus.ACTIVE },
  { id: ABJ, tenantId: 't-1', code: 'ABJ', name: 'Abuja Branch', status: BranchStatus.INACTIVE },
];
const page = { page: 1, limit: 20 };

describe('VehiclesService', () => {
  let vehicles: FakeRepo, types: FakeRepo, docs: FakeRepo, schedules: FakeRepo, records: FakeRepo;
  let service: VehiclesService, maintenance: MaintenanceService;

  beforeEach(() => {
    vehicles = new FakeRepo({ availability: VehicleAvailability.AVAILABLE, status: VehicleStatus.ACTIVE, odometerKm: 0 });
    types = new FakeRepo();
    docs = new FakeRepo({ status: DocumentStatus.CURRENT });
    schedules = new FakeRepo();
    records = new FakeRepo();
    const audit = { record: jest.fn() } as unknown as AuditService;
    const settings = { getOrganisation: async () => ({ country: 'NG', currency: 'NGN' }), assertFields: async () => {} };
    const branches = {
      get: async (tenantId: string, id: string, scope: 'all' | string[] = 'all') => {
        const b = branchRows.find((r) => r.id === id && r.tenantId === tenantId);
        if (!b || (scope !== 'all' && !scope.includes(id))) throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
        return b;
      },
    };
    let n = 0;
    const sequences = { next: async (_t: string, p: string) => `${p}-${String(++n).padStart(5, '0')}` };
    maintenance = new MaintenanceService(vehicles as any, types as any, docs as any, schedules as any, records as any, settings as any, audit);
    service = new VehiclesService(vehicles as any, maintenance, branches as any, sequences as any, audit, settings as any);
  });

  const truck = (extra: object = {}) => ({ branchId: LAG, registrationNumber: 'KJA-123-XY', type: VehicleType.TRUCK, odometerKm: 52300, ...extra });

  /** Adds valid copies of every required document. */
  async function withDocs(v: { id: string }, expiresAt = isoDay(365)) {
    for (const t of await maintenance.listTypes('t-1')) await maintenance.addDocument(ada, v as any, { documentTypeId: t.id, expiresAt });
  }
  /** A business that ticked every paper under "What is required". */
  async function requireAll() {
    for (const t of await maintenance.listTypes('t-1')) await maintenance.updateType(ada, t.id, { isRequired: true });
  }
  const typeId = async (name: string) => (await maintenance.listTypes('t-1')).find((t) => t.name === name)!.id;

  it('starts each business with three document types, none required', async () => {
    expect((await maintenance.listTypes('t-1')).map((t) => [t.name, t.isRequired])).toEqual([
      ['Insurance', false], ['Roadworthiness', false], ['Vehicle licence', false],
    ]);
    await expectError(maintenance.createType(ada, { name: 'insurance' }), 'DOCUMENT_TYPE_NAME_TAKEN');
  });

  it('gives codes and refuses a taken registration', async () => {
    expect(await service.create(ada, truck())).toMatchObject({ code: 'VEH-00001', registrationNumber: 'KJA-123-XY' });
    await expectError(service.create(ada, truck()), 'REGISTRATION_TAKEN', 'KJA-123-XY is already registered as VEH-00001.');
    await expectError(service.create(ada, truck({ registrationNumber: 'X1', branchId: ABJ })), 'BRANCH_INACTIVE');
  });

  it('lets a bicycle go out without papers', async () => {
    const bicycle = await service.create(ada, truck({ registrationNumber: 'BICYCLE-1', type: VehicleType.BICYCLE }));
    await expect(service.assertAssignable('t-1', bicycle.id)).resolves.toMatchObject({ id: bicycle.id });
    expect((await service.assignable('t-1', {})).map((x) => x.id)).toEqual([bicycle.id]);
  });

  it('lets a vehicle go out with missing or expired papers until the business requires them', async () => {
    const v = await service.create(ada, truck());
    await expect(service.assertAssignable('t-1', v.id)).resolves.toMatchObject({ id: v.id });
    await maintenance.addDocument(ada, v, { documentTypeId: await typeId('Insurance'), expiresAt: '2026-12-01' });
    expect((await service.assignable('t-1', {})).map((x) => x.id)).toEqual([v.id]);
    await maintenance.updateType(ada, await typeId('Insurance'), { isRequired: true });
    await expectError(service.assertAssignable('t-1', v.id), 'VEHICLE_DOCUMENT_EXPIRED');
    expect(await service.assignable('t-1', {})).toEqual([]);
  });

  it('needs every required document; expired insurance removes it from assignable', async () => {
    await requireAll();
    const v = await service.create(ada, truck());
    await expectError(service.assertAssignable('t-1', v.id), 'VEHICLE_DOCUMENT_MISSING', 'KJA-123-XY has no Insurance document on file.');
    await withDocs(v);
    expect((await service.assignable('t-1', {})).map((x) => x.id)).toEqual([v.id]);
    expect((await service.assignable('t-1', { q: 'kja', limit: 30 })).map((x) => x.id)).toEqual([v.id]);
    expect(await service.assignable('t-1', { q: 'abc' })).toEqual([]);

    await maintenance.addDocument(ada, v, { documentTypeId: await typeId('Insurance'), expiresAt: '2026-12-01' });
    expect(await service.assignable('t-1', {})).toEqual([]);
    await expectError(service.assertAssignable('t-1', v.id), 'VEHICLE_DOCUMENT_EXPIRED', "KJA-123-XY can't be assigned: Insurance expired on 1 Dec 2026.");
  });

  it('replacing a document makes the renewal count, once', async () => {
    const v = await service.create(ada, truck());
    await withDocs(v);
    const old = await maintenance.addDocument(ada, v, { documentTypeId: await typeId('Insurance'), expiresAt: '2026-12-01' });
    const renewed = await maintenance.replaceDocument(ada, v, old.id, { expiresAt: isoDay(365) });
    expect(renewed.expired).toBe(false);
    await expect(service.assertAssignable('t-1', v.id)).resolves.toBeTruthy();
    await expectError(maintenance.replaceDocument(ada, v, old.id, { expiresAt: isoDay(400) }), 'DOCUMENT_ALREADY_REPLACED');
    await expectError(maintenance.addDocument(ada, v, { documentTypeId: await typeId('Insurance'), issuedAt: '2027-01-01', expiresAt: '2026-06-01' }), 'DOCUMENT_DATES_INVALID');
  });

  it('a vehicle in maintenance or retired cannot be assigned', async () => {
    const v = await service.create(ada, truck());
    await withDocs(v);
    await service.startMaintenance(ada, v.id);
    await expectError(service.assertAssignable('t-1', v.id), 'VEHICLE_IN_MAINTENANCE', 'KJA-123-XY is in maintenance.');
    expect(await service.assignable('t-1', {})).toEqual([]);
    await service.endMaintenance(ada, v.id);
    await expectError(service.endMaintenance(ada, v.id), 'VEHICLE_NOT_IN_MAINTENANCE');
    await service.retire(ada, v.id);
    await expectError(service.assertAssignable('t-1', v.id), 'VEHICLE_RETIRED');
    await expectError(service.startMaintenance(ada, v.id), 'VEHICLE_RETIRED');
  });

  it('never sets "on trip" by hand', async () => {
    const v = await service.create(ada, truck());
    await expectError(service.setAvailability(ada, v.id, VehicleAvailability.ON_TRIP), 'VEHICLE_ON_TRIP');
    await service.setAvailability(ada, v.id, VehicleAvailability.UNAVAILABLE);
    await expectError(service.assertAssignable('t-1', v.id), 'VEHICLE_UNAVAILABLE');
    await vehicles.update({ id: v.id }, { availability: VehicleAvailability.ON_TRIP }); // as Shipments would
    await expectError(service.retire(ada, v.id), 'VEHICLE_ON_TRIP');
  });

  it('refuses a lower odometer reading', async () => {
    const v = await service.create(ada, truck());
    await expectError(service.update(ada, v.id, { odometerKm: 45000 }), 'ODOMETER_DECREASED', 'Odometer reading 45,000 km is lower than the last reading of 52,300 km.');
    expect((await service.update(ada, v.id, { odometerKm: 53000 })).odometerKm).toBe(53000);
  });

  it('a service at 50,000 km on a 5,000 km interval sets the next one due at 55,000 km', async () => {
    const v = await service.create(ada, truck({ odometerKm: 48000 }));
    await expectError(maintenance.createSchedule(ada, v, { name: 'Oil change' }), 'SERVICE_INTERVAL_REQUIRED');
    const s = await maintenance.createSchedule(ada, v, { name: 'Oil change', intervalKm: 5000, intervalDays: 90, lastDoneAt: '2026-09-01' });
    expect(s).toMatchObject({ lastDoneKm: 48000, nextDueKm: 53000, nextDueAt: '2026-11-30' });

    const r = await maintenance.recordService(ada, v, { scheduleId: s.id, servicedAt: '2026-12-20', odometerKm: 50000, workDone: 'Oil and filter', cost: 45000 });
    expect(r).toMatchObject({ currency: 'NGN', cost: 45000 });
    expect((await maintenance.listSchedules(v))[0]).toMatchObject({ lastDoneKm: 50000, nextDueKm: 55000, nextDueAt: '2027-03-20' });
    expect((await service.get('t-1', v.id)).odometerKm).toBe(50000);
  });

  it('lists services and documents due soon', async () => {
    const v = await service.create(ada, truck({ odometerKm: 54500 }));
    await withDocs(v);
    await maintenance.addDocument(ada, v, { documentTypeId: await typeId('Roadworthiness'), expiresAt: isoDay(10) });
    await maintenance.createSchedule(ada, v, { name: 'Oil change', intervalKm: 5000, lastDoneKm: 50000 });
    await maintenance.createSchedule(ada, v, { name: 'Tyres', intervalDays: 365 });
    const due = await service.due('t-1', { days: 30, km: 1000 });
    expect(due.services.map((s) => s.name)).toEqual(['Oil change']);
    expect(due.documents.map((d) => [d.typeName, d.expired])).toEqual([['Roadworthiness', false]]);
  });

  it('limits a Lagos-only user to Lagos vehicles', async () => {
    const hq = await service.create(ada, truck({ branchId: HQ, registrationNumber: 'ABJ-1' }));
    await service.create(ada, truck());
    expect((await service.list('t-1', page, [LAG])).data.map((v) => v.registrationNumber)).toEqual(['KJA-123-XY']);
    expect((await service.list('t-1', { ...page, q: 'kja' })).total).toBe(1);
    await expectError(service.get('t-1', hq.id, [LAG]), 'VEHICLE_NOT_FOUND');
    await expectError(service.create(ada, truck({ branchId: HQ, registrationNumber: 'X2' }), [LAG]), 'BRANCH_NOT_FOUND');
  });

  describe('bulk import', () => {
    const header = 'branch,registration_number,type,make,model,year,colour,capacity,capacity_unit,ownership,odometer_km\n';
    const file = (text: string) => ({ originalname: 'vehicles.csv', buffer: Buffer.from(header + text, 'utf8') });

    it('checks each row (with branch scope) and creates the valid ones', async () => {
      const jobs = new FakeRepo({ status: BulkJobStatus.READY, successCount: 0, failedCount: 0 });
      const rows = new FakeRepo();
      const branchRepo = { find: async ({ where }: any) => branchRows.filter((b) => b.tenantId === where.tenantId) };
      const bulk = new BulkVehiclesService(new BulkJobsService(jobs as any, rows as any, { record: jest.fn() } as unknown as AuditService, { add: jest.fn() } as any), service, branchRepo as any);
      await service.create(ada, truck());

      const job = await bulk.upload(ada, file([
        'lag,lnd 456 aa,Van,Toyota,Hiace,2020,White,1.5,tonnes,leased,120000', // 2 ok
        'HQ,HQ-1,truck,,,,,,,,',          // 3 HQ not in scope
        'LAG,BAD-1,boat,,,,,,,,',          // 4 bad type
        'LAG,KJA-123-XY,truck,,,,,,,,',    // 5 taken
        'LAG,LND-456-AA,van,,,,,,,,',      // 6 duplicate in file
        'LAG,BAD-2,van,,,abc,,,,,',        // 7 bad year
      ].join('\n')), [LAG]);

      const invalid = await bulk.listRows('t-1', job.id, BulkRowStatus.INVALID);
      expect(invalid.map((r) => [r.rowNumber, r.errorCode])).toEqual([
        [3, 'BRANCH_NOT_FOUND'], [4, 'ROW_INVALID'], [5, 'REGISTRATION_TAKEN'], [6, 'ROW_DUPLICATE_IN_FILE'], [7, 'ROW_INVALID'],
      ]);
      await jobs.update({ id: job.id }, { status: BulkJobStatus.RUNNING });
      await bulk.run(ada, job, [LAG]);
      expect(await bulk.get('t-1', job.id)).toMatchObject({ successCount: 1, failedCount: 0 });
      expect(await service.findByRegistration('t-1', 'LND-456-AA')).toMatchObject({ code: 'VEH-00002', type: 'van', ownership: 'leased', year: 2020, capacity: 1.5, odometerKm: 120000 });
    });
  });
});
