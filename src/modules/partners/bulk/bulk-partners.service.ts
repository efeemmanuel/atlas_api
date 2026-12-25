/**
 * Bulk import of customers and suppliers from CSV or Excel, using the shared bulk jobs:
 * upload -> preview -> confirm -> result file.
 *
 * Template columns:
 *   name, is_customer, is_supplier, type, tier, contact_person, email, phone, tax_id, branch, notes,
 *   delivery_line1, delivery_city, delivery_state, delivery_contact_name, delivery_contact_phone,
 *   allow_duplicate
 *   is_customer / is_supplier / allow_duplicate = yes / no
 *   branch  = a branch code, e.g. LAG (optional home branch)
 *   delivery_* = one delivery address (optional; add more later)
 *
 * A phone or email already used (in Atlas or earlier in the file) is flagged,
 * unless allow_duplicate is yes. Each row is created with PartnersService.create.
 */
import { BadRequestException, HttpException, Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Repository } from 'typeorm';
import { BulkJob, BulkRowStatus } from '../../../common/bulk/bulk-job.entity';
import { BulkJobsService, CheckedRow, FileFormat, UploadedSheet } from '../../../common/bulk/bulk-jobs.service';
import { SheetRow } from '../../../common/bulk/spreadsheet';
import { AuthUser } from '../../../common/decorators/current-user.decorator';
import { Branch } from '../../branches/entities/branch.entity';
import { SettingsService } from '../../settings/settings.service';
import { CreatePartnerDto } from '../dto/partner.dto';
import { AddressType } from '../entities/partner.entity';
import { PartnersService } from '../partners.service';

export const PARTNER_COLUMNS = [
  'name', 'is_customer', 'is_supplier', 'type', 'tier', 'contact_person', 'email', 'phone', 'tax_id', 'branch', 'notes',
  'delivery_line1', 'delivery_city', 'delivery_state', 'delivery_contact_name', 'delivery_contact_phone', 'agreed_to_news', 'allow_duplicate',
];
const REQUIRED_COLUMNS = ['name'];
const TYPE = 'partners';

const EXAMPLES: SheetRow[] = [
  {
    name: 'Mama Ngozi Stores', is_customer: 'yes', is_supplier: 'no', type: 'business', tier: 'retailer', contact_person: 'Ngozi Eze',
    email: 'orders@mamangozi.example', phone: '0803 123 4567', tax_id: '', branch: 'LAG', notes: '',
    delivery_line1: '14 Allen Avenue', delivery_city: 'Ikeja', delivery_state: 'Lagos', delivery_contact_name: 'Ngozi Eze',
    delivery_contact_phone: '0803 123 4567', agreed_to_news: 'no', allow_duplicate: 'no',
  },
  {
    name: 'Golden Grains Ltd', is_customer: 'no', is_supplier: 'yes', type: 'business', tier: 'manufacturer', contact_person: '',
    email: '', phone: '', tax_id: '', branch: '', notes: '', delivery_line1: '', delivery_city: '', delivery_state: '',
    delivery_contact_name: '', delivery_contact_phone: '', agreed_to_news: '', allow_duplicate: 'no',
  },
];

const YES = ['yes', 'y', 'true', '1'];
const NO = ['no', 'n', 'false', '0', ''];
type Problem = { code: string; message: string } | null;

@Injectable()
export class BulkPartnersService implements OnModuleInit {
  constructor(
    private readonly bulk: BulkJobsService,
    private readonly partners: PartnersService,
    private readonly settings: SettingsService,
    @InjectRepository(Branch) private readonly branches: Repository<Branch>,
  ) {}

  onModuleInit() {
    this.bulk.runs(TYPE, (user, d) => this.runRow(user, d));
  }

  template(format: FileFormat) {
    return this.bulk.template(PARTNER_COLUMNS, EXAMPLES, format, 'customers-suppliers');
  }

  /** Reads and checks the file. Nothing is created until someone confirms. */
  async upload(user: AuthUser, file: UploadedSheet | undefined): Promise<BulkJob> {
    const kinds = await this.partners.kinds(user.tenantId); // MODULE_DISABLED if neither module is on
    const rows = await this.bulk.readSheet(file, PARTNER_COLUMNS, REQUIRED_COLUMNS);
    const branchIds = await this.branchIds(user.tenantId);
    const country = (await this.settings.getOrganisation(user.tenantId)).country;
    const seen = new Set<string>();

    const checked: CheckedRow[] = [];
    for (const [i, data] of rows.entries()) {
      data.email = data.email.toLowerCase();
      data.branch = data.branch.toUpperCase();
      const problem = await this.checkRow(user.tenantId, data, { kinds, branchIds, country, seen });
      checked.push({
        rowNumber: i + 2, // header is row 1
        data,
        status: problem ? BulkRowStatus.INVALID : BulkRowStatus.VALID,
        errorCode: problem?.code,
        errorMessage: problem?.message,
      });
    }
    return this.bulk.createJob(user, TYPE, file!.originalname, checked);
  }

  private async checkRow(
    tenantId: string,
    d: SheetRow,
    ctx: { kinds: { customers: boolean; suppliers: boolean }; branchIds: Map<string, string>; country: string; seen: Set<string> },
  ): Promise<Problem> {
    for (const col of ['is_customer', 'is_supplier', 'agreed_to_news', 'allow_duplicate']) {
      if (![...YES, ...NO].includes(d[col].toLowerCase())) return { code: 'ROW_YES_NO_INVALID', message: `${col} must be yes or no.` };
    }
    const dto = plainToInstance(CreatePartnerDto, toDto(d, undefined));
    const errors = await validate(dto, { whitelist: true });
    if (errors.length) return { code: 'ROW_INVALID', message: firstMessage(errors) };

    if (!dto.isCustomer && !dto.isSupplier) return { code: 'PARTNER_ROLE_REQUIRED', message: 'Mark the partner as a customer, a supplier, or both.' };
    if (dto.isCustomer && !ctx.kinds.customers) return { code: 'MODULE_DISABLED', message: 'The Customers module is switched off.' };
    if (dto.isSupplier && !ctx.kinds.suppliers) return { code: 'MODULE_DISABLED', message: 'The Suppliers module is switched off.' };
    if (d.branch && !ctx.branchIds.has(d.branch)) return { code: 'BRANCH_NOT_FOUND', message: `Branch code ${d.branch} not found.` };

    let phone: string | null = null;
    try {
      phone = d.phone ? this.settings.normalisePhone(d.phone, ctx.country) : null;
      if (d.delivery_contact_phone) this.settings.normalisePhone(d.delivery_contact_phone, ctx.country);
    } catch (err) {
      return describe(err, 'INVALID_PHONE');
    }

    if (!YES.includes(d.allow_duplicate.toLowerCase())) {
      for (const key of [d.email && `email:${d.email}`, phone && `phone:${phone}`].filter(Boolean) as string[]) {
        if (ctx.seen.has(key)) return { code: 'ROW_DUPLICATE_IN_FILE', message: `${key.split(':')[1]} appears more than once in this file.` };
      }
      const matches = await this.partners.findDuplicates(tenantId, { email: d.email || undefined, phone: phone ?? undefined });
      if (matches.length) {
        return {
          code: 'PARTNER_POSSIBLE_DUPLICATE',
          message: `${matches[0].name} already uses this phone or email. Set allow_duplicate to yes to add anyway.`,
        };
      }
    }
    if (d.email) ctx.seen.add(`email:${d.email}`);
    if (phone) ctx.seen.add(`phone:${phone}`);
    return null;
  }

  // ------------------------------------------------------- job actions

  get(tenantId: string, id: string) {
    return this.bulk.get(tenantId, TYPE, id);
  }

  listRows(tenantId: string, id: string, status?: BulkRowStatus) {
    return this.bulk.listRows(tenantId, TYPE, id, status);
  }

  confirm(user: AuthUser, id: string) {
    return this.bulk.confirm(user, TYPE, id);
  }

  /** Runs straight away (used by tests; confirm() runs it in the background). */
  run(user: AuthUser, job: BulkJob) {
    return this.bulk.run(user, job, (d) => this.runRow(user, d));
  }

  cancel(user: AuthUser, id: string) {
    return this.bulk.cancel(user, TYPE, id);
  }

  result(tenantId: string, id: string, format: FileFormat) {
    return this.bulk.result(tenantId, TYPE, id, PARTNER_COLUMNS, format);
  }

  /** Creates the partner with the same method as POST /partners. */
  private async runRow(user: AuthUser, d: SheetRow) {
    const branchId = d.branch ? (await this.branchIds(user.tenantId)).get(d.branch) : undefined;
    if (d.branch && !branchId) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND', message: `Branch code ${d.branch} not found.` });
    await this.partners.create(user, plainToInstance(CreatePartnerDto, toDto(d, branchId)));
  }

  private async branchIds(tenantId: string): Promise<Map<string, string>> {
    const rows = await this.branches.find({ where: { tenantId }, select: { id: true, code: true } });
    return new Map(rows.map((b) => [b.code, b.id]));
  }
}

/** A spreadsheet row as the plain object POST /partners would receive. */
function toDto(d: SheetRow, branchId: string | undefined) {
  const yes = (v: string) => YES.includes(v.toLowerCase());
  const address = d.delivery_line1
    ? [{
        type: AddressType.DELIVERY,
        line1: d.delivery_line1,
        city: d.delivery_city || undefined,
        state: d.delivery_state || undefined,
        contactName: d.delivery_contact_name || undefined,
        contactPhone: d.delivery_contact_phone || undefined,
      }]
    : undefined;
  return {
    name: d.name,
    isCustomer: yes(d.is_customer),
    isSupplier: yes(d.is_supplier),
    type: d.type ? d.type.toLowerCase() : undefined,
    tier: d.tier ? d.tier.toLowerCase().replace(/[\s-]+/g, '_') : undefined,
    contactPerson: d.contact_person || undefined,
    email: d.email || undefined,
    phone: d.phone || undefined,
    taxId: d.tax_id || undefined,
    branchId,
    notes: d.notes || undefined,
    newsAgreed: yes(d.agreed_to_news),
    addresses: address,
    confirmDuplicate: yes(d.allow_duplicate),
  };
}

/** The first validation message, including ones inside the nested address. */
function firstMessage(errors: Awaited<ReturnType<typeof validate>>): string {
  for (const e of errors) {
    if (e.constraints) return Object.values(e.constraints)[0];
    if (e.children?.length) return firstMessage(e.children);
  }
  return 'Invalid row.';
}

function describe(err: unknown, fallback: string): { code: string; message: string } {
  if (err instanceof HttpException) {
    const body = err.getResponse() as { code?: string; message?: string };
    return { code: body.code ?? fallback, message: String(body.message ?? err.message) };
  }
  return { code: fallback, message: String((err as Error).message) };
}
