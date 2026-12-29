/**
 * Bulk vehicle import from CSV or Excel, using the shared bulk jobs:
 * upload -> preview -> confirm -> result file.
 *
 * Template columns:
 *   branch, registration_number, type, make, model, year, colour, capacity, capacity_unit, ownership, odometer_km
 *   branch = a branch code in your scope, e.g. LAG
 *
 * Each row is checked with the same rules as POST /vehicles, then created with VehiclesService.create.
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
import { CreateVehicleDto } from '../dto/vehicle.dto';
import { VehiclesService } from '../vehicles.service';

export const VEHICLE_COLUMNS = ['branch', 'registration_number', 'type', 'make', 'model', 'year', 'colour', 'capacity', 'capacity_unit', 'ownership', 'odometer_km'];
const REQUIRED_COLUMNS = ['branch', 'registration_number', 'type'];
const TYPE = 'vehicles';

const EXAMPLES: SheetRow[] = [
  { branch: 'LAG', registration_number: 'KJA-123-XY', type: 'truck', make: 'Mercedes-Benz', model: 'Actros', year: '2019', colour: 'White', capacity: '20', capacity_unit: 'tonnes', ownership: 'owned', odometer_km: '52300' },
];

type Problem = { code: string; message: string } | null;

@Injectable()
export class BulkVehiclesService implements OnModuleInit {
  constructor(
    private readonly bulk: BulkJobsService,
    private readonly vehicles: VehiclesService,
    @InjectRepository(Branch) private readonly branches: Repository<Branch>,
  ) {}

  onModuleInit() {
    this.bulk.runs(TYPE, (user, d, scope) => this.runRow(user, d, scope));
  }

  template(format: FileFormat) {
    return this.bulk.template(VEHICLE_COLUMNS, EXAMPLES, format, 'vehicles');
  }

  /** Reads and checks the file. Nothing is created until someone confirms. */
  async upload(user: AuthUser, file: UploadedSheet | undefined, scope: BranchScope): Promise<BulkJob> {
    const rows = await this.bulk.readSheet(file, VEHICLE_COLUMNS, REQUIRED_COLUMNS);
    const branches = await this.branchMap(user.tenantId, scope);
    const seen = new Set<string>();

    const checked: CheckedRow[] = [];
    for (const [i, data] of rows.entries()) {
      data.branch = data.branch.toUpperCase();
      data.registration_number = data.registration_number.trim().toUpperCase().replace(/\s+/g, '-');
      const problem = await this.checkRow(user.tenantId, data, branches, seen);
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

  private async checkRow(tenantId: string, d: SheetRow, branches: Map<string, Branch>, seen: Set<string>): Promise<Problem> {
    const branch = branches.get(d.branch);
    if (!branch) return { code: 'BRANCH_NOT_FOUND', message: `Branch code ${d.branch || '(empty)'} not found.` };
    if (branch.status !== BranchStatus.ACTIVE) return { code: 'BRANCH_INACTIVE', message: `${branch.name} is inactive.` };

    const dto = plainToInstance(CreateVehicleDto, toDto(d, branch.id));
    const errors = await validate(dto, { whitelist: true });
    if (errors.length) return { code: 'ROW_INVALID', message: Object.values(errors[0].constraints ?? {})[0] ?? 'Invalid row.' };

    const missing = await this.vehicles.assertFilledIn(tenantId, dto).then(() => null, (e: HttpException) => e.getResponse() as Problem);
    if (missing) return missing;

    const reg = d.registration_number;
    if (seen.has(reg)) return { code: 'ROW_DUPLICATE_IN_FILE', message: `${reg} appears more than once in this file.` };
    seen.add(reg);
    const existing = await this.vehicles.findByRegistration(tenantId, reg);
    if (existing) return { code: 'REGISTRATION_TAKEN', message: `${reg} is already registered as ${existing.code}.` };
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
    return this.bulk.result(tenantId, TYPE, id, VEHICLE_COLUMNS, format);
  }

  /** Creates the vehicle with the same method as POST /vehicles (same scope checks). */
  private async runRow(user: AuthUser, d: SheetRow, scope: BranchScope) {
    const branch = (await this.branchMap(user.tenantId, scope)).get(d.branch);
    if (!branch) throw Object.assign(new Error(`Branch code ${d.branch} not found.`), { code: 'BRANCH_NOT_FOUND' });
    await this.vehicles.create(user, plainToInstance(CreateVehicleDto, toDto(d, branch.id)), scope);
  }

  /** Branches by code, only those in the caller's scope. */
  private async branchMap(tenantId: string, scope: BranchScope): Promise<Map<string, Branch>> {
    const rows = await this.branches.find({ where: { tenantId } });
    return new Map(rows.filter((b) => scope === 'all' || scope.includes(b.id)).map((b) => [b.code, b]));
  }
}

/** Text cell -> number, keeping bad text so validation reports it. */
const num = (v: string) => (v === '' || v === undefined ? undefined : Number.isNaN(Number(v)) ? v : Number(v));

/** A spreadsheet row as the plain object POST /vehicles would receive. */
function toDto(d: SheetRow, branchId: string) {
  return {
    branchId,
    registrationNumber: d.registration_number,
    type: (d.type ?? '').toLowerCase(),
    make: d.make || undefined,
    model: d.model || undefined,
    year: num(d.year),
    colour: d.colour || undefined,
    capacity: num(d.capacity),
    capacityUnit: d.capacity_unit || undefined,
    ownership: d.ownership ? d.ownership.toLowerCase() : undefined,
    odometerKm: num(d.odometer_km),
  };
}
