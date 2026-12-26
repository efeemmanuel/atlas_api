/**
 * Unit tests for SettingsService, with small in-memory repositories instead of Postgres.
 */
import { SAFETY_ITEMS, BORDER_PAPERS } from './entities/organisation-settings.entity';
import { HttpException } from '@nestjs/common';
import { readdirSync, readFileSync } from 'fs';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { OrganisationSettings } from './entities/organisation-settings.entity';
import { TenantModule } from './entities/tenant-module.entity';
import { IN_CURRENCY, SettingsService } from './settings.service';

// ------------------------------------------------------------ in-memory repositories

const matches = (row: any, where: any) => Object.entries(where).every(([k, v]) => row[k] === v);

class FakeRepo {
  rows: any[] = [];
  constructor(private keys: string[]) {}
  create(data: object) { return { ...data }; }
  private same(a: any, b: any) { return this.keys.every((k) => a[k] === b[k]); }
  async save(row: any) {
    const existing = this.rows.find((r) => this.same(r, row));
    if (existing) return Object.assign(existing, row);
    this.rows.push(row);
    return row;
  }
  async upsert(data: any, _conflict: string[]) { for (const row of [data].flat()) await this.save({ ...row }); }
  async findOne({ where }: any) { return this.rows.find((r) => matches(r, where)) ?? null; }
  async findOneOrFail({ where }: any) { const r = await this.findOne({ where }); if (!r) throw new Error('not found'); return r; }
  async find({ where }: any) { return this.rows.filter((r) => matches(r, where)); }
  async exists({ where }: any) { return this.rows.some((r) => matches(r, where)); }
  async update(where: any, changes: object) { this.rows.filter((r) => matches(r, where)).forEach((r) => Object.assign(r, changes)); }
}

const owner: AuthUser = { userId: 'u-owner', tenantId: 't-1', email: 'ada@chifoods.com' };
const staff: AuthUser = { userId: 'u-staff', tenantId: 't-1', email: 'obi@chifoods.com' };

async function expectError(promise: Promise<unknown>, code: string) {
  const err = await promise.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getResponse()).toMatchObject({ code });
}

const TRIP_DEFAULTS = { safetyCheck: false, safetyItems: SAFETY_ITEMS, sealTrucks: false, countTwice: false, borderPapers: BORDER_PAPERS, freeWaitMinutes: 60, waitPrice: 0, fuelExtraPercent: 25, returnKm: 50, eveningSummary: false, eveningAt: 19 };

describe('SettingsService', () => {
  let org: FakeRepo;
  let modules: FakeRepo;
  let audit: { record: jest.Mock };
  let service: SettingsService;
  /** Currencies of what the business recorded. */
  let recorded: string[] = [];

  beforeEach(async () => {
    org = new FakeRepo(['tenantId']);
    modules = new FakeRepo(['tenantId', 'moduleKey']);
    const tenants = new FakeRepo(['id']);
    tenants.rows.push({ id: 't-1', name: 'Chi Foods Ltd', country: 'NG' });
    audit = { record: jest.fn() };

    const byEntity = new Map<unknown, FakeRepo>([[OrganisationSettings, org], [TenantModule, modules]]);
    const manager = { getRepository: (cls: unknown) => byEntity.get(cls) };
    const dataSource = { transaction: (work: any) => work(manager), query: async () => recorded.map((currency) => ({ currency })) };
    recorded = [];

    service = new SettingsService(org as any, modules as any, tenants as any, dataSource as any, audit as unknown as AuditService);
    await service.createDefaults(manager as any, 't-1', 'NG', 'Chi Foods Ltd');
  });

  const enable = (...keys: string[]) => Promise.all(keys.map((k) => modules.save({ tenantId: 't-1', moduleKey: k, enabled: true })));

  // ---------------------------------------------------------- organisation
  describe('organisation', () => {
    it('fills defaults from the country at registration', async () => {
      const s = await service.getOrganisation('t-1');
      expect(s).toMatchObject({ currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', tradingName: 'Chi Foods Ltd' });
    });

    it('uses safe fallbacks for a country not in the list yet', async () => {
      await service.createDefaults({ getRepository: () => org } as any, 't-2', 'BR', 'Rio Ltda');
      expect(org.rows.find((r) => r.tenantId === 't-2')).toMatchObject({ currency: 'USD', timezone: 'UTC' });
    });

    it('creates the settings row on first read for businesses registered earlier', async () => {
      org.rows = [];
      expect((await service.getOrganisation('t-1')).currency).toBe('NGN');
    });

    it('saves local and international phone formats as the same number', async () => {
      const a = await service.updateOrganisation(owner, { contactPhone: '0803 123 4567' });
      expect(a.contactPhone).toBe('+2348031234567');
      const b = await service.updateOrganisation(owner, { contactPhone: '+234 803 123 4567' });
      expect(b.contactPhone).toBe('+2348031234567');
    });

    it('does not wipe saved values when a field arrives as undefined', async () => {
      const s = await service.updateOrganisation(owner, { country: undefined, currency: undefined, contactPhone: '0803 123 4567' });
      expect(s).toMatchObject({ country: 'NG', currency: 'NGN', contactPhone: '+2348031234567' });
    });

    it('rejects an invalid phone number', async () => {
      await expectError(service.updateOrganisation(owner, { contactPhone: '12345' }), 'INVALID_PHONE');
    });

    it('rejects an unknown currency and time zone', async () => {
      await expectError(service.updateOrganisation(owner, { currency: 'NGX' }), 'INVALID_CURRENCY');
      await expectError(service.updateOrganisation(owner, { timezone: 'Africa/Atlantis' }), 'INVALID_TIMEZONE');
    });

    it('keeps the currency once something was recorded in it', async () => {
      expect(await service.updateOrganisation(owner, { currency: 'USD' })).toMatchObject({ currency: 'USD' });
      recorded = ['USD'];
      await expectError(service.updateOrganisation(owner, { currency: 'NGN', country: 'NG' }), 'CURRENCY_IN_USE');
      expect(await service.updateOrganisation(owner, { currency: 'USD', tradingName: 'Chi Foods' })).toMatchObject({ currency: 'USD', tradingName: 'Chi Foods' });
    });

    it('knows every record with a currency', () => {
      const root = `${__dirname}/..`;
      const files = readdirSync(root, { recursive: true }).map(String).filter((f) => /\.entity\.ts$/.test(f) && !/^(platform|billing|settings)[\\/]/.test(f));
      const tables = files.flatMap((f) => readFileSync(`${root}/${f}`, 'utf8').split(/^@Entity\(/m).slice(1)).filter((c) => /\bcurrency: string;/.test(c)).map((c) => c.match(/'(\w+)'/)![1]);
      expect(tables.sort()).toEqual([...IN_CURRENCY].sort());
    });

    it('merges nested settings instead of wiping them', async () => {
      const s = await service.updateOrganisation(owner, { settings: { allowBackorders: true, allowNegativeStock: undefined } });
      expect(s.settings).toEqual({ allowNegativeStock: false, allowBackorders: true, proofOfDeliveryRequired: true, proofMethod: 'signature', deliveryLinkHours: 48, lostSignalHours: 2, stopMinutes: 30, offRouteKm: 2, askDriverMinutes: 10, tellArrivals: true, deliveriesUntil: 18, ...TRIP_DEFAULTS, feeFrom: 'client', teamSize: null, approvals: 'auto', cashSecondCountFrom: 0, fixedPrices: false, codeToCustomer: false, customerUpdates: false, customerUpdatesBy: ['email'], customerUpdatesWhen: ['ready', 'on_the_way', 'delayed', 'nearby', 'delivered', 'failed'], customerUpdatesEvery: 0 });
    });
  });

  // --------------------------------------------------------------- modules
  it('setModules switches on exactly the given features and keeps the rows of the rest', async () => {
    await enable('suppliers');
    await service.setModules({ getRepository: () => modules } as any, 't-1', ['fleet', 'shipments'], 'p-1');
    expect((await service.listModules('t-1')).filter((m) => m.enabled).map((m) => m.key)).toEqual(['fleet', 'shipments']);
    expect(modules.rows.find((r) => r.moduleKey === 'suppliers')).toMatchObject({ enabled: false });
  });
});
