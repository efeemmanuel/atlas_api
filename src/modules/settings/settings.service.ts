/**
 * SettingsService: the business profile, module switches and sector presets.
 *
 * Rules:
 *  - Who may view or change settings is checked on the routes (@RequirePermission).
 *  - A module can't be switched on before the modules it needs.
 *  - A module can't be switched off while other modules that need it are on.
 *  - Switching off never deletes data.
 *  - Every change goes to the audit log.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isPhoneNumber } from 'class-validator';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { Tenant } from '../auth/entities/tenant.entity';
import { FALLBACK_COUNTRY, MODULES, MODULE_KEYS, PRESETS, SectorPreset, dependentsOf, findCountry, findModule } from './catalog';
import { ApplyPresetDto, UpdateOrganisationDto } from './dto/settings.dto';
import { DEFAULT_OPERATIONAL_SETTINGS, OperationalSettings, OrganisationSettings } from './entities/organisation-settings.entity';
import { TenantModule } from './entities/tenant-module.entity';
import { SettingsErrors } from './settings.errors';

// Lists of valid codes built into Node (no extra package needed).
const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
const TIMEZONES = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);

@Injectable()
export class SettingsService {
  constructor(
    @InjectRepository(OrganisationSettings) private readonly orgSettings: Repository<OrganisationSettings>,
    @InjectRepository(TenantModule) private readonly tenantModules: Repository<TenantModule>,
    @InjectRepository(Tenant) private readonly tenants: Repository<Tenant>,
    private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  // ------------------------------------------------------------ organisation

  /**
   * Called by registration, inside its transaction: creates the settings row
   * with defaults taken from the business's country (e.g. NG -> NGN, Africa/Lagos).
   */
  async createDefaults(manager: EntityManager, tenantId: string, country: string, tradingName: string): Promise<void> {
    const repo = manager.getRepository(OrganisationSettings);
    await repo.save(repo.create(this.defaultsFor(tenantId, country, tradingName)));
  }

  async getOrganisation(tenantId: string): Promise<OrganisationSettings> {
    const found = await this.orgSettings.findOne({ where: { tenantId } });
    if (found) return found;

    // Businesses registered before this module existed have no row yet: create it now.
    const tenant = await this.tenants.findOneOrFail({ where: { id: tenantId } });
    return this.orgSettings.save(this.orgSettings.create(this.defaultsFor(tenantId, tenant.country, tenant.name)));
  }

  async updateOrganisation(user: AuthUser, dto: UpdateOrganisationDto): Promise<OrganisationSettings> {
    const current = await this.getOrganisation(user.tenantId);

    if (dto.currency && !CURRENCIES.has(dto.currency)) throw SettingsErrors.invalidCurrency(dto.currency);
    if (dto.timezone && !TIMEZONES.has(dto.timezone)) throw SettingsErrors.invalidTimezone(dto.timezone);

    // Drop fields that weren't sent (they can arrive as undefined), so they don't wipe saved values.
    const sent = withoutUndefined(dto);
    const { settings, address, contactPhone, ...plainFields } = sent;
    const updated: OrganisationSettings = {
      ...current,
      ...plainFields,
      // Nested objects are merged, so sending one field doesn't wipe the others.
      address: address ? { ...current.address, ...withoutUndefined(address) } : current.address,
      settings: settings ? { ...current.settings, ...withoutUndefined(settings) } : current.settings,
    };
    if (contactPhone !== undefined) {
      updated.contactPhone = this.normalisePhone(contactPhone, updated.country);
    }

    const saved = await this.orgSettings.save(updated);
    await this.audit.record({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'settings.organisation_updated',
      entityType: 'organisation_settings',
      entityId: user.tenantId,
      details: { fields: Object.keys(sent) },
    });
    return saved;
  }

  // ----------------------------------------------------------------- modules

  /** Every module with its on/off state, what it needs, and what needs it. */
  async listModules(tenantId: string) {
    const enabled = await this.enabledKeys(tenantId);
    return MODULES.map((m) => ({
      key: m.key,
      name: m.name,
      enabled: enabled.has(m.key),
      requires: m.requires,
      requiredBy: dependentsOf(m.key),
    }));
  }

  async toggleModule(user: AuthUser, key: string, enabled: boolean) {
    const module = findModule(key);
    if (!module) throw SettingsErrors.unknownModule(key);

    const on = await this.enabledKeys(user.tenantId);
    if (enabled) {
      const missing = module.requires.filter((k) => !on.has(k));
      if (missing.length) throw SettingsErrors.dependencyMissing(module.name, missing.map(nameOf));
    } else {
      const blocking = dependentsOf(key).filter((k) => on.has(k));
      if (blocking.length) throw SettingsErrors.hasDependents(module.name, blocking.map(nameOf));
    }

    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(TenantModule).upsert(
        { tenantId: user.tenantId, moduleKey: key, enabled, updatedBy: user.userId },
        ['tenantId', 'moduleKey'],
      );
      // A hand-picked set of modules no longer matches a preset.
      await manager.getRepository(OrganisationSettings).update({ tenantId: user.tenantId }, { sectorPreset: SectorPreset.CUSTOM });
    });

    await this.audit.record({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: enabled ? 'settings.module_enabled' : 'settings.module_disabled',
      entityType: 'module',
      details: { module: key },
    });
    return this.listModules(user.tenantId);
  }

  /** Switches on exactly the preset's modules and switches the rest off (no data is deleted). */
  async applyPreset(user: AuthUser, { preset }: ApplyPresetDto) {
    await this.getOrganisation(user.tenantId); // make sure the settings row exists
    const wanted = new Set(PRESETS[preset]);

    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(TenantModule).upsert(
        MODULE_KEYS.map((key) => ({ tenantId: user.tenantId, moduleKey: key, enabled: wanted.has(key), updatedBy: user.userId })),
        ['tenantId', 'moduleKey'],
      );
      await manager.getRepository(OrganisationSettings).update({ tenantId: user.tenantId }, { sectorPreset: preset });
    });

    await this.audit.record({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'settings.preset_applied',
      entityType: 'organisation_settings',
      entityId: user.tenantId,
      details: { preset },
    });
    return this.listModules(user.tenantId);
  }

  /** Used by ModuleGuard on routes marked @RequireModule(). */
  /** The business's yes/no rules, with defaults for keys added after it registered. */
  async getOperational(tenantId: string): Promise<OperationalSettings> {
    return { ...DEFAULT_OPERATIONAL_SETTINGS, ...(await this.getOrganisation(tenantId)).settings };
  }

  /**
   * Refuses a direct route when the business requires a maker-checker handover for that step.
   * The handover itself calls the services' *In methods, which don't come through here.
   */
  async assertNoCheckRequired(tenantId: string, step: 'checkProduction' | 'checkTransferDispatch' | 'checkTransferReceive' | 'checkShipmentLoading') {
    if ((await this.getOperational(tenantId))[step]) throw SettingsErrors.checkRequired();
  }

  async isModuleEnabled(tenantId: string, key: string): Promise<boolean> {
    return this.tenantModules.exists({ where: { tenantId, moduleKey: key, enabled: true } });
  }

  // ----------------------------------------------------------------- helpers

  private async enabledKeys(tenantId: string): Promise<Set<string>> {
    const rows = await this.tenantModules.find({ where: { tenantId, enabled: true } });
    return new Set(rows.map((r) => r.moduleKey));
  }

  private defaultsFor(tenantId: string, countryCode: string, tradingName: string): Partial<OrganisationSettings> {
    const c = findCountry(countryCode) ?? FALLBACK_COUNTRY;
    return {
      tenantId,
      tradingName,
      country: countryCode,
      currency: c.currency,
      timezone: c.timezone,
      dateFormat: c.dateFormat,
      language: 'en',
      address: {},
      sectorPreset: SectorPreset.CUSTOM,
      settings: { ...DEFAULT_OPERATIONAL_SETTINGS },
    };
  }

  /**
   * Turns local or international input into one format:
   * "0803 123 4567" and "+234 803 123 4567" both become "+2348031234567" for Nigeria.
   * An empty string clears the number.
   */
  normalisePhone(raw: string, countryCode: string): string | null {
    if (raw.trim() === '') return null;
    const prefix = findCountry(countryCode)?.phonePrefix ?? '';
    let n = raw.replace(/[\s\-().]/g, '');
    if (n.startsWith('00')) n = `+${n.slice(2)}`;
    else if (n.startsWith('0') && prefix) n = `+${prefix}${n.slice(1)}`;

    if (!n.startsWith('+') || !isPhoneNumber(n)) {
      throw SettingsErrors.invalidPhone(countryCode === 'NG' ? '0803 123 4567' : `+${prefix || '1'} followed by your number`);
    }
    return n;
  }
}

const nameOf = (key: string) => findModule(key)?.name ?? key;

/** Removes keys whose value is undefined (fields the client didn't send). */
function withoutUndefined<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}
