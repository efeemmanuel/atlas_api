/** The sheet and the list of counts as files; and a sheet filled in with Excel, brought back. */
import { BadRequestException, Injectable, ValidationPipe } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { FileFormatParam } from '../../common/bulk/bulk-routes';
import { parseCsv, parseXlsx, SheetRow, writeCsv, writeXlsx } from '../../common/bulk/spreadsheet';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { ListCountsQuery } from './counts.dto';
import { CountErrors } from './counts.errors';
import { CountsService } from './counts.service';

const MAX_ROWS = 50_000;
const STATUS: Record<string, string> = { counting: 'Counting', submitted: 'Waiting for approval', approved: 'Approved', cancelled: 'Cancelled' };
const date = (d: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const s = (v: number | null | undefined) => (v == null ? '' : String(v));

@Injectable()
export class CountFilesService {
  private readonly pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  constructor(
    private readonly counts: CountsService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async list(user: AuthUser, format: FileFormatParam, { format: _f, ...filters }: Record<string, unknown>) {
    await this.access.requireScope(user, 'counts.export');
    const q = Object.assign(await this.pipe.transform(filters, { type: 'query', metatype: ListCountsQuery }), { page: 1, limit: MAX_ROWS });
    const { data, total } = await this.counts.list(user, q);
    if (total > MAX_ROWS) throw new BadRequestException({ code: 'EXPORT_TOO_BIG', message: 'That is too much for one file. Use the filters to take fewer.' });
    const rows = data.map((c: any) => ({ Number: c.number, Name: c.name ?? '', Warehouse: c.location, Status: STATUS[c.status], Started: date(c.startedAt), Due: c.dueOn ?? '', Lines: s(c.lines), Counted: s(c.counted), Differences: s(c.different), Recounts: s(c.recounts), 'Counted by': c.submittedBy ?? c.counters.join(', '), 'Decided by': c.decidedBy ?? '', Decided: date(c.decidedAt) }));
    return this.write(user, 'Stock counts', 'stock-counts', format, rows, ['Number', 'Name', 'Warehouse', 'Status', 'Started', 'Due', 'Lines', 'Counted', 'Differences', 'Recounts', 'Counted by', 'Decided by', 'Decided'], ['Lines', 'Counted', 'Differences', 'Recounts'], filters);
  }

  /** What this person sees on the sheet, so a blind one has no system figures. Whoever counts may take it; others need the export permission. */
  async sheet(user: AuthUser, id: string, format: FileFormatParam) {
    const c = await this.counts.get(user, id);
    if (!c.canFill) await this.access.requireScope(user, 'counts.export');
    const system = c.seesSystem ? ['System', 'Difference'] : [];
    const rows = c.lines.map((x) => ({ Line: String(x.position + 1), SKU: x.sku, Product: x.product, Batch: x.batch ?? '', Expires: x.expiresAt ?? '', Unit: x.unit, Counted: s(x.counted), Note: x.note ?? '', ...(c.seesSystem && { System: s(x.expected), Difference: s(x.difference) }) }));
    return this.write(user, `Stock count ${c.number}`, c.number, format, rows, ['Line', 'SKU', 'Product', 'Batch', 'Expires', 'Unit', 'Counted', 'Note', ...system], ['Line', 'Counted', ...system]);
  }

  /** Good lines are saved; the others come back with what is wrong. An empty "Counted" leaves the line as it is. */
  async bring(user: AuthUser, id: string, file?: { originalname: string; buffer: Buffer }) {
    if (!file) throw CountErrors.file('Choose a file.');
    const c = await this.counts.get(user, id);
    if (c.status !== 'counting') throw CountErrors.notCounting(c.number);
    if (!c.canFill) throw CountErrors.notCounter();
    let read: { headers: string[]; rows: SheetRow[] };
    try {
      if (/\.csv$/i.test(file.originalname)) read = parseCsv(file.buffer.toString('utf8'));
      else if (/\.xlsx$/i.test(file.originalname)) read = await parseXlsx(file.buffer);
      else throw CountErrors.file('Use an Excel (.xlsx) or CSV file.');
    } catch (e) {
      throw e instanceof BadRequestException ? e : CountErrors.file("That file couldn't be read. Save it again as Excel or CSV.");
    }
    if (!['line', 'sku', 'counted'].every((h) => read.headers.includes(h))) throw CountErrors.file('The columns Line, SKU and Counted are needed. Take the sheet from Atlas first, fill in Counted, and bring it back.');
    const byLine = new Map(c.lines.map((x) => [x.position + 1, x]));
    const good = new Map<string, { id: string; counted: number; note?: string | null }>(), problems: { row: number; message: string }[] = [];
    read.rows.forEach((r, i) => {
      if (!r.counted) return;
      const say = (message: string) => problems.push({ row: i + 2, message });
      const line = byLine.get(Number(r.line)), n = Number(r.counted.replace(/[,\s]/g, ''));
      if (!line || line.sku !== r.sku) return say(`${r.product || r.sku || 'This line'} is not line ${r.line || '?'} of ${c.number}.`);
      if (!Number.isFinite(n) || n < 0 || n > 99_999_999_999) return say(`"${r.counted}" is not a count for ${line.product}.`);
      if (Math.round(n * 1000) !== n * 1000 && Math.abs(Math.round(n * 1000) - n * 1000) > 1e-6) return say(`${line.product}: at most 3 decimals.`);
      if (line.wholeOnly && !Number.isInteger(n)) return say(`${line.product} is counted in ${line.unit}, which needs whole numbers.`);
      if (good.has(line.id)) return say(`${line.product} is in the file twice.`);
      good.set(line.id, { id: line.id, counted: n, ...('note' in r && { note: r.note.slice(0, 300) || null }) });
    });
    if (good.size) await this.counts.save(user, id, [...good.values()]);
    return { saved: good.size, problems: problems.slice(0, 50), sheet: await this.counts.get(user, id) };
  }

  private async write(user: AuthUser, title: string, file: string, format: FileFormatParam, rows: SheetRow[], headings: string[], numbers: string[], filters: object = {}) {
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'export.downloaded', entityType: 'export', details: { name: title, rows: rows.length, format, ...(Object.keys(filters).length && { filters }) } });
    const name = `${file}-${new Date().toISOString().slice(0, 10)}.${format}`;
    return format === FileFormatParam.CSV
      ? { buffer: writeCsv(headings, rows), type: 'text/csv; charset=utf-8', name }
      : { buffer: await writeXlsx(headings, rows, title, numbers), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name };
  }
}
