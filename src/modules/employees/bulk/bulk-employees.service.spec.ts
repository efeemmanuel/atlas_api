/**
 * Tests for bulk employee uploads: file reading (CSV + Excel), row checks,
 * running rows independently, cancelling, and the result file.
 */
import { ConflictException, HttpException } from '@nestjs/common';
import { AuditService } from '../../../common/audit/audit.service';
import { AuthUser } from '../../../common/decorators/current-user.decorator';
import { UserStatus } from '../../auth/entities/user.entity';
import { BulkEmployeesService } from './bulk-employees.service';
import { BulkJobStatus, BulkRowStatus } from '../../../common/bulk/bulk-job.entity';
import { BulkJobsService } from '../../../common/bulk/bulk-jobs.service';
import { parseCsv, parseXlsx, writeCsv, writeXlsx } from '../../../common/bulk/spreadsheet';

// ------------------------------------------------------------ spreadsheet helpers

describe('spreadsheet', () => {
  it('reads CSV with quotes, commas inside quotes, CRLF, a BOM and messy headers', () => {
    const { headers, rows } = parseCsv('\uFEFFAction, Email ,Full Name\r\ninvite,a@x.com,"Bello, Tunde ""TB"""\r\n\r\n');
    expect(headers).toEqual(['action', 'email', 'full_name']);
    expect(rows).toEqual([{ action: 'invite', email: 'a@x.com', full_name: 'Bello, Tunde "TB"' }]);
  });

  it('writes CSV that reads back the same, and neutralises formulas', () => {
    const csv = writeCsv(['email', 'note'], [{ email: 'a@x.com', note: '=HYPERLINK("bad")' }]).toString('utf8');
    expect(parseCsv(csv).rows[0]).toEqual({ email: 'a@x.com', note: `'=HYPERLINK("bad")` });
  });

  it('writes and reads Excel files', async () => {
    const buffer = await writeXlsx(['action', 'email'], [{ action: 'invite', email: 'a@x.com' }]);
    expect((await parseXlsx(buffer)).rows).toEqual([{ action: 'invite', email: 'a@x.com' }]);
  });
});

// ------------------------------------------------------------ bulk service

let seq = 0;
const matches = (row: any, where: any) => Object.entries(where).every(([k, v]) => row[k] === v);

class FakeRepo {
  rows: any[] = [];
  create(data: object) { return { status: BulkJobStatus.READY, successCount: 0, failedCount: 0, finishedAt: null, ...data }; }
  async save(row: any) { if (!row.id) { row.id = `job-${++seq}`; this.rows.push(row); } return row; }
  async insert(rows: any[]) { rows.forEach((r) => this.rows.push({ id: `row-${++seq}`, errorCode: null, errorMessage: null, ...r })); }
  async findOne({ where }: any) { return this.rows.find((r) => matches(r, where)) ?? null; }
  async count({ where }: any) { return this.rows.filter((r) => matches(r, where)).length; }
  async exists({ where }: any) { return this.rows.some((r) => matches(r, where)); }
  async find({ where }: any) { return this.rows.filter((r) => matches(r, where)).sort((a, b) => a.rowNumber - b.rowNumber); }
  async update(where: any, changes: object) {
    const hits = this.rows.filter((r) => matches(r, where));
    hits.forEach((r) => Object.assign(r, changes));
    return { affected: hits.length };
  }
}

const owner: AuthUser = { userId: 'u-owner', tenantId: 't-1', email: 'ada@chifoods.com' };

async function expectError(promise: Promise<unknown>, code: string) {
  const err = await promise.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getResponse()).toMatchObject({ code });
}

const csvFile = (text: string, name = 'staff.csv') => ({ originalname: name, buffer: Buffer.from(text, 'utf8') });

describe('BulkEmployeesService', () => {
  let jobs: FakeRepo;
  let rows: FakeRepo;
  let employees: Record<string, jest.Mock>;
  let access: any;
  let service: BulkEmployeesService;

  beforeEach(() => {
    jobs = new FakeRepo();
    rows = new FakeRepo();
    const branches = { find: async () => [{ code: 'HQ' }, { code: 'LAG' }] };
    const staff: Record<string, any> = {
      'obi@chifoods.com': { id: 'u-obi', email: 'obi@chifoods.com', status: UserStatus.ACTIVE, isOwner: false },
      'old@chifoods.com': { id: 'u-old', email: 'old@chifoods.com', status: UserStatus.DEACTIVATED, isOwner: false },
      'ada@chifoods.com': { id: 'u-owner', email: 'ada@chifoods.com', status: UserStatus.ACTIVE, isOwner: true },
    };
    access = {
      getAccess: jest.fn(async () => new Map([['roles.assign', 'all']])),
      isLastActiveAdmin: jest.fn(async () => false),
      findAccessProblem: jest.fn(async (_t: string, a: any) => (a.roles?.includes('Pilot') ? { code: 'ROLE_NOT_FOUND', message: 'nope' } : null)),
    };
    employees = {
      emailRegistered: jest.fn(async (email: string) => email in staff || email === 'kofi@haulage.com.gh'),
      hasPendingInvitation: jest.fn(async () => false),
      findByEmail: jest.fn(async (_t: string, email: string) => staff[email] ?? null),
      findPendingInvitation: jest.fn(async (_t: string, email: string) => (email === 'pending@chifoods.com' ? { id: 'inv-1' } : null)),
      invite: jest.fn(async () => ({})),
      deactivate: jest.fn(async () => ({})),
      reactivate: jest.fn(async () => ({})),
      resendInvitation: jest.fn(async () => ({})),
    };
    const bulk = new BulkJobsService(jobs as any, rows as any, { record: jest.fn() } as unknown as AuditService, { add: jest.fn() } as any);
    service = new BulkEmployeesService(bulk, branches as any, employees as any, access as any);
  });

  const header = 'action,email,full_name,phone,role,branches\n';

  it('checks every row and explains each problem (the preview)', async () => {
    const job = await service.upload(owner, csvFile(header + [
      'invite,new1@chifoods.com,Tunde Bello,,Dispatcher,LAG',     // 2 valid
      'invite,not-an-email,X,,,',                                   // 3 bad email
      'invite,new1@chifoods.com,Tunde Again,,,',                   // 4 duplicate in file
      'invite,new2@chifoods.com,,,,',                               // 5 no name
      'invite,new3@chifoods.com,Bisi,,,ABJ',                        // 6 unknown branch
      'invite,kofi@haulage.com.gh,Kofi,,,',                         // 7 already registered
      'deactivate,ada@chifoods.com,,,,',                            // 8 owner
      'deactivate,ghost@chifoods.com,,,,',                          // 9 not an employee
      'activate,obi@chifoods.com,,,,',                              // 10 already active
      'resend_invite,nobody@chifoods.com,,,,',                      // 11 no pending invite
      'promote,obi@chifoods.com,,,,',                               // 12 unknown action
      'deactivate,obi@chifoods.com,,,,',                            // 13 obi already used in row 10
    ].join('\n')));

    expect(job).toMatchObject({ status: BulkJobStatus.READY, totalRows: 12, validRows: 1 });
    const invalid = await service.listRows('t-1', job.id, BulkRowStatus.INVALID);
    expect(invalid.map((r) => [r.rowNumber, r.errorCode])).toEqual([
      [3, 'ROW_EMAIL_INVALID'],
      [4, 'ROW_DUPLICATE_IN_FILE'],
      [5, 'ROW_FULL_NAME_MISSING'],
      [6, 'BRANCH_NOT_FOUND'],
      [7, 'EMAIL_ALREADY_REGISTERED'],
      [8, 'OWNER_PROTECTED'],
      [9, 'EMPLOYEE_NOT_FOUND'],
      [10, 'EMPLOYEE_ALREADY_ACTIVE'],
      [11, 'INVITATION_NOT_FOUND'],
      [12, 'ROW_ACTION_INVALID'],
      [13, 'ROW_DUPLICATE_IN_FILE'],
    ]);
    // Nothing has been changed yet.
    expect(employees.invite).not.toHaveBeenCalled();
    expect(employees.deactivate).not.toHaveBeenCalled();
  });

  it('refuses rows that give a role when the person may not give roles', async () => {
    access.getAccess.mockResolvedValue(new Map([['employees.invite', 'all']]));
    const job = await service.upload(owner, csvFile(header + ['invite,a@chifoods.com,Bisi Ade,,Administrator,', 'invite,b@chifoods.com,Tunde Bello,,,'].join('\n')));
    expect(job.validRows).toBe(1);
    expect((await service.listRows('t-1', job.id, BulkRowStatus.INVALID)).map((r) => r.errorCode)).toEqual(['PERMISSION_DENIED']);
  });

  it('a file with 3 bad rows out of 100 runs the other 97 and reports the 3', async () => {
    const lines = Array.from({ length: 100 }, (_, i) =>
      [3, 50, 99].includes(i) ? `invite,bad-email-${i},Person ${i},,,` : `invite,person${i}@chifoods.com,Person ${i},,,`,
    );
    const job = await service.upload(owner, csvFile(header + lines.join('\n')));
    expect(job.validRows).toBe(97);

    await jobs.update({ id: job.id }, { status: BulkJobStatus.RUNNING });
    await service.run(owner, job);

    expect(employees.invite).toHaveBeenCalledTimes(97);
    expect(await service.get('t-1', job.id)).toMatchObject({ status: BulkJobStatus.COMPLETED, successCount: 97, failedCount: 0 });
    expect(await service.listRows('t-1', job.id, BulkRowStatus.INVALID)).toHaveLength(3);
  });

  it('one row failing while running does not stop the rest', async () => {
    employees.invite.mockImplementationOnce(async () => {
      throw new ConflictException({ code: 'INVITATION_PENDING', message: 'Already invited.' });
    });
    const job = await service.upload(owner, csvFile(header + 'invite,a@chifoods.com,A,,,\ninvite,b@chifoods.com,B,,,'));
    await jobs.update({ id: job.id }, { status: BulkJobStatus.RUNNING });
    await service.run(owner, job);

    const all = await service.listRows('t-1', job.id);
    expect(all.map((r) => [r.status, r.errorCode])).toEqual([[BulkRowStatus.FAILED, 'INVITATION_PENDING'], [BulkRowStatus.DONE, null]]);
    expect(await service.get('t-1', job.id)).toMatchObject({ successCount: 1, failedCount: 1 });
  });

  it('passes the right details to the single-action methods', async () => {
    const job = await service.upload(owner, csvFile(header + 'invite,tunde@chifoods.com,Tunde Bello,0803 123 4567,Dispatcher,lag;hq\nresend_invite,pending@chifoods.com,,,,\nactivate,old@chifoods.com,,,,'));
    await jobs.update({ id: job.id }, { status: BulkJobStatus.RUNNING });
    await service.run(owner, job);

    expect(employees.invite).toHaveBeenCalledWith(owner, {
      email: 'tunde@chifoods.com', fullName: 'Tunde Bello', phone: '0803 123 4567', access: { roles: ['Dispatcher'], branches: ['LAG', 'HQ'] },
    });
    expect(employees.resendInvitation).toHaveBeenCalledWith(owner, 'inv-1');
    expect(employees.reactivate).toHaveBeenCalledWith(owner, 'u-old');
  });

  it('rejects bad files with a clear reason', async () => {
    await expectError(service.upload(owner, undefined), 'FILE_MISSING');
    await expectError(service.upload(owner, csvFile(header, 'staff.pdf')), 'FILE_TYPE_INVALID');
    await expectError(service.upload(owner, csvFile('email,full_name\na@x.com,A')), 'FILE_COLUMNS_MISSING');
    await expectError(service.upload(owner, csvFile(header)), 'FILE_EMPTY');
    await expectError(service.upload(owner, csvFile(header + 'invite,a@x.com,A,,,\n'.repeat(2001))), 'FILE_TOO_LARGE');
    await expectError(service.upload(owner, { originalname: 'staff.xlsx', buffer: Buffer.from('not really excel') }), 'FILE_UNREADABLE');
  });

  it('reads Excel uploads the same way', async () => {
    const buffer = await writeXlsx(['Action', 'Email', 'Full Name'], [{ Action: 'invite', Email: 'Tunde@ChiFoods.com', 'Full Name': 'Tunde' }]);
    const job = await service.upload(owner, { originalname: 'staff.xlsx', buffer });
    expect(job.validRows).toBe(1);
    expect((await service.listRows('t-1', job.id))[0].data.email).toBe('tunde@chifoods.com');
  });

  it('goes on from the first row that is not done after a stop', async () => {
    const job = await service.upload(owner, csvFile(`${header}invite,tola@x.com,Tola Ade,,Dispatcher,LAG\ninvite,bola@x.com,Bola Ade,,Dispatcher,LAG`));
    expect(rows.rows.filter((r) => r.status === BulkRowStatus.VALID)).toHaveLength(2);
    rows.rows[0].status = BulkRowStatus.DONE; // the server stopped here
    job.status = BulkJobStatus.RUNNING;
    await service.run(owner, job);
    expect(job).toMatchObject({ status: BulkJobStatus.COMPLETED, successCount: 2, failedCount: 0 });
  });

  it('says so when the server stopped on a row that may be saved', async () => {
    const job = await service.upload(owner, csvFile(`${header}invite,tola@x.com,Tola Ade,,Dispatcher,LAG\ninvite,bola@x.com,Bola Ade,,Dispatcher,LAG`));
    job.status = BulkJobStatus.RUNNING;
    const runs = new BulkJobsService(jobs as any, rows as any, { record: jest.fn() } as unknown as AuditService, { add: jest.fn() } as any);
    await runs.run(owner, job, async () => { throw new Error('Already registered.'); }, true);
    expect(rows.rows.map((r) => r.errorMessage)).toEqual([expect.stringMatching(/may already be saved.*Already registered/), 'Already registered.']);
  });

  it('confirm: only ready jobs, only one running per business, and not with zero valid rows', async () => {
    const empty = await service.upload(owner, csvFile(header + 'invite,bad,X,,,'));
    await expectError(service.confirm(owner, empty.id), 'BULK_JOB_NO_VALID_ROWS');

    const a = await service.upload(owner, csvFile(header + 'invite,a@chifoods.com,A,,,'));
    const b = await service.upload(owner, csvFile(header + 'invite,b@chifoods.com,B,,,'));
    await jobs.update({ id: a.id }, { status: BulkJobStatus.RUNNING }); // pretend A is running
    await expectError(service.confirm(owner, b.id), 'BULK_JOB_RUNNING');
    await expectError(service.confirm(owner, a.id), 'BULK_JOB_NOT_READY');
  });

  it('cancelling before running skips the rows; a finished job cannot be cancelled', async () => {
    const job = await service.upload(owner, csvFile(header + 'invite,a@chifoods.com,A,,,'));
    expect((await service.cancel(owner, job.id)).status).toBe(BulkJobStatus.CANCELLED);
    expect((await service.listRows('t-1', job.id))[0].status).toBe(BulkRowStatus.SKIPPED);
    await expectError(service.cancel(owner, job.id), 'BULK_JOB_FINISHED');
  });

  it('the result file lists every row with what happened', async () => {
    const job = await service.upload(owner, csvFile(header + 'invite,a@chifoods.com,A,,,\ninvite,bad,B,,,'));
    const file = await service.result('t-1', job.id, 'csv');
    const { rows: out } = parseCsv(file.buffer.toString('utf8'));
    expect(file.name).toBe('staff-result.csv');
    expect(out.map((r) => [r.row, r.email, r.result, r.error_code])).toEqual([
      ['2', 'a@chifoods.com', 'valid', ''],
      ['3', 'bad', 'invalid', 'ROW_EMAIL_INVALID'],
    ]);
  });

  it("can't see another business's job", async () => {
    const job = await service.upload(owner, csvFile(header + 'invite,a@chifoods.com,A,,,'));
    await expectError(service.get('t-2', job.id), 'BULK_JOB_NOT_FOUND');
  });
});
