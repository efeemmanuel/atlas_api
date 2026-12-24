/**
 * PartnersService and bulk partner import tests, using small in-memory repositories.
 */
import { HttpException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { FindOperator } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { BulkJobStatus, BulkRowStatus } from '../../common/bulk/bulk-job.entity';
import { BulkJobsService } from '../../common/bulk/bulk-jobs.service';
import { SettingsService } from '../settings/settings.service';
import { BulkPartnersService } from './bulk/bulk-partners.service';
import { AddressType, Partner, PartnerAddress, PartnerStatus, PartnerType } from './entities/partner.entity';
import { PartnersService } from './partners.service';

function matches(row: any, where: any = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v instanceof FindOperator) {
      const val: any = (v as any).value;
      if (v.type === 'in') return val.includes(row[k]);
      if (v.type === 'not') return row[k] !== val;
      if (v.type === 'ilike') return String(row[k] ?? '').toLowerCase().includes(String(val).replace(/[%\\]/g, '').toLowerCase());
      throw new Error(`unsupported operator ${v.type}`);
    }
    return row[k] === v;
  });
}

let clock = 0;
class FakeRepo {
  count = async ({ where }: any) => (await this.find({ where } as any)).length;
  rows: any[] = [];
  constructor(private readonly defaults: object = {}) {}
  create = (d: any) => ({ ...this.defaults, ...d });
  save = async (d: any) => {
    if (!d.id) { d.id = randomUUID(); d.createdAt = new Date(++clock); this.rows.push(d); }
    return d;
  };
  insert = async (rows: any[]) => rows.forEach((r) => this.rows.push({ id: randomUUID(), errorCode: null, errorMessage: null, ...r }));
  find = async (o: any = {}) => this.filter(o.where).sort((a, b) => (a.rowNumber ?? 0) - (b.rowNumber ?? 0)).slice(0, o.take ?? Infinity);
  findOne = async (o: any) => this.filter(o.where).sort((a, b) => a.createdAt - b.createdAt)[0] ?? null;
  exists = async (o: any) => this.filter(o.where).length > 0;
  findAndCount = async (o: any) => { const r = this.filter(o.where); return [r, r.length]; };
  update = async (where: any, patch: any) => { const hits = this.filter(where); hits.forEach((r) => Object.assign(r, patch)); return { affected: hits.length }; };
  delete = async (where: any) => { this.rows = this.rows.filter((r) => !matches(r, where)); };
  private filter(where: any) {
    const ors = Array.isArray(where) ? where : [where];
    return this.rows.filter((r) => ors.some((w) => matches(r, w)));
  }
}

async function expectError(p: Promise<unknown>, code: string) {
  const err = await p.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getResponse()).toMatchObject({ code });
}

const ada = { userId: 'u-ada', tenantId: 't-1', email: 'ada@chifoods.com' };
const kofi = { userId: 'u-kofi', tenantId: 't-2', email: 'kofi@haulage.com.gh' };
const ngozi = { name: 'Mama Ngozi Stores', isCustomer: true, phone: '0803 123 4567' };

describe('PartnersService', () => {
  let partners: FakeRepo, addresses: FakeRepo, branches: FakeRepo;
  let enabled: Record<string, string[]>;
  let service: PartnersService;
  let settings: any;

  beforeEach(() => {
    partners = new FakeRepo({ status: PartnerStatus.ACTIVE, type: PartnerType.BUSINESS });
    addresses = new FakeRepo();
    branches = new FakeRepo();
    branches.rows.push({ id: 'b-lag', tenantId: 't-1', code: 'LAG' });
    enabled = { 't-1': ['customers', 'suppliers'], 't-2': ['customers'] };

    const counters = new Map<string, number>();
    const sequences = {
      next: async (t: string, prefix: string) => {
        const n = (counters.get(t + prefix) ?? 0) + 1;
        counters.set(t + prefix, n);
        return `${prefix}-${String(n).padStart(5, '0')}`;
      },
    };
    settings = {
      isModuleEnabled: async (t: string, key: string) => enabled[t]?.includes(key) ?? false,
      getOrganisation: async (t: string) => ({ country: t === 't-2' ? 'GH' : 'NG' }),
      normalisePhone: SettingsService.prototype.normalisePhone,
    };
    const byEntity = new Map<unknown, FakeRepo>([[Partner, partners], [PartnerAddress, addresses]]);
    const dataSource = { transaction: (work: any) => work({ getRepository: (cls: unknown) => byEntity.get(cls) }) };

    service = new PartnersService(
      partners as any, addresses as any, branches as any, dataSource as any, sequences as any, settings,
      { record: jest.fn() } as unknown as AuditService, { changed: jest.fn() } as any,
    );
  });

  it('gives codes per business: CUS for customers, SUP for suppliers only', async () => {
    expect((await service.create(ada, ngozi)).code).toBe('CUS-00001');
    expect((await service.create(ada, { name: 'Golden Grains', isSupplier: true })).code).toBe('SUP-00001');
    expect((await service.create(ada, { name: 'Both Ltd', isCustomer: true, isSupplier: true })).code).toBe('CUS-00002');
    expect((await service.create(kofi, { name: 'Accra Mart', isCustomer: true })).code).toBe('CUS-00001');
  });

  it('keeps how a customer wants delivery updates, when added and when changed', async () => {
    const saved = await service.create(ada, { ...ngozi, updatesBy: 'whatsapp' } as never);
    expect(saved.updatesBy).toBe('whatsapp');
    expect((await service.update(ada, saved.id, { updatesBy: 'none' })).updatesBy).toBe('none');
    expect((await service.update(ada, saved.id, { updatesBy: null })).updatesBy).toBeNull();
  });

  it('needs at least one role, and the matching module switched on', async () => {
    await expectError(service.create(ada, { name: 'Nobody' }), 'PARTNER_ROLE_REQUIRED');
    await expectError(service.create(kofi, { name: 'Ghana Supplier', isSupplier: true }), 'MODULE_DISABLED');
    enabled['t-2'] = [];
    await expectError(service.list('t-2', { page: 1, limit: 20 }), 'MODULE_DISABLED');
  });

  it('warns about a duplicate phone, and saves when confirmed', async () => {
    const first = await service.create(ada, ngozi);
    expect(first.phone).toBe('+2348031234567');
    const err = await service.create(ada, { name: 'Ngozi Again', isCustomer: true, phone: '+234 803 123 4567' }).catch((e) => e);
    expect(err.getResponse()).toMatchObject({
      code: 'PARTNER_POSSIBLE_DUPLICATE',
      message: 'Mama Ngozi Stores already uses +2348031234567. Save anyway?',
    });
    await expect(service.create(ada, { name: 'Ngozi Again', isCustomer: true, phone: '08031234567', confirmDuplicate: true })).resolves.toBeTruthy();
    // Another business can use the same phone freely.
    await expect(service.create(kofi, { name: 'Ngozi Ghana', isCustomer: true, phone: '+2348031234567' })).resolves.toBeTruthy();
  });

  it('keeps one default address per type', async () => {
    const p = await service.create(ada, {
      ...ngozi,
      addresses: [
        { type: AddressType.DELIVERY, line1: '14 Allen Avenue', label: 'Ikeja shop' },
        { type: AddressType.DELIVERY, line1: '3 Broad Street', label: 'Marina shop' },
        { type: AddressType.BILLING, line1: '14 Allen Avenue' },
      ],
    });
    const defaults = () => addresses.rows.filter((a) => a.isDefault).map((a) => `${a.type}:${a.label ?? '-'}`).sort();
    expect(defaults()).toEqual(['billing:-', 'delivery:Ikeja shop']);
    expect(p.addresses[0].country).toBe('NG'); // the business's country by default

    const marina = addresses.rows.find((a) => a.label === 'Marina shop');
    await service.updateAddress(ada, p.id, marina.id, { isDefault: true });
    expect(defaults()).toEqual(['billing:-', 'delivery:Marina shop']);

    await service.removeAddress(ada, p.id, marina.id);
    expect(defaults()).toEqual(['billing:-', 'delivery:Ikeja shop']); // the remaining one takes over
  });

  it('refuses inactive customers and non-suppliers for later modules', async () => {
    const c = await service.create(ada, ngozi);
    await expect(service.assertActiveCustomer('t-1', c.id)).resolves.toBeTruthy();
    await expectError(service.assertActiveSupplier('t-1', c.id), 'PARTNER_NOT_SUPPLIER');
    await service.deactivate(ada, c.id);
    await expectError(service.assertActiveCustomer('t-1', c.id), 'PARTNER_INACTIVE');
    await expectError(service.deactivate(ada, c.id), 'PARTNER_ALREADY_INACTIVE');
  });

  it("hides suppliers while the Suppliers module is off, and other businesses' partners", async () => {
    const s = await service.create(ada, { name: 'Golden Grains', isSupplier: true });
    await service.create(ada, ngozi);
    enabled['t-1'] = ['customers'];
    expect((await service.list('t-1', { page: 1, limit: 20 })).data.map((p) => p.name)).toEqual(['Mama Ngozi Stores']);
    await expectError(service.get('t-1', s.id), 'PARTNER_NOT_FOUND');
    await expectError(service.get('t-2', s.id), 'PARTNER_NOT_FOUND');
  });

  it('checks the home branch belongs to the business', async () => {
    await expectError(service.create(kofi, { name: 'X', isCustomer: true, branchId: 'b-lag' }), 'BRANCH_NOT_FOUND');
    await expect(service.create(ada, { ...ngozi, branchId: 'b-lag' })).resolves.toMatchObject({ branchId: 'b-lag' });
  });

  describe('bulk import', () => {
    let jobs: FakeRepo, rows: FakeRepo, bulk: BulkPartnersService;
    const header = 'name,is_customer,is_supplier,type,tier,contact_person,email,phone,tax_id,branch,notes,delivery_line1,delivery_city,delivery_state,delivery_contact_name,delivery_contact_phone,allow_duplicate\n';
    const file = (text: string) => ({ originalname: 'customers.csv', buffer: Buffer.from(header + text, 'utf8') });

    beforeEach(async () => {
      jobs = new FakeRepo({ status: BulkJobStatus.READY, successCount: 0, failedCount: 0 });
      rows = new FakeRepo();
      bulk = new BulkPartnersService(new BulkJobsService(jobs as any, rows as any, { record: jest.fn() } as unknown as AuditService, { add: jest.fn() } as any), service, settings, branches as any);
      await service.create(ada, ngozi);
    });

    it('checks each row, then creates the valid ones with their delivery address', async () => {
      const job = await bulk.upload(ada, file([
        'Bisi Provisions,yes,no,,Retailer,,bisi@shop.ng,0805 111 2222,,lag,,7 Ojuelegba Rd,Surulere,Lagos,Bisi,0805 111 2222,no', // 2 ok
        'Nobody Ltd,no,no,,,,,,,,,,,,,,',                         // 3 no role
        'Bad Email,yes,,,,,not-an-email,,,,,,,,,,',              // 4 bad email
        'Ngozi Copy,yes,,,,,,08031234567,,,,,,,,,',              // 5 duplicate of existing
        'Ngozi Copy 2,yes,,,,,,08031234567,,,,,,,,,yes',         // 6 allowed duplicate
        'Kano Depot,yes,,,,,,,,KAN,,,,,,,',                      // 7 unknown branch
        'Bisi Twin,yes,,,,,bisi@shop.ng,,,,,,,,,,',              // 8 duplicate in file
        'Bad Tier,yes,,,boss,,,,,,,,,,,,',                       // 9 bad tier
      ].join('\n')));

      const invalid = await bulk.listRows('t-1', job.id, BulkRowStatus.INVALID);
      expect(invalid.map((r) => [r.rowNumber, r.errorCode])).toEqual([
        [3, 'PARTNER_ROLE_REQUIRED'], [4, 'ROW_INVALID'], [5, 'PARTNER_POSSIBLE_DUPLICATE'],
        [7, 'BRANCH_NOT_FOUND'], [8, 'ROW_DUPLICATE_IN_FILE'], [9, 'ROW_INVALID'],
      ]);
      expect(job.validRows).toBe(2);

      await jobs.update({ id: job.id }, { status: BulkJobStatus.RUNNING });
      await bulk.run(ada, job);
      expect(await bulk.get('t-1', job.id)).toMatchObject({ status: BulkJobStatus.COMPLETED, successCount: 2, failedCount: 0 });

      const bisi = partners.rows.find((p) => p.name === 'Bisi Provisions');
      expect(bisi).toMatchObject({ code: 'CUS-00002', tier: 'retailer', branchId: 'b-lag', phone: '+2348051112222' });
      expect(addresses.rows.find((a) => a.partnerId === bisi.id)).toMatchObject({ type: 'delivery', city: 'Surulere', isDefault: true });
    });
  });
});
