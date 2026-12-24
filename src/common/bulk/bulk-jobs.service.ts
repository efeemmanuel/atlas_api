/**
 * BulkJobsService: the shared part of every bulk upload (employees, products, later customers).
 *
 *  1. readSheet():  read a .csv/.xlsx and check columns and size.
 *  2. createJob():  the module checks each row itself, then saves the job as "ready" (the preview).
 *  3. confirm():    runs the valid rows in the background, one by one, using the module's runRow().
 *                   A failed row is recorded and the job moves on.
 *  4. cancel(), result(), get(), listRows().
 *
 * Every lookup includes the job `type`, so an employees job can't be opened from the products routes.
 */
import { HttpException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { JobsService } from '../jobs/jobs.service';
import { AuthUser } from '../decorators/current-user.decorator';
import { BulkJob, BulkJobRow, BulkJobStatus, BulkRowStatus } from './bulk-job.entity';
import { BulkErrors, MAX_ROWS } from './bulk.errors';
import { SheetRow, parseCsv, parseXlsx, writeCsv, writeXlsx } from './spreadsheet';

export interface UploadedSheet {
  originalname: string;
  buffer: Buffer;
}

/** One checked row, ready to save. */
export type CheckedRow = { rowNumber: number; data: SheetRow; status: BulkRowStatus; errorCode?: string; errorMessage?: string };

export type FileFormat = 'csv' | 'xlsx';
/** May return a note for the row: it worked, but there is something to know. */
export type RunRow = (data: SheetRow) => Promise<string | void>;
/** The same, for whoever confirmed the job. `scope` is whatever was given to confirm(). */
export type RunRowFor = (user: AuthUser, data: SheetRow, scope: any) => Promise<string | void>;

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

@Injectable()
export class BulkJobsService {
  constructor(
    @InjectRepository(BulkJob) private readonly jobs: Repository<BulkJob>,
    @InjectRepository(BulkJobRow) private readonly rows: Repository<BulkJobRow>,
    private readonly audit: AuditService,
    private readonly background: JobsService,
  ) {}

  /**
   * Says how one kind of upload runs its rows (in the module's onModuleInit). If the server stops half-way, the job goes on from
   * the first row that isn't done.
   */
  runs(type: string, runRow: RunRowFor) {
    this.background.handle(
      `bulk.${type}`,
      async ({ id, user, scope }: { id: string; user: AuthUser; scope: unknown }, { interrupted }) => {
        const job = await this.jobs.findOne({ where: { id, tenantId: user.tenantId } });
        if (job && [BulkJobStatus.RUNNING, BulkJobStatus.CANCELLED].includes(job.status)) await this.run(user, job, (d) => runRow(user, d, scope), interrupted);
      },
      { waits: [5, 30, 120], gaveUp: ({ id }) => this.jobs.update({ id, status: BulkJobStatus.RUNNING }, { status: BulkJobStatus.FAILED, finishedAt: new Date() }) },
    );
  }

  // ------------------------------------------------------------ files

  /** A template file with the columns and a couple of example rows. */
  async template(columns: string[], examples: SheetRow[], format: FileFormat, name: string) {
    return format === 'xlsx'
      ? { buffer: await writeXlsx(columns, examples, 'Template'), type: XLSX_TYPE, name: `${name}-template.xlsx` }
      : { buffer: writeCsv(columns, examples), type: 'text/csv', name: `${name}-template.csv` };
  }

  /**
   * Reads the file and returns its rows with only the known columns (missing cells become "").
   * Throws a clear error for a missing, wrong, unreadable, empty or too-large file.
   */
  async readSheet(file: UploadedSheet | undefined, columns: string[], required: string[]): Promise<SheetRow[]> {
    if (!file) throw BulkErrors.fileMissing();
    const sheet = await readFile(file);
    const missing = required.filter((c) => !sheet.headers.includes(c));
    if (missing.length) throw BulkErrors.columnsMissing(missing);
    if (sheet.rows.length === 0) throw BulkErrors.fileEmpty();
    if (sheet.rows.length > MAX_ROWS) throw BulkErrors.fileTooLarge();
    return sheet.rows.map((raw) => Object.fromEntries(columns.map((c) => [c, raw[c] ?? ''])));
  }

  // ------------------------------------------------------------ jobs

  async createJob(user: AuthUser, type: string, fileName: string, checked: CheckedRow[]): Promise<BulkJob> {
    const validRows = checked.filter((r) => r.status === BulkRowStatus.VALID).length;
    const job = await this.jobs.save(
      this.jobs.create({
        tenantId: user.tenantId,
        type,
        fileName: fileName.slice(0, 255),
        totalRows: checked.length,
        validRows,
        createdBy: user.userId,
      }),
    );
    // Save rows in chunks so a 2,000-row file is a handful of queries, not 2,000.
    for (let i = 0; i < checked.length; i += 500) {
      await this.rows.insert(checked.slice(i, i + 500).map((r) => ({ ...r, jobId: job.id })) as BulkJobRow[]);
    }
    await this.record(user, 'bulk_job.uploaded', job.id, { type, fileName: job.fileName, totalRows: job.totalRows, validRows });
    return job;
  }

  async get(tenantId: string, type: string, id: string): Promise<BulkJob> {
    const job = await this.jobs.findOne({ where: { id, tenantId, type } });
    if (!job) throw BulkErrors.jobNotFound();
    return job;
  }

  async listRows(tenantId: string, type: string, id: string, status?: BulkRowStatus) {
    await this.get(tenantId, type, id); // also checks the job belongs to this business
    return this.rows.find({ where: { jobId: id, ...(status && { status }) }, order: { rowNumber: 'ASC' } });
  }

  /**
   * Hands the valid rows to the background and returns straight away with status "running".
   */
  async confirm(user: AuthUser, type: string, id: string, scope?: unknown): Promise<BulkJob> {
    const job = await this.get(user.tenantId, type, id);
    if (job.status !== BulkJobStatus.READY) throw BulkErrors.jobNotReady(job.status);
    if (job.validRows === 0) throw BulkErrors.nothingToRun();

    // Only one running job per business. The WHERE on status also stops a double click starting it twice.
    if (await this.jobs.exists({ where: { tenantId: user.tenantId, status: BulkJobStatus.RUNNING } })) throw BulkErrors.jobAlreadyRunning();
    const started = await this.jobs.update({ id, tenantId: user.tenantId, status: BulkJobStatus.READY }, { status: BulkJobStatus.RUNNING });
    if (!started.affected) throw BulkErrors.jobNotReady('already started');
    job.status = BulkJobStatus.RUNNING;

    await this.record(user, 'bulk_job.confirmed', id);
    try {
      await this.background.add(`bulk.${type}`, { id, user, scope }, { tenantId: user.tenantId, key: `bulk:${id}` });
    } catch (e) {
      await this.jobs.update({ id, status: BulkJobStatus.RUNNING }, { status: BulkJobStatus.READY });
      throw e;
    }
    return job;
  }

  /** Runs each valid row on its own; a failure is recorded on that row and the job moves on. */
  async run(user: AuthUser, job: BulkJob, runRow: RunRow, interrupted = false): Promise<void> {
    const rows = await this.rows.find({ where: { jobId: job.id, status: BulkRowStatus.VALID }, order: { rowNumber: 'ASC' } });
    // Not zero when the job goes on after a stop.
    let success = await this.rows.count({ where: { jobId: job.id, status: BulkRowStatus.DONE } });
    let failed = await this.rows.count({ where: { jobId: job.id, status: BulkRowStatus.FAILED } });

    for (const [i, row] of rows.entries()) {
      // Check for "cancel" every 25 rows.
      if (i % 25 === 0 && (await this.jobs.findOne({ where: { id: job.id } }))?.status === BulkJobStatus.CANCELLED) {
        await this.rows.update({ jobId: job.id, status: BulkRowStatus.VALID }, { status: BulkRowStatus.SKIPPED });
        return;
      }
      try {
        const note = await runRow(row.data);
        await this.rows.update({ id: row.id }, { status: BulkRowStatus.DONE, ...(note && { errorMessage: note.slice(0, 300) }) });
        success++;
      } catch (err) {
        const { code, message: why } = describeError(err);
        // The server stopped while it was on this row, perhaps after saving it.
        const message = interrupted && i === 0 ? `The server restarted on this row, so it may already be saved. Check it. (${why})` : why;
        await this.rows.update({ id: row.id }, { status: BulkRowStatus.FAILED, errorCode: code, errorMessage: message.slice(0, 300) });
        failed++;
      }
      if ((i + 1) % 25 === 0) await this.jobs.update({ id: job.id }, { successCount: success, failedCount: failed });
    }

    await this.jobs.update(
      { id: job.id, status: BulkJobStatus.RUNNING },
      { status: BulkJobStatus.COMPLETED, successCount: success, failedCount: failed, finishedAt: new Date() },
    );
    await this.record(user, 'bulk_job.completed', job.id, { success, failed });
  }

  /** Before it starts, or while it runs (rows not yet run are marked skipped). */
  async cancel(user: AuthUser, type: string, id: string): Promise<BulkJob> {
    const job = await this.get(user.tenantId, type, id);
    if (job.status !== BulkJobStatus.READY && job.status !== BulkJobStatus.RUNNING) throw BulkErrors.jobFinished(job.status);

    const wasReady = job.status === BulkJobStatus.READY; // read before the update below
    await this.jobs.update({ id, tenantId: user.tenantId }, { status: BulkJobStatus.CANCELLED, finishedAt: new Date() });
    // A running job marks its own remaining rows as skipped when it notices the cancel.
    if (wasReady) await this.rows.update({ jobId: id, status: BulkRowStatus.VALID }, { status: BulkRowStatus.SKIPPED });
    await this.record(user, 'bulk_job.cancelled', id);
    return this.get(user.tenantId, type, id);
  }

  /** Every row as uploaded, plus what happened to it. */
  async result(tenantId: string, type: string, id: string, columns: string[], format: FileFormat) {
    const job = await this.get(tenantId, type, id);
    const rows = await this.listRows(tenantId, type, id);
    const headers = ['row', ...columns, 'result', 'error_code', 'error_message'];
    const data = rows.map((r) => ({
      row: String(r.rowNumber),
      ...r.data,
      result: r.status,
      error_code: r.errorCode ?? '',
      error_message: r.errorMessage ?? '',
    }));
    const base = job.fileName.replace(/\.(csv|xlsx)$/i, '').replace(/[^\w.-]+/g, '_') || type;
    return format === 'xlsx'
      ? { buffer: await writeXlsx(headers, data, 'Result'), type: XLSX_TYPE, name: `${base}-result.xlsx` }
      : { buffer: writeCsv(headers, data), type: 'text/csv', name: `${base}-result.csv` };
  }

  private record(user: AuthUser, action: string, jobId: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'bulk_job', entityId: jobId, details });
  }
}

/** Picks the file reader from the extension; a file that won't parse is FILE_UNREADABLE. */
async function readFile(file: UploadedSheet) {
  const name = file.originalname.toLowerCase();
  try {
    if (name.endsWith('.csv')) return parseCsv(file.buffer.toString('utf8'));
    if (name.endsWith('.xlsx')) return await parseXlsx(file.buffer);
  } catch {
    throw BulkErrors.fileUnreadable();
  }
  throw BulkErrors.fileTypeInvalid();
}

/** Reads code + message from a Nest exception (or a plain error) for the result file. */
function describeError(err: unknown): { code: string; message: string } {
  if (err instanceof HttpException) {
    const body = err.getResponse() as { code?: string; message?: string | string[] };
    return { code: body.code ?? 'ROW_FAILED', message: [body.message ?? err.message].flat().join(' ') };
  }
  const e = err as { code?: string; message?: string };
  return { code: e.code ?? 'ROW_FAILED', message: e.message ?? 'Unexpected error.' };
}

/** "LAG; abj" -> ["LAG", "ABJ"]. Accepts ; or , as separators. */
export const splitList = (value: string, upper = true) =>
  (value ?? '').split(/[;,]/).map((s) => (upper ? s.trim().toUpperCase() : s.trim())).filter(Boolean);
