/**
 * Bulk employee actions from a CSV or Excel file.
 *
 *  1. upload():   read the file, check every row, save the job as "ready" (the preview).
 *  2. confirm():  run the valid rows one by one in the background.
 *                 Each row uses the same EmployeesService method as a single action,
 *                 so the same rules apply. A failed row doesn't stop the others.
 *  3. result():   download a file showing what happened to each row.
 *
 * Template columns: action, email, full_name, phone, role, branches
 *   action   = invite | activate | deactivate | resend_invite
 *   branches = "LAG;ABJ" or "ALL"
 */
import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isEmail } from 'class-validator';
import { Repository } from 'typeorm';
import { BulkJob, BulkRowStatus } from '../../../common/bulk/bulk-job.entity';
import { BulkJobsService, CheckedRow, FileFormat, UploadedSheet, splitList } from '../../../common/bulk/bulk-jobs.service';
import { SheetRow } from '../../../common/bulk/spreadsheet';
import { AuthUser } from '../../../common/decorators/current-user.decorator';
import { AccessService } from '../../access/access.service';
import { UserStatus } from '../../auth/entities/user.entity';
import { Branch } from '../../branches/entities/branch.entity';
import { EmployeesService } from '../employees.service';

export const TEMPLATE_COLUMNS = ['action', 'email', 'full_name', 'phone', 'role', 'branches'];
const REQUIRED_COLUMNS = ['action', 'email'];
const ACTIONS = ['invite', 'activate', 'deactivate', 'resend_invite'];
const TYPE = 'employees';

const TEMPLATE_EXAMPLES: SheetRow[] = [
  { action: 'invite', email: 'tunde@example.com', full_name: 'Tunde Bello', phone: '0803 123 4567', role: 'Dispatcher', branches: 'LAG' },
  { action: 'deactivate', email: 'former.staff@example.com', full_name: '', phone: '', role: '', branches: '' },
];

type RowCheck = Omit<CheckedRow, 'rowNumber' | 'data'>;

@Injectable()
export class BulkEmployeesService implements OnModuleInit {
  constructor(
    private readonly bulk: BulkJobsService,
    @InjectRepository(Branch) private readonly branches: Repository<Branch>,
    private readonly employees: EmployeesService,
    private readonly access: AccessService,
  ) {}

  onModuleInit() {
    this.bulk.runs(TYPE, (user, d) => this.runRow(user, d));
  }

  template(format: FileFormat) {
    return this.bulk.template(TEMPLATE_COLUMNS, TEMPLATE_EXAMPLES, format, 'employees');
  }

  /** Reads and checks the file. Nothing is changed until someone confirms. */
  async upload(user: AuthUser, file: UploadedSheet | undefined): Promise<BulkJob> {
    const rows = await this.bulk.readSheet(file, TEMPLATE_COLUMNS, REQUIRED_COLUMNS);
    const branchCodes = await this.branchCodes(user.tenantId);
    const mayGiveRoles = (await this.access.getAccess(user.tenantId, user.userId)).has('roles.manage');
    const seenEmails = new Set<string>();
    const checked: CheckedRow[] = [];
    for (const [i, data] of rows.entries()) {
      data.action = data.action.toLowerCase();
      data.email = data.email.toLowerCase();
      const check = await this.checkRow(user.tenantId, data, seenEmails, branchCodes, mayGiveRoles);
      checked.push({ rowNumber: i + 2, data, ...check }); // +2: header is row 1
    }
    return this.bulk.createJob(user, TYPE, file!.originalname, checked);
  }

  /** The checks for one row, done before anything runs (the preview). */
  private async checkRow(tenantId: string, d: SheetRow, seen: Set<string>, branchCodes: Set<string>, mayGiveRoles: boolean): Promise<RowCheck> {
    const invalid = (errorCode: string, errorMessage: string): RowCheck => ({ status: BulkRowStatus.INVALID, errorCode, errorMessage });

    if (!ACTIONS.includes(d.action)) return invalid('ROW_ACTION_INVALID', `Action must be one of: ${ACTIONS.join(', ')}.`);
    if (!isEmail(d.email)) return invalid('ROW_EMAIL_INVALID', `"${d.email}" is not a valid email address.`);
    if (seen.has(d.email)) return invalid('ROW_DUPLICATE_IN_FILE', `${d.email} appears more than once in this file.`);
    seen.add(d.email);

    if (d.action === 'invite') {
      if (!d.full_name) return invalid('ROW_FULL_NAME_MISSING', 'Full name is required to invite someone.');
      const unknown = splitList(d.branches).filter((c) => c !== 'ALL' && !branchCodes.has(c));
      if (unknown.length) return invalid('BRANCH_NOT_FOUND', `Branch code${unknown.length > 1 ? 's' : ''} not found: ${unknown.join(', ')}.`);
      if (splitList(d.role, false).length && !mayGiveRoles) return invalid('PERMISSION_DENIED', "You don't have permission to give roles. Leave the role empty.");
      const roleProblem = await this.access.findAccessProblem(tenantId, { roles: splitList(d.role, false) });
      if (roleProblem) return invalid(roleProblem.code, roleProblem.message);
      if (await this.employees.emailRegistered(d.email)) return invalid('EMAIL_ALREADY_REGISTERED', `${d.email} already has an Atlas account.`);
      if (await this.employees.hasPendingInvitation(tenantId, d.email)) {
        return invalid('INVITATION_PENDING', `An invitation was already sent to ${d.email}. Use resend_invite instead.`);
      }
    }

    if (d.action === 'activate' || d.action === 'deactivate') {
      const employee = await this.employees.findByEmail(tenantId, d.email);
      if (!employee) return invalid('EMPLOYEE_NOT_FOUND', `No employee with email ${d.email} in this business.`);
      if (d.action === 'deactivate' && employee.isOwner) return invalid('OWNER_PROTECTED', "The business owner can't be deactivated.");
      if (d.action === 'deactivate' && (await this.access.isLastActiveAdmin(tenantId, employee.id))) {
        return invalid('LAST_ADMIN', `${d.email} is the last active administrator.`);
      }
      if (d.action === 'deactivate' && employee.status === UserStatus.DEACTIVATED) return invalid('EMPLOYEE_ALREADY_DEACTIVATED', `${d.email} is already deactivated.`);
      if (d.action === 'activate' && employee.status !== UserStatus.DEACTIVATED) return invalid('EMPLOYEE_ALREADY_ACTIVE', `${d.email} is already active.`);
    }

    if (d.action === 'resend_invite' && !(await this.employees.findPendingInvitation(tenantId, d.email))) {
      return invalid('INVITATION_NOT_FOUND', `No pending invitation for ${d.email}.`);
    }

    return { status: BulkRowStatus.VALID };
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
    return this.bulk.result(tenantId, TYPE, id, TEMPLATE_COLUMNS, format);
  }

  /** The same service methods as single actions, so the same rules and audit entries apply. */
  private async runRow(user: AuthUser, d: SheetRow): Promise<string | void> {
    const unsent = (r: { emailSent: boolean }) => (r.emailSent ? undefined : "Saved, but the invitation email couldn't be sent. Resend it once email is set up.");
    switch (d.action) {
      case 'invite':
        return unsent(await this.employees.invite(user, {
          email: d.email,
          fullName: d.full_name,
          phone: d.phone || undefined,
          access: { roles: splitList(d.role, false), branches: splitList(d.branches) },
        }));
      case 'activate':
      case 'deactivate': {
        const employee = await this.employees.findByEmail(user.tenantId, d.email);
        if (!employee) throw Object.assign(new Error(`No employee with email ${d.email}.`), { code: 'EMPLOYEE_NOT_FOUND' });
        await (d.action === 'activate' ? this.employees.reactivate(user, employee.id) : this.employees.deactivate(user, employee.id));
        return;
      }
      case 'resend_invite': {
        const invitation = await this.employees.findPendingInvitation(user.tenantId, d.email);
        if (!invitation) throw Object.assign(new Error(`No pending invitation for ${d.email}.`), { code: 'INVITATION_NOT_FOUND' });
        return unsent(await this.employees.resendInvitation(user, invitation.id));
      }
    }
  }

  private async branchCodes(tenantId: string): Promise<Set<string>> {
    const rows = await this.branches.find({ where: { tenantId }, select: { code: true } });
    return new Set(rows.map((b) => b.code));
  }
}
