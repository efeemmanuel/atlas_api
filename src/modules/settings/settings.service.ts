/**
 * SettingsService: the business profile, and the limits of its plan.
 *
 * Rules:
 *  - Who may view or change settings is checked on the routes (@RequirePermission).
 *  - Plans and limits are set only by the platform admin (modules/platform). The business sees them.
 *  - Every change goes to the audit log.
 */
import { approvalsOf } from '../access/approvals';
import { claimUnchanged } from '../../common/unchanged';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isPhoneNumber } from 'class-validator';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { oncePerRequest } from '../../common/request-cache';
import { Tenant } from '../auth/entities/tenant.entity';
import { FALLBACK_COUNTRY, findCountry } from './catalog';
import { UpdateAppearanceDto, UpdateOrganisationDto } from './dto/settings.dto';
import { DEFAULT_OPERATIONAL_SETTINGS, OperationalSettings, OrganisationSettings, OWN_FEE_FROM, OWN_GOODS, SWITCHES, DELIVERS, Delivers } from './entities/organisation-settings.entity';
import { checkRate } from '../rider-pay/rider-pay.errors';
import { cashStillOpen, stillOpen } from '../cash/still-open';
import { FormRules } from './entities/form-rules.entity';
import { FIELD_KEYS, FIELD_STATES, FieldKey, FieldRules, FORM_FIELDS, missingField, rulesOf } from './form-fields';
import { SettingsErrors } from './settings.errors';

// Lists of valid codes built into Node (no extra package needed).
const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
/** Every record of a business that says in which currency its amount is. A new one gets its table here (a test looks). */
export const IN_CURRENCY = ['sales_invoices', 'sales_payments', 'vehicle_service_records', 'cash_collections', 'cash_handovers', 'cash_payouts', 'rider_earnings', 'rider_payments'];
const TIMEZONES = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);


@Injectable()
export class SettingsService {
  constructor(
    @InjectRepository(OrganisationSettings) private readonly orgSettings: Repository<OrganisationSettings>,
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

  /** Amounts are added up everywhere, so all of a business's money is in one currency: it stays what it is once something was recorded in it. */
  private async assertOneCurrency(tenantId: string, wanted: string) {
    const [other] = await this.dataSource.query(`SELECT x.currency FROM (${IN_CURRENCY.map((t) => `(SELECT currency FROM ${t} WHERE tenant_id = $1 AND currency <> $2 LIMIT 1)`).join(' UNION ALL ')}) x LIMIT 1`, [tenantId, wanted]);
    if (other) throw SettingsErrors.currencyInUse(other.currency, wanted);
  }

  async updateOrganisation(user: AuthUser, { updatedAt, ...dto }: UpdateOrganisationDto & UpdateAppearanceDto): Promise<OrganisationSettings> {
    const current = await this.getOrganisation(user.tenantId);

    if (dto.currency && !CURRENCIES.has(dto.currency)) throw SettingsErrors.invalidCurrency(dto.currency);
    if (dto.currency && dto.currency !== current.currency) await this.assertOneCurrency(user.tenantId, dto.currency);
    if (dto.timezone !== undefined && !TIMEZONES.has(dto.timezone)) throw SettingsErrors.invalidTimezone(dto.timezone);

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
      updated.contactPhone = this.normalisePhone(contactPhone ?? '', updated.country);
    }

    if (settings?.riderPay || settings?.riderPayValue !== undefined) checkRate(updated.settings.riderPay ?? 'none', updated.settings.riderPayValue ?? 0);

    if (settings?.delivers && settings.delivers !== (current.settings.delivers ?? 'others')) {
      const open = await stillOpen(this.dataSource, user.tenantId);
      if (open.length) throw SettingsErrors.deliversOpen(open);
      if (settings.delivers === 'others') Object.assign(updated.settings, { tellReceivers: false, clientPages: true, clientRequests: true, customerLinks: true }, withoutUndefined(settings));
    }
    if (updated.settings.delivers === 'own') {
      Object.assign(updated.settings, OWN_GOODS);
      if (!OWN_FEE_FROM.includes(updated.settings.feeFrom)) updated.settings.feeFrom = 'paid';
    }

    if (updated.settings.cashAtDoor === false && settings) {
      if (settings.cashAtDoor === false && current.settings.cashAtDoor !== false) {
        const open = await cashStillOpen(this.dataSource, user.tenantId);
        if (open.length) throw SettingsErrors.cashOpen(open);
      }
      // Nobody pays at the door any more, so a new delivery can't start with that either.
      if (['receiver', 'goods'].includes(updated.settings.feeFrom)) updated.settings.feeFrom = updated.settings.delivers === 'own' ? 'paid' : 'client';
    }

    const rules = changedRules({ ...DEFAULT_OPERATIONAL_SETTINGS, ...current.settings }, { ...DEFAULT_OPERATIONAL_SETTINGS, ...updated.settings });
    const switching = !!settings?.delivers && settings.delivers !== (current.settings.delivers ?? 'others');
    // Whose goods the business delivers: looked at again and saved under a lock that every new delivery waits for (shipments.service.ts
    // createIn), so none slips in between the look and the save.
    const saved = await this.dataSource.transaction(async (m) => {
      if (switching) {
        await m.query('SELECT 1 FROM organisation_settings WHERE tenant_id = $1 FOR UPDATE', [user.tenantId]);
        const open = await stillOpen(m, user.tenantId);
        if (open.length) throw SettingsErrors.deliversOpen(open);
      }
      await claimUnchanged(m, 'organisation_settings', { tenantId: user.tenantId }, updatedAt, updated);
      return m.getRepository(OrganisationSettings).save(updated);
    });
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

  // -------------------------------------------------------------------- plan

  /** What the platform admin gave this business: its plan and limits, and how much of them is used. */
  async getPlan(tenantId: string) {
    const [row] = await this.dataSource.query(
      `SELECT l.name AS plan,
              CASE WHEN s.limits ? 'maxUsers' THEN (s.limits->>'maxUsers')::int ELSE l.max_users END AS "maxUsers",
              CASE WHEN s.limits ? 'maxBranches' THEN (s.limits->>'maxBranches')::int ELSE l.max_branches END AS "maxBranches",
              CASE WHEN s.limits ? 'maxQuestions' THEN (s.limits->>'maxQuestions')::int ELSE l.max_questions END AS "maxQuestions",
              (SELECT count(*) FROM users u WHERE u.tenant_id = t.id AND u.status <> 'deactivated')::int
                + (SELECT count(*) FROM invitations i WHERE i.tenant_id = t.id AND i.status = 'pending' AND i.expires_at > now())::int AS users,
              (SELECT count(*) FROM branches b WHERE b.tenant_id = t.id AND b.status = 'active')::int AS branches
         FROM tenants t LEFT JOIN tenant_setups s ON s.tenant_id = t.id LEFT JOIN plans l ON l.id = s.plan_id
        WHERE t.id = $1`,
      [tenantId],
    );
    return { plan: (row?.plan ?? null) as string | null, maxUsers: (row?.maxUsers ?? null) as number | null, maxBranches: (row?.maxBranches ?? null) as number | null, maxQuestions: (row?.maxQuestions ?? null) as number | null, users: row?.users ?? 0, branches: row?.branches ?? 0 };
  }

  /** Refuses one more person (an open invitation holds a place) or one more active branch than the business may have. */
  async assertRoom(tenantId: string, kind: 'users' | 'branches') {
    const p = await this.getPlan(tenantId);
    const max = kind === 'users' ? p.maxUsers : p.maxBranches;
    if (max !== null && p[kind] >= max) throw SettingsErrors.limitReached(kind, max);
  }

  /** The business's yes/no rules, with defaults for keys added after it registered. */
  async getOperational(tenantId: string): Promise<OperationalSettings> {
    return { ...DEFAULT_OPERATIONAL_SETTINGS, ...(await this.getOrganisation(tenantId)).settings };
  }

  /** When a second person has to agree here (access/approvals.ts). */
  async approvals(tenantId: string) {
    return (await approvalsOf(this.orgSettings.manager, tenantId)).level;
  }

  // ----------------------------------------------------------------- helpers

  /** What the sign-in page shows of a business before anybody signs in: its name, logo and colour, nothing private. By its link name, or by its id (an invitation). */
  async signInLook(by: { slug?: string; tenantId?: string }) {
    const [r] = await this.dataSource.query(
      `SELECT coalesce(s.trading_name, s.legal_name, t.name) AS name, t.slug, s.brand_color AS "brandColor", s.logo_url AS "logoUrl"
         FROM tenants t JOIN organisation_settings s ON s.tenant_id = t.id
        WHERE t.status = 'active' AND (t.slug = $1 OR t.id::text = $2)`,
      [by.slug ?? null, by.tenantId ?? null],
    );
    return (r ?? null) as { name: string; slug: string; brandColor: string | null; logoUrl: string | null } | null;
  }

  /** The end of the business's own sign-in address (/login?b=...). */
  async slugOf(tenantId: string): Promise<string | null> {
    const [t] = await this.dataSource.query(`SELECT slug FROM tenants WHERE id = $1`, [tenantId]);
    return t?.slug ?? null;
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

  /** What the app needs for every user to paint the screens: name, colour, logo, money, time zone, switches and approvals. */
  /** What the forms of this business ask for (form-fields.ts). */
  async fieldRules(tenantId: string): Promise<FieldRules> {
    const { delivers } = await this.getOperational(tenantId);
    return rulesOf(delivers, (await this.dataSource.getRepository(FormRules).findOneBy({ kind: delivers }))?.fields);
  }

  /** Refuses a record without something this kind of business must fill in. `changed`: only what was sent. */
  async assertFields(tenantId: string, form: 'rider' | 'vehicle' | 'delivery', record: object, changed?: object) {
    const missing = missingField(await this.fieldRules(tenantId), form, record, changed);
    if (missing) throw SettingsErrors.fieldMissing(missing);
  }

  /** For the Atlas team: every field, and what counts for each kind of business. */
  async formRules() {
    const saved = await this.dataSource.getRepository(FormRules).find();
    const fields = FIELD_KEYS.map((key) => ({ key, label: FORM_FIELDS[key].label, mayRequire: !('filled' in FORM_FIELDS[key]) }));
    return { fields, rules: Object.fromEntries(DELIVERS.map((k) => [k, rulesOf(k, saved.find((r) => r.kind === k)?.fields)])) as Record<Delivers, FieldRules> };
  }

  async saveFormRules(user: AuthUser, kind: Delivers, fields: Record<string, unknown>) {
    for (const [k, v] of Object.entries(fields)) {
      const f = (FIELD_KEYS as string[]).includes(k) ? FORM_FIELDS[k as FieldKey] : null;
      if (!f || !(FIELD_STATES as readonly unknown[]).includes(v) || (v === 'required' && 'filled' in f)) throw SettingsErrors.fieldWrong(f?.label ?? 'This field');
    }
    const before = (await this.formRules()).rules[kind], after = { ...before, ...(fields as Partial<FieldRules>) };
    await this.dataSource.getRepository(FormRules).save({ kind, fields: after });
    const changed = FIELD_KEYS.filter((k) => before[k] !== after[k]);
    if (changed.length) await this.audit.record({ actorUserId: user.userId, action: 'platform.form_fields_changed', entityType: 'platform', details: { kind, before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, after[k]])) } });
    return this.formRules();
  }

  async branding(tenantId: string) {
    const [o, rules] = await Promise.all([this.getOrganisation(tenantId), this.getOperational(tenantId)]);
    return {
      name: o.tradingName ?? o.legalName,
      brandColor: o.brandColor,
      logoUrl: o.logoUrl,
      slug: await this.slugOf(tenantId),
      country: o.country,
      currency: o.currency,
      timezone: o.timezone,
      /** Who usually pays for a delivery, for the form. */
      feeFrom: rules.feeFrom,
      /** A delivery is only closed with the receiver's code. */
      deliveryCode: rules.deliveryCode,
      /** Messages about deliveries go to the receiver; otherwise to the client. */
      tellReceivers: rules.tellReceivers,
      /** Parts of Atlas this business has on; the others stay out of the screens. */
      switches: { ...Object.fromEntries(SWITCHES.map((k) => [k, rules[k]])), clients: rules.delivers !== 'own' },
      /** What the forms ask for: off, optional or required. */
      fields: await this.fieldRules(tenantId),
      /** When a second person has to agree: none, important or all. */
      approvals: await this.approvals(tenantId),
    };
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
