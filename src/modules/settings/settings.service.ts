/**
 * SettingsService: the business profile, and the features and limits it has.
 *
 * Rules:
 *  - Who may view or change settings is checked on the routes (@RequirePermission).
 *  - Features, packs, plans and limits are set only by the platform admin (modules/platform). The business sees them.
 *  - Switching off never deletes data.
 *  - Every change goes to the audit log.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isPhoneNumber } from 'class-validator';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { oncePerRequest } from '../../common/request-cache';
import { Tenant } from '../auth/entities/tenant.entity';
import { FALLBACK_COUNTRY, MODULES, MODULE_KEYS, SectorPreset, dependentsOf, findCountry, modelNames } from './catalog';
import { UpdateAppearanceDto, UpdateOrganisationDto } from './dto/settings.dto';
import { DEFAULT_OPERATIONAL_SETTINGS, OperationalSettings, OrganisationSettings } from './entities/organisation-settings.entity';
import { extrasOf, SCENE_PACKS, THEMES } from './extras';
import { TenantModule } from './entities/tenant-module.entity';
import { SettingsErrors } from './settings.errors';

// Lists of valid codes built into Node (no extra package needed).
const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
const TIMEZONES = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);

const NO_RECORDS = { checkProduction: false, checkTransferDispatch: false, checkTransferReceive: false, checkShipmentLoading: false, lossReports: false } as const;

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

  getOrganisation(tenantId: string): Promise<OrganisationSettings> {
    return oncePerRequest(`organisation:${tenantId}`, () => this.findOrganisation(tenantId));
  }

  private async findOrganisation(tenantId: string): Promise<OrganisationSettings> {
    const found = await this.orgSettings.findOne({ where: { tenantId } });
    if (found) return found;

    // Businesses registered before this module existed have no row yet: create it now.
    const tenant = await this.tenants.findOneOrFail({ where: { id: tenantId } });
    return this.orgSettings.save(this.orgSettings.create(this.defaultsFor(tenantId, tenant.country, tenant.name)));
  }

  async updateOrganisation(user: AuthUser, dto: UpdateOrganisationDto & UpdateAppearanceDto): Promise<OrganisationSettings> {
    const current = await this.getOrganisation(user.tenantId);

    if (dto.theme && dto.theme !== current.theme && !(await this.themesFor(user.tenantId)).includes(dto.theme)) throw SettingsErrors.themeNotInPlan();
    if (dto.scenePack && dto.scenePack !== current.scenePack && !(await this.scenePacksFor(user.tenantId)).includes(dto.scenePack)) throw SettingsErrors.scenePackNotInPlan();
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

    const rules = changedRules({ ...DEFAULT_OPERATIONAL_SETTINGS, ...current.settings }, { ...DEFAULT_OPERATIONAL_SETTINGS, ...updated.settings });
    const saved = await this.orgSettings.save(updated);
    await this.audit.record({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'settings.organisation_updated',
      entityType: 'organisation_settings',
      entityId: user.tenantId,
      details: { fields: Object.keys(sent), ...(Object.keys(rules).length && { rules }) },
    });
    return saved;
  }

  // ----------------------------------------------------------------- modules

  /** Every module with its on/off state, what it needs, and what needs it. */
  async listModules(tenantId: string) {
    const enabled = await this.enabledModules(tenantId);
    return MODULES.map((m) => ({
      key: m.key,
      name: m.name,
      enabled: enabled.has(m.key),
      requires: m.requires,
      requiredBy: dependentsOf(m.key),
    }));
  }

  /** Exactly these features on, the rest off. No data is deleted. Only modules/platform calls this. */
  async setModules(manager: EntityManager, tenantId: string, on: string[], by: string | null) {
    await manager.getRepository(TenantModule).upsert(
      MODULE_KEYS.map((key) => ({ tenantId, moduleKey: key, enabled: on.includes(key), updatedBy: by })),
      ['tenantId', 'moduleKey'],
    );
  }

  /** What the platform admin gave this business: its packs, plan and limits, and how much of them is used. */
  async getPlan(tenantId: string) {
    const [row] = await this.dataSource.query(
      `SELECT (SELECT coalesce(array_agg(p.name ORDER BY p.position), '{}') FROM sector_packs p WHERE p.id = ANY(s.pack_ids)) AS packs,
              l.name AS plan, s.models,
              CASE WHEN s.limits ? 'themes' THEN s.limits->'themes' ELSE to_jsonb(l.themes) END AS themes,
              CASE WHEN s.limits ? 'scenePacks' THEN s.limits->'scenePacks' ELSE to_jsonb(l.scene_packs) END AS "scenePacks",
              coalesce(s.limits->'extras', '[]') AS extras,
              CASE WHEN s.limits ? 'maxUsers' THEN (s.limits->>'maxUsers')::int ELSE l.max_users END AS "maxUsers",
              CASE WHEN s.limits ? 'maxBranches' THEN (s.limits->>'maxBranches')::int ELSE l.max_branches END AS "maxBranches",
              (SELECT count(*) FROM users u WHERE u.tenant_id = t.id AND u.status <> 'deactivated')::int
                + (SELECT count(*) FROM invitations i WHERE i.tenant_id = t.id AND i.status = 'pending' AND i.expires_at > now())::int AS users,
              (SELECT count(*) FROM branches b WHERE b.tenant_id = t.id AND b.status = 'active')::int AS branches
         FROM tenants t LEFT JOIN tenant_setups s ON s.tenant_id = t.id LEFT JOIN plans l ON l.id = s.plan_id
        WHERE t.id = $1`,
      [tenantId],
    );
    const extras: string[] = row?.extras ?? [];
    // jsonb null (no limit) and an extra on top of a list.
    const plus = (list: string[] | null | undefined, kind: 'theme' | 'scene') => (list ? [...new Set([...list, ...extrasOf(extras, kind)])] : null);
    return { packs: (row?.packs ?? []) as string[], models: modelNames(row?.models), plan: (row?.plan ?? null) as string | null, themes: plus(row?.themes, 'theme'), scenePacks: plus(row?.scenePacks, 'scene'), extras, maxUsers: row?.maxUsers ?? null, maxBranches: row?.maxBranches ?? null, users: row?.users ?? 0, branches: row?.branches ?? 0 };
  }

  /** The themes this business can choose from. */
  async themesFor(tenantId: string): Promise<string[]> {
    const { themes } = await this.getPlan(tenantId);
    return THEMES.filter((t) => !themes || themes.includes(t));
  }

  /** The 3D packs this business can choose from. */
  async scenePacksFor(tenantId: string): Promise<string[]> {
    const { scenePacks } = await this.getPlan(tenantId);
    return SCENE_PACKS.filter((p) => !scenePacks || scenePacks.includes(p));
  }

  /** What its plan asks for each theme and 3D pack it doesn't include, so whoever chooses the look can see it. */
  async offers(tenantId: string) {
    const [row] = await this.dataSource.query(`SELECT l.currency, l.period, l.add_ons AS prices FROM tenant_setups s JOIN plans l ON l.id = s.plan_id WHERE s.tenant_id = $1`, [tenantId]);
    const looks = Object.entries<number>(row?.prices ?? {}).filter(([k]) => !k.startsWith('feature:'));
    return { currency: row?.currency ?? null, period: row?.period ?? null, prices: Object.fromEntries(looks) };
  }

  /** What to show (a theme or a 3D pack): its choice, or the first one it still has if its plan no longer allows that one. The choice is kept for when it does. */
  shown(chosen: string, allowed: string[]) {
    return allowed.includes(chosen) || !allowed.length ? chosen : allowed[0];
  }

  /** Refuses one more person (an open invitation holds a place) or one more active branch than the business may have. */
  async assertRoom(tenantId: string, kind: 'users' | 'branches') {
    const p = await this.getPlan(tenantId);
    const max = kind === 'users' ? p.maxUsers : p.maxBranches;
    if (max !== null && p[kind] >= max) throw SettingsErrors.limitReached(kind, max);
  }

  /** The business's yes/no rules, with defaults for keys added after it registered. */
  async getOperational(tenantId: string): Promise<OperationalSettings> {
    const rules = { ...DEFAULT_OPERATIONAL_SETTINGS, ...(await this.getOrganisation(tenantId)).settings };
    // Handovers and loss reports are separate stock records: without those nothing may wait for one.
    return (await this.isModuleEnabled(tenantId, 'stock_records')) ? rules : { ...rules, ...NO_RECORDS };
  }

  /**
   * Refuses a direct route when the business requires a maker-checker handover for that step.
   * The handover itself calls the services' *In methods, which don't come through here.
   */
  async assertNoCheckRequired(tenantId: string, step: 'checkProduction' | 'checkTransferDispatch' | 'checkTransferReceive' | 'checkShipmentLoading') {
    if ((await this.getOperational(tenantId))[step]) throw SettingsErrors.checkRequired();
  }

  /** Used by ModuleGuard on routes marked @RequireModule(). */
  async isModuleEnabled(tenantId: string, key: string): Promise<boolean> {
    return (await this.enabledModules(tenantId)).has(key);
  }

  /** Stock changed in one step is only for a business that has no processes and no separate stock records: there others count and approve. */
  async assertPlainStock(tenantId: string) {
    for (const key of ['plans', 'stock_records']) if (await this.isModuleEnabled(tenantId, key)) throw SettingsErrors.notPlainStock();
  }

  /** Where one person alone may not change stock: counts go through Stock counts (when on), and with loss reports on everything else is reported first. */
  async assertMayAdjustAlone(tenantId: string, adjustmentType: string) {
    if (adjustmentType === 'count' && (await this.isModuleEnabled(tenantId, 'counts'))) throw SettingsErrors.useStockCounts();
    if ((await this.getOperational(tenantId)).lossReports) throw SettingsErrors.reportLoss();
  }

  /** With loss reports on, whoever recorded goods coming in can't take them out again alone. */
  async assertSomebodyElseVoids(user: AuthUser, recordedBy: (string | null | undefined)[]) {
    if (recordedBy.includes(user.userId) && (await this.getOperational(user.tenantId)).lossReports) throw SettingsErrors.somebodyElseVoids();
  }

  // ----------------------------------------------------------------- helpers

  /** The features a business has, by key. */
  async slugOf(tenantId: string): Promise<string | null> {
    const [t] = await this.dataSource.query(`SELECT slug FROM tenants WHERE id = $1`, [tenantId]);
    return t?.slug ?? null;
  }

  /**
   * What a sign-in page may show before anybody signs in: only when the business switched it on, and only its name and
   * look (nothing private). By the business's link name, or by its id (an invitation).
   */
  async signInLook(by: { slug?: string; tenantId?: string }) {
    const rows = await this.dataSource.query(
      `SELECT t.name, t.slug, s.trading_name, s.legal_name, s.theme, s.scene_pack, s.brand_color, s.logo_url, s.show_3d, s.animations, s.themed_sign_in
         FROM tenants t JOIN organisation_settings s ON s.tenant_id = t.id
        WHERE t.status = 'active' AND (t.slug = $1 OR t.id::text = $2)`,
      [by.slug ?? null, by.tenantId ?? null],
    );
    const r = rows[0];
    if (!r || !r.themed_sign_in) return { themed: false as const };
    return { themed: true as const, name: r.trading_name ?? r.legal_name ?? r.name, slug: r.slug, theme: r.theme, scenePack: r.scene_pack, brandColor: r.brand_color, logoUrl: r.logo_url, show3d: r.show_3d, animations: r.animations };
  }

  enabledModules(tenantId: string): Promise<Set<string>> {
    return oncePerRequest(`features:${tenantId}`, async () => new Set((await this.tenantModules.find({ where: { tenantId, enabled: true } })).map((r) => r.moduleKey)));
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
      // A signature works from the first day; a code needs an SMS service, which a new business hasn't connected yet.
      settings: { ...DEFAULT_OPERATIONAL_SETTINGS, proofMethod: 'signature' },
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


/** Removes keys whose value is undefined (fields the client didn't send). */
function withoutUndefined<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}

/** Which yes/no rules changed, from what to what. */
export function changedRules(before: OperationalSettings, after: OperationalSettings): Record<string, { from: unknown; to: unknown }> {
  return Object.fromEntries((Object.keys(after) as (keyof OperationalSettings)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).map((k) => [k, { from: before[k], to: after[k] }]));
}
