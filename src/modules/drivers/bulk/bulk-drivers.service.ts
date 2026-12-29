/**
 * Bulk driver import from CSV or Excel, using the shared bulk jobs:
 * upload -> preview -> confirm -> result file.
 *
 * Template columns:
 *   branch, full_name, phone, email, licence_number, licence_class, licence_issued_at, licence_expires_at,
 *   employment_type, emergency_contact_name, emergency_contact_phone
 *   branch = a branch code in your scope, e.g. LAG
 *   dates  = YYYY-MM-DD (Excel date cells work too)
 *
 * Each row is checked with the same rules as POST /drivers, then created with DriversService.create.
 */
import { HttpException, Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Repository } from 'typeorm';
import { BulkJob, BulkRowStatus } from '../../../common/bulk/bulk-job.entity';
import { BulkJobsService, CheckedRow, FileFormat, UploadedSheet } from '../../../common/bulk/bulk-jobs.service';
import { SheetRow } from '../../../common/bulk/spreadsheet';
import { AuthUser } from '../../../common/decorators/current-user.decorator';
import { BranchScope } from '../../access/access.service';
import { Branch, BranchStatus } from '../../branches/entities/branch.entity';
import { SettingsService } from '../../settings/settings.service';
import { FieldRules, missingField } from '../../settings/form-fields';
import { CreateDriverDto } from '../dto/driver.dto';
import { DriversService } from '../drivers.service';

export const DRIVER_COLUMNS = [
  'branch', 'full_name', 'phone', 'email', 'licence_number', 'licence_class', 'licence_issued_at', 'licence_expires_at',
  'employment_type', 'emergency_contact_name', 'emergency_contact_phone',
];
const REQUIRED_COLUMNS = ['branch', 'full_name', 'phone'];
const TYPE = 'drivers';

const EXAMPLES: SheetRow[] = [
  {
    branch: 'LAG', full_name: 'Musa Bello', phone: '0803 123 4567', email: '', licence_number: 'ABC12345AA01', licence_class: 'E',
    licence_issued_at: '2023-01-15', licence_expires_at: '2028-01-14', employment_type: 'employee',
    emergency_contact_name: 'Aisha Bello', emergency_contact_phone: '0803 765 4321',
  },
];

type Problem = { code: string; message: string } | null;

@Injectable()
export class BulkDriversService implements OnModuleInit {
  constructor(
    private readonly bulk: BulkJobsService,
    private readonly drivers: DriversService,
    private readonly settings: SettingsService,
    @InjectRepository(Branch) private readonly branches: Repository<Branch>,
  ) {}

  onModuleInit() {
    this.bulk.runs(TYPE, (user, d, scope) => this.runRow(user, d, scope));
  }

  template(format: FileFormat) {
    return this.bulk.template(DRIVER_COLUMNS, EXAMPLES, format, 'drivers');
  }

  /** Reads and checks the file. Nothing is created until someone confirms. */
  async upload(user: AuthUser, file: UploadedSheet | undefined, scope: BranchScope): Promise<BulkJob> {
    const rows = await this.bulk.readSheet(file, DRIVER_COLUMNS, REQUIRED_COLUMNS);
    const branches = await this.branchMap(user.tenantId, scope);
    const rules = await this.settings.fieldRules(user.tenantId);
    const country = (await this.settings.getOrganisation(user.tenantId)).country;
    const seen = new Set<string>();

    const checked: CheckedRow[] = [];
    for (const [i, data] of rows.entries()) {
      data.branch = data.branch.toUpperCase();
      data.licence_number = (data.licence_number ?? '').replace(/\s+/g, '').toUpperCase();
      const problem = await this.checkRow(user.tenantId, data, branches, country, seen, rules);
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
    branches: Map<string, Branch>,
    country: string,
    seen: Set<string>,
    rules: FieldRules,
  ): Promise<Problem> {
    const branch = branches.get(d.branch);
    if (!branch) return { code: 'BRANCH_NOT_FOUND', message: `Branch code ${d.branch || '(empty)'} not found.` };
    if (branch.status !== BranchStatus.ACTIVE) return { code: 'BRANCH_INACTIVE', message: `${branch.name} is inactive.` };

    const dto = plainToInstance(CreateDriverDto, toDto(d, branch.id));
    const errors = await validate(dto, { whitelist: true });
    if (errors.length) return { code: 'ROW_INVALID', message: Object.values(errors[0].constraints ?? {})[0] ?? 'Invalid row.' };
    const missing = missingField(rules, 'rider', dto);
    if (missing) return { code: 'FIELD_REQUIRED', message: `Fill this in too: ${missing.toLowerCase()}.` };
    if (dto.licenceIssuedAt && dto.licenceExpiresAt && dto.licenceExpiresAt <= dto.licenceIssuedAt) {
      return { code: 'LICENCE_DATES_INVALID', message: 'The licence expiry date must be after the issue date.' };
    }
    try {
      this.settings.normalisePhone(d.phone, country);
      if (d.emergency_contact_phone) this.settings.normalisePhone(d.emergency_contact_phone, country);
    } catch (err) {
      const body = err instanceof HttpException ? (err.getResponse() as { code?: string; message?: string }) : {};
      return { code: body.code ?? 'INVALID_PHONE', message: String(body.message ?? 'Invalid phone number.') };
    }

    if (!d.licence_number) return null;
    if (seen.has(d.licence_number)) return { code: 'ROW_DUPLICATE_IN_FILE', message: `Licence ${d.licence_number} appears more than once in this file.` };
    seen.add(d.licence_number);
    const existing = await this.drivers.findByLicence(tenantId, d.licence_number);
    if (existing) return { code: 'LICENCE_NUMBER_TAKEN', message: `Licence ${d.licence_number} is already registered to ${existing.fullName}.` };
    return null;
  }

  // ------------------------------------------------------- job actions

  get(tenantId: string, id: string) {
    return this.bulk.get(tenantId, TYPE, id);
  }

  listRows(tenantId: string, id: string, status?: BulkRowStatus) {
    return this.bulk.listRows(tenantId, TYPE, id, status);
  }

  confirm(user: AuthUser, id: string, scope: BranchScope) {
    return this.bulk.confirm(user, TYPE, id, scope);
  }

  /** Runs straight away (used by tests; confirm() runs it in the background). */
  run(user: AuthUser, job: BulkJob, scope: BranchScope) {
    return this.bulk.run(user, job, (d) => this.runRow(user, d, scope));
  }

  cancel(user: AuthUser, id: string) {
    return this.bulk.cancel(user, TYPE, id);
  }

  result(tenantId: string, id: string, format: FileFormat) {
    return this.bulk.result(tenantId, TYPE, id, DRIVER_COLUMNS, format);
  }

  /** Creates the driver with the same method as POST /drivers (same scope checks). */
  private async runRow(user: AuthUser, d: SheetRow, scope: BranchScope) {
    const branch = (await this.branchMap(user.tenantId, scope)).get(d.branch);
    if (!branch) throw Object.assign(new Error(`Branch code ${d.branch} not found.`), { code: 'BRANCH_NOT_FOUND' });
    await this.drivers.create(user, plainToInstance(CreateDriverDto, toDto(d, branch.id)), scope);
  }

  /** Branches by code, only those in the caller's scope. */
  private async branchMap(tenantId: string, scope: BranchScope): Promise<Map<string, Branch>> {
    const rows = await this.branches.find({ where: { tenantId } });
    return new Map(rows.filter((b) => scope === 'all' || scope.includes(b.id)).map((b) => [b.code, b]));
  }
}

/** A spreadsheet row as the plain object POST /drivers would receive. */
function toDto(d: SheetRow, branchId: string) {
  return {
    branchId,
    fullName: d.full_name,
    phone: d.phone,
    email: d.email || undefined,
    licenceNumber: d.licence_number || undefined,
    licenceClass: d.licence_class || undefined,
    licenceIssuedAt: d.licence_issued_at || undefined,
    licenceExpiresAt: d.licence_expires_at || undefined,
    employmentType: d.employment_type ? d.employment_type.toLowerCase() : undefined,
    emergencyContactName: d.emergency_contact_name || undefined,
    emergencyContactPhone: d.emergency_contact_phone || undefined,
  };
}
