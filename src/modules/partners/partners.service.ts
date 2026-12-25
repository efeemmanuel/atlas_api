/**
 * PartnersService: customers and suppliers, and their addresses.
 *
 * Rules:
 *  - Everything is filtered by the caller's business (tenantId).
 *  - A partner is a customer, a supplier, or both. Customers need the Customers module on;
 *    suppliers need the Suppliers module on. Partners of a switched-off kind are hidden.
 *  - Codes are given by the system: CUS-00001 for customers, SUP-00001 for suppliers only.
 *  - A phone or email already used by another partner gives PARTNER_POSSIBLE_DUPLICATE,
 *    unless the request says confirmDuplicate: true.
 *  - One default address per type; the first address of a type becomes the default.
 *  - Orders will copy the address, so editing an address never changes past orders.
 *  - Every change goes to the audit log.
 */
import { statusCounts } from '../../common/summary/status-counts';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, FindOptionsWhere, ILike, In, Not, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { Branch } from '../branches/entities/branch.entity';
import { SettingsService } from '../settings/settings.service';
import { CheckDuplicateDto, CreateAddressDto, CreatePartnerDto, ListPartnersQuery, UpdateAddressDto, UpdatePartnerDto } from './dto/partner.dto';
import { Partner, PartnerAddress, PartnerStatus } from './entities/partner.entity';
import { PhonesService } from './phones.service';
import { PartnerErrors } from './partners.errors';

/** Which kinds of partner this business uses right now. */
type Kinds = { customers: boolean; suppliers: boolean };

@Injectable()
export class PartnersService {
  constructor(
    @InjectRepository(Partner) private readonly partners: Repository<Partner>,
    @InjectRepository(PartnerAddress) private readonly addresses: Repository<PartnerAddress>,
    @InjectRepository(Branch) private readonly branches: Repository<Branch>,
    private readonly dataSource: DataSource,
    private readonly sequences: SequencesService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly phones: PhonesService,
  ) {}

  // ================================================================== reads

  /** Counts by status and by tier for customers or suppliers, for the cards and chips. */
  async summary(tenantId: string, role: 'customer' | 'supplier') {
    const kinds = await this.kinds(tenantId);
    if ((role === 'customer' && !kinds.customers) || (role === 'supplier' && !kinds.suppliers)) return { byStatus: {}, total: 0, byTier: {} };
    const where = role === 'customer' ? 'x.is_customer = true' : 'x.is_supplier = true';
    const [status, tier] = await Promise.all([
      statusCounts(this.partners, tenantId, { where }),
      statusCounts(this.partners, tenantId, { where: `${where} AND x.status = 'active'`, statusColumn: 'tier' }),
    ]);
    return { byStatus: status.byStatus, total: status.total, byTier: tier.byStatus };
  }

  async list(tenantId: string, query: ListPartnersQuery, hidden: string[] = []) {
    const kinds = await this.kinds(tenantId);
    const base: FindOptionsWhere<Partner> = {
      tenantId,
      ...this.visibleWhere(kinds, query.role),
      ...(query.tier && { tier: query.tier }),
      ...(query.status && { status: query.status }),
      ...(query.branchId && { branchId: query.branchId }),
    };
    const term = query.q && ILike(`%${escapeLike(query.q)}%`);
    const [data, total] = await this.partners.findAndCount({
      where: term ? ['name', 'code', ...(hidden.includes('customers') ? [] : ['phone', 'email'])].map((f) => ({ ...base, [f]: term })) : base,
      order: query.sort === 'newest' ? { createdAt: 'DESC' } : query.sort === 'code' ? { code: 'ASC' } : { name: 'ASC' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    });
    return { data, total, page: query.page, limit: query.limit };
  }

  /** One partner with its addresses (default ones first). */
  async getWithAddresses(tenantId: string, id: string) {
    const partner = await this.get(tenantId, id);
    const addresses = await this.addresses.find({ where: { tenantId, partnerId: id }, order: { isDefault: 'DESC', createdAt: 'ASC' } });
    return { ...partner, addresses };
  }

  /** A partner this business can see (hidden kinds look like "not found"). */
  async get(tenantId: string, id: string): Promise<Partner> {
    const partner = await this.partners.findOne({ where: { id, tenantId } });
    if (!partner) throw PartnerErrors.notFound();
    const kinds = await this.kinds(tenantId);
    if (!((partner.isCustomer && kinds.customers) || (partner.isSupplier && kinds.suppliers))) throw PartnerErrors.notFound();
    return partner;
  }

  /** For Orders: an active customer. */
  async assertActiveCustomer(tenantId: string, id: string): Promise<Partner> {
    const partner = await this.get(tenantId, id);
    if (!partner.isCustomer) throw PartnerErrors.notCustomer(partner.name);
    if (partner.status !== PartnerStatus.ACTIVE) throw PartnerErrors.inactive(partner.name);
    return partner;
  }

  /** For Purchasing and goods receipts: an active supplier. */
  async assertActiveSupplier(tenantId: string, id: string): Promise<Partner> {
    const partner = await this.get(tenantId, id);
    if (!partner.isSupplier) throw PartnerErrors.notSupplier(partner.name);
    if (partner.status !== PartnerStatus.ACTIVE) throw PartnerErrors.inactive(partner.name);
    return partner;
  }

  /** Partners already using this email or phone (for the "possible duplicate" warning). */
  async findDuplicates(tenantId: string, dto: CheckDuplicateDto, exceptId?: string) {
    const phone = dto.phone ? await this.phone(tenantId, dto.phone) : null;
    const ors: FindOptionsWhere<Partner>[] = [];
    if (dto.email) ors.push({ tenantId, email: dto.email });
    if (phone) ors.push({ tenantId, phone });
    if (!ors.length) return [];
    const rows = await this.partners.find({ where: ors.map((w) => ({ ...w, ...(exceptId && { id: Not(exceptId) }) })), take: 5 });
    return rows.map((p) => ({ id: p.id, code: p.code, name: p.name, email: p.email, phone: p.phone }));
  }

  // ================================================================= writes

  async create(user: AuthUser, dto: CreatePartnerDto): Promise<Partner & { addresses: PartnerAddress[] }> {
    if (!dto.isCustomer && !dto.isSupplier) throw PartnerErrors.roleRequired();
    await this.assertKindsAllowed(user.tenantId, !!dto.isCustomer, !!dto.isSupplier);
    if (dto.branchId) await this.assertBranch(user.tenantId, dto.branchId);
    const phone = dto.phone ? await this.phone(user.tenantId, dto.phone) : null;
    if (!dto.confirmDuplicate) await this.warnIfDuplicate(user.tenantId, dto.email, phone);
    const country = await this.country(user.tenantId);

    const saved = await this.dataSource.transaction(async (manager) => {
      const code = await this.sequences.next(user.tenantId, dto.isCustomer ? 'CUS' : 'SUP', manager);
      const partner = await manager.getRepository(Partner).save(
        manager.getRepository(Partner).create({
          tenantId: user.tenantId,
          code,
          name: dto.name,
          type: dto.type,
          isCustomer: !!dto.isCustomer,
          isSupplier: !!dto.isSupplier,
          tier: dto.tier ?? null,
          contactPerson: dto.contactPerson || null,
          email: dto.email || null,
          phone,
          taxId: dto.taxId || null,
          updatesBy: dto.updatesBy ?? null,
          newsAgreedAt: dto.isCustomer && dto.newsAgreed ? new Date() : null,
          branchId: dto.branchId ?? null,
          notes: dto.notes || null,
          createdBy: user.userId,
        }),
      );
      const addresses: PartnerAddress[] = [];
      for (const a of dto.addresses ?? []) addresses.push(await this.saveAddress(manager, user.tenantId, partner.id, a, country));
      return { ...partner, addresses };
    });
    await this.record(user, 'partner.created', saved.id, { code: saved.code, name: saved.name });
    return saved;
  }

  async update(user: AuthUser, id: string, dto: UpdatePartnerDto): Promise<Partner> {
    const partner = await this.get(user.tenantId, id);
    const { confirmDuplicate, newsAgreed, ...changes } = withoutUndefined(dto);

    const isCustomer = changes.isCustomer ?? partner.isCustomer;
    const isSupplier = changes.isSupplier ?? partner.isSupplier;
    if (!isCustomer && !isSupplier) throw PartnerErrors.roleRequired();
    // Only check modules for a kind being switched on.
    await this.assertKindsAllowed(user.tenantId, isCustomer && !partner.isCustomer, isSupplier && !partner.isSupplier);
    if (changes.branchId) await this.assertBranch(user.tenantId, changes.branchId);
    if (changes.phone !== undefined) changes.phone = changes.phone ? (await this.phone(user.tenantId, changes.phone)) ?? undefined : (null as any);

    const newEmail = changes.email && changes.email !== partner.email ? changes.email : undefined;
    const newPhone = changes.phone && changes.phone !== partner.phone ? changes.phone : null;
    if (!confirmDuplicate) await this.warnIfDuplicate(user.tenantId, newEmail, newPhone, id);

    if (changes.phone !== undefined) await this.phones.changed(user, id, partner.phone, changes.phone ?? null);
    Object.assign(partner, changes);
    // The first yes keeps its day; a no takes it away.
    const news = newsAgreed !== undefined && newsAgreed !== !!partner.newsAgreedAt;
    if (news) partner.newsAgreedAt = newsAgreed ? new Date() : null;
    const saved = await this.partners.save(partner);
    await this.record(user, 'partner.updated', id, { fields: [...Object.keys(changes), ...(news ? ['newsAgreed'] : [])], ...(news && { newsAgreed }) });
    return saved;
  }

  async activate(user: AuthUser, id: string): Promise<Partner> {
    const partner = await this.get(user.tenantId, id);
    if (partner.status === PartnerStatus.ACTIVE) throw PartnerErrors.alreadyActive(partner.name);
    return this.setStatus(user, partner, PartnerStatus.ACTIVE);
  }

  async deactivate(user: AuthUser, id: string): Promise<Partner> {
    const partner = await this.get(user.tenantId, id);
    if (partner.status === PartnerStatus.INACTIVE) throw PartnerErrors.alreadyInactive(partner.name);
    return this.setStatus(user, partner, PartnerStatus.INACTIVE);
  }

  // ============================================================== addresses

  async addAddress(user: AuthUser, partnerId: string, dto: CreateAddressDto): Promise<PartnerAddress> {
    await this.get(user.tenantId, partnerId);
    const country = await this.country(user.tenantId);
    if (dto.contactPhone) await this.phones.changed(user, partnerId, null, await this.phone(user.tenantId, dto.contactPhone));
    const address = await this.dataSource.transaction((m) => this.saveAddress(m, user.tenantId, partnerId, dto, country));
    await this.record(user, 'partner.address_added', partnerId, { addressId: address.id, type: address.type });
    return address;
  }

  async updateAddress(user: AuthUser, partnerId: string, addressId: string, dto: UpdateAddressDto): Promise<PartnerAddress> {
    await this.get(user.tenantId, partnerId);
    const address = await this.findAddress(user.tenantId, partnerId, addressId);
    const changes = withoutUndefined(dto);
    if (changes.contactPhone !== undefined) {
      changes.contactPhone = changes.contactPhone ? ((await this.phone(user.tenantId, changes.contactPhone)) ?? undefined) : (null as any);
    }

    if (changes.contactPhone !== undefined) await this.phones.changed(user, partnerId, address.contactPhone, changes.contactPhone ?? null);
    const saved = await this.dataSource.transaction(async (manager) => {
      // Making this the default clears the old default of the same type.
      if (changes.isDefault) await this.clearDefault(manager, partnerId, address.type);
      if (changes.isDefault === false && address.isDefault) delete changes.isDefault; // pick another default instead
      Object.assign(address, changes);
      return manager.getRepository(PartnerAddress).save(address);
    });
    await this.record(user, 'partner.address_updated', partnerId, { addressId, fields: Object.keys(changes) });
    return saved;
  }

  /** Deleting the default makes the oldest remaining address of that type the default. */
  async removeAddress(user: AuthUser, partnerId: string, addressId: string) {
    await this.get(user.tenantId, partnerId);
    const address = await this.findAddress(user.tenantId, partnerId, addressId);
    if (address.contactPhone) await this.phones.changed(user, partnerId, address.contactPhone, null);
    await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(PartnerAddress);
      await repo.delete({ id: addressId, tenantId: user.tenantId });
      if (address.isDefault) {
        const next = await repo.findOne({ where: { partnerId, type: address.type }, order: { createdAt: 'ASC' } });
        if (next) await repo.update({ id: next.id }, { isDefault: true });
      }
    });
    await this.record(user, 'partner.address_removed', partnerId, { addressId, type: address.type });
    return { message: 'Address removed.' };
  }

  // ================================================================ helpers

  /** Saves one address, normalising its phone and keeping one default per type. */
  private async saveAddress(manager: EntityManager, tenantId: string, partnerId: string, dto: CreateAddressDto, defaultCountry: string) {
    const repo = manager.getRepository(PartnerAddress);
    const hasOfType = await repo.exists({ where: { partnerId, type: dto.type } });
    const isDefault = dto.isDefault || !hasOfType; // the first of its type is the default
    if (isDefault && hasOfType) await this.clearDefault(manager, partnerId, dto.type);
    return repo.save(
      repo.create({
        tenantId,
        partnerId,
        type: dto.type,
        label: dto.label || null,
        line1: dto.line1,
        line2: dto.line2 || null,
        city: dto.city || null,
        state: dto.state || null,
        country: dto.country ?? defaultCountry,
        postalCode: dto.postalCode || null,
        latitude: dto.latitude ?? null,
        longitude: dto.longitude ?? null,
        contactName: dto.contactName || null,
        contactPhone: dto.contactPhone ? await this.phone(tenantId, dto.contactPhone) : null,
        isDefault,
      }),
    );
  }

  private clearDefault(manager: EntityManager, partnerId: string, type: string) {
    return manager.getRepository(PartnerAddress).update({ partnerId, type: type as any, isDefault: true }, { isDefault: false });
  }

  private async findAddress(tenantId: string, partnerId: string, id: string) {
    const address = await this.addresses.findOne({ where: { id, tenantId, partnerId } });
    if (!address) throw PartnerErrors.addressNotFound();
    return address;
  }

  private async setStatus(user: AuthUser, partner: Partner, status: PartnerStatus) {
    partner.status = status;
    await this.partners.update({ id: partner.id, tenantId: user.tenantId }, { status });
    await this.record(user, status === PartnerStatus.ACTIVE ? 'partner.activated' : 'partner.deactivated', partner.id);
    return partner;
  }

  private async warnIfDuplicate(tenantId: string, email: string | undefined | null, phone: string | null, exceptId?: string) {
    const matches = await this.findDuplicates(tenantId, { email: email ?? undefined, phone: phone ?? undefined }, exceptId);
    if (!matches.length) return;
    const first = matches[0];
    const byPhone = !!phone && first.phone === phone;
    throw PartnerErrors.possibleDuplicate(first.name, byPhone ? 'phone' : 'email', byPhone ? phone! : email!, matches);
  }

  /** Customers module on? Suppliers module on? With neither, the area is switched off. */
  async kinds(tenantId: string): Promise<Kinds> {
    const [customers, suppliers] = await Promise.all([
      this.settings.isModuleEnabled(tenantId, 'customers'),
      this.settings.isModuleEnabled(tenantId, 'suppliers'),
    ]);
    if (!customers && !suppliers) throw PartnerErrors.moduleDisabled('Customers');
    return { customers, suppliers };
  }

  private visibleWhere(kinds: Kinds, role?: 'customer' | 'supplier'): FindOptionsWhere<Partner> {
    if (role === 'customer') return kinds.customers ? { isCustomer: true } : { id: In([]) };
    if (role === 'supplier') return kinds.suppliers ? { isSupplier: true } : { id: In([]) };
    if (kinds.customers && kinds.suppliers) return {};
    return kinds.customers ? { isCustomer: true } : { isSupplier: true };
  }

  private async assertKindsAllowed(tenantId: string, customer: boolean, supplier: boolean) {
    const kinds = await this.kinds(tenantId);
    if (customer && !kinds.customers) throw PartnerErrors.moduleDisabled('Customers');
    if (supplier && !kinds.suppliers) throw PartnerErrors.moduleDisabled('Suppliers');
  }

  private async assertBranch(tenantId: string, id: string) {
    if (!(await this.branches.exists({ where: { id, tenantId } }))) throw PartnerErrors.branchNotFound();
  }

  private async country(tenantId: string): Promise<string> {
    return (await this.settings.getOrganisation(tenantId)).country;
  }

  private async phone(tenantId: string, raw: string): Promise<string | null> {
    return this.settings.normalisePhone(raw, await this.country(tenantId));
  }

  private record(user: AuthUser, action: string, partnerId: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'partner', entityId: partnerId, details });
  }
}

/** PATCH bodies: drop keys that weren't sent (class-transformer creates them as undefined). */
function withoutUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
