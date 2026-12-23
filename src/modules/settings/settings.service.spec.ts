/**
 * Unit tests for SettingsService, with small in-memory repositories instead of Postgres.
 */
import { HttpException } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { MODULES, PRESETS, SectorPreset } from './catalog';
import { OrganisationSettings } from './entities/organisation-settings.entity';
import { TenantModule } from './entities/tenant-module.entity';
import { SettingsService } from './settings.service';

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
  let modules: FakeRepo;
  let audit: { record: jest.Mock };
  let service: SettingsService;

  beforeEach(async () => {
    org = new FakeRepo(['tenantId']);
    modules = new FakeRepo(['tenantId', 'moduleKey']);
    const tenants = new FakeRepo(['id']);
    tenants.rows.push({ id: 't-1', name: 'Chi Foods Ltd', country: 'NG' });
    audit = { record: jest.fn() };

    const byEntity = new Map<unknown, FakeRepo>([[OrganisationSettings, org], [TenantModule, modules]]);
    const manager = { getRepository: (cls: unknown) => byEntity.get(cls) };
    const dataSource = { transaction: (work: any) => work(manager) };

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

    it('merges nested settings instead of wiping them', async () => {
      const s = await service.updateOrganisation(owner, { settings: { allowBackorders: true, allowNegativeStock: undefined } });
      expect(s.settings).toEqual({ allowNegativeStock: false, allowBackorders: true, proofOfDeliveryRequired: true, proofMethod: 'code', deliveryLinkHours: 48, checkProduction: false, checkTransferDispatch: false, checkTransferReceive: false, checkShipmentLoading: false });
    });
  });

  // --------------------------------------------------------------- modules
  describe('modules', () => {
    it('refuses to switch on Inventory before Products and Locations', async () => {
      await expectError(service.toggleModule(owner, 'inventory', true), 'MODULE_DEPENDENCY_MISSING');
    });

    it('switches on a module once what it needs is on', async () => {
      await enable('products', 'locations');
      const list = await service.toggleModule(owner, 'inventory', true);
      expect(list.find((m) => m.key === 'inventory')?.enabled).toBe(true);
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'settings.module_enabled' }));
    });

    it('refuses to switch off Inventory while Transfers is on', async () => {
      await enable('products', 'locations', 'inventory', 'transfers');
      await expectError(service.toggleModule(owner, 'inventory', false), 'MODULE_HAS_DEPENDENTS');
    });

    it('switching off keeps the row (no data deleted) and back on restores it', async () => {
      await enable('products', 'locations', 'inventory', 'transfers');
      await service.toggleModule(owner, 'transfers', false);
      expect(await service.isModuleEnabled('t-1', 'transfers')).toBe(false);
      expect(modules.rows.find((r) => r.moduleKey === 'transfers')).toBeDefined();
      await service.toggleModule(owner, 'transfers', true);
      expect(await service.isModuleEnabled('t-1', 'transfers')).toBe(true);
    });

    it('rejects an unknown module', async () => {
      await expectError(service.toggleModule(owner, 'teleport', true), 'MODULE_NOT_FOUND');
    });

    it('marks the business as "custom" after a manual switch', async () => {
      await service.applyPreset(owner, { preset: SectorPreset.TRANSPORT });
      await service.toggleModule(owner, 'products', true);
      expect((await service.getOrganisation('t-1')).sectorPreset).toBe(SectorPreset.CUSTOM);
    });
  });

  // --------------------------------------------------------------- presets
  describe('presets', () => {
    it('switches on exactly the preset modules and records the preset', async () => {
      await enable('suppliers'); // not in the transport preset: should be switched off
      const list = await service.applyPreset(owner, { preset: SectorPreset.TRANSPORT });
      expect(list.filter((m) => m.enabled).map((m) => m.key).sort()).toEqual([...PRESETS.transport].sort());
      expect((await service.getOrganisation('t-1')).sectorPreset).toBe(SectorPreset.TRANSPORT);
    });

    it('every preset respects the module dependency rules', () => {
      for (const [preset, keys] of Object.entries(PRESETS)) {
        for (const key of keys) {
          const missing = MODULES.find((m) => m.key === key)!.requires.filter((r) => !keys.includes(r));
          expect({ preset, key, missing }).toEqual({ preset, key, missing: [] });
        }
      }
    });
  });
});
