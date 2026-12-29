/**
 * Unit tests for SettingsService, with small in-memory repositories instead of Postgres.
 */
import { HttpException } from '@nestjs/common';
import { readdirSync, readFileSync } from 'fs';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { DEFAULT_OPERATIONAL_SETTINGS, OrganisationSettings } from './entities/organisation-settings.entity';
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

describe('SettingsService', () => {
  let org: FakeRepo;
  let audit: { record: jest.Mock };
  let service: SettingsService;
  /** Currencies of what the business recorded. */
  let recorded: string[] = [];
  /** Money of the door that isn't settled. */
  let open: Record<string, number> = {};

  beforeEach(async () => {
    org = new FakeRepo(['tenantId']);
    const tenants = new FakeRepo(['id']);
    tenants.rows.push({ id: 't-1', name: 'Chi Foods Ltd', country: 'NG' });
    audit = { record: jest.fn() };

    const byEntity = new Map<unknown, FakeRepo>([[OrganisationSettings, org]]);
    const manager: any = { getRepository: (cls: unknown) => byEntity.get(cls), query: (sql: string) => dataSource.query(sql) };
    const dataSource = { transaction: (work: any) => work(manager), query: async (sql: string) => (/fee_from|delivered|requests/.test(sql) ? [open] : recorded.map((currency) => ({ currency }))) };
    recorded = [];
    open = {};

    service = new SettingsService(org as any, tenants as any, dataSource as any, audit as unknown as AuditService);
    await service.createDefaults(manager as any, 't-1', 'NG', 'Chi Foods Ltd');
  });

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

    it('takes no money at the door any more only once all of it is settled', async () => {
      await service.updateOrganisation(owner, { settings: { feeFrom: 'receiver' } });
      open = { deliveries: 2, riders: 1 };
      const refused: any = await service.updateOrganisation(owner, { settings: { cashAtDoor: false } }).catch((e) => e.getResponse());
      expect(refused).toMatchObject({ code: 'CASH_STILL_OPEN', message: 'Settle this first, then switch it off: 2 deliveries still to collect money for, 1 rider with cash.' });
      open = {};
      expect((await service.updateOrganisation(owner, { settings: { cashAtDoor: false } })).settings).toMatchObject({ cashAtDoor: false, feeFrom: 'client' });
      expect((await service.updateOrganisation(owner, { settings: { cashAtDoor: true } })).settings).toMatchObject({ cashAtDoor: true });
    });

    it('changes what a business delivers only while nothing is open, and the rest follows', async () => {
      open = { deliveries: 1 };
      await expectError(service.updateOrganisation(owner, { settings: { delivers: 'own' } }), 'DELIVERS_STILL_OPEN');
      open = {};
      expect((await service.updateOrganisation(owner, { settings: { delivers: 'own' } })).settings).toMatchObject({ delivers: 'own', tellReceivers: true, clientPages: false });
      expect((await service.updateOrganisation(owner, { settings: { delivers: 'others' } })).settings).toMatchObject({ delivers: 'others', clientPages: true });
    });

    it('merges nested settings instead of wiping them', async () => {
      const s = await service.updateOrganisation(owner, { settings: { tellArrivals: false, stopMinutes: undefined } });
      expect(s.settings).toEqual({ ...DEFAULT_OPERATIONAL_SETTINGS, proofMethod: 'signature', tellArrivals: false });
    });
  });
});
