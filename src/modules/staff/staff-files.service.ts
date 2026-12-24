/** Saves the directory or the leave list to a file: the filters of the list, phones and emails hidden as on screen, and every download recorded. */
import { BadRequestException, Injectable, ValidationPipe } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { FileFormatParam } from '../../common/bulk/bulk-routes';
import { writeCsv, writeXlsx } from '../../common/bulk/spreadsheet';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { hidePrivate } from '../access/private-details';
import { ATLAS } from '../notices/notice.entity';
import { auditOf } from './away.service';
import { LeaveService } from './leave.service';
import { ListLeaveQuery, ListStaffQuery } from './staff.dto';
import { StaffService } from './staff.service';
import { Who } from './workplace.service';

const MAX_ROWS = 50_000;
const word = (s: unknown) => String(s ?? '').replace(/^./, (c) => c.toUpperCase());

@Injectable()
export class StaffFilesService {
  private readonly pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  constructor(
    private readonly staff: StaffService,
    private readonly lists: LeaveService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async people(who: Who, user: AuthUser, format: FileFormatParam, filters: Record<string, unknown>) {
    const { data, total } = await this.staff.list(who, await this.query(ListStaffQuery, filters));
    this.fits(total);
    const seen = who.ws === ATLAS ? data : (hidePrivate(data, 'staff', await this.access.sees(user), user.userId) as typeof data);
    const rows = seen.map((p) => ({ Name: p.name, 'Staff number': p.staffNumber ?? '', 'Job title': p.jobTitle ?? '', Department: p.department ?? '', Teams: p.teams.map((t) => t.name).join(', '), 'Line manager': p.manager ?? '', 'People under them': String(p.reports), Started: p.startedOn ?? '', Email: p.email, Phone: p.phone ?? '', 'Away until': p.away ? (p.away.until ?? 'Not said') : '' }));
    return this.write(who, 'Staff directory', 'staff', format, filters, rows, ['Name', 'Staff number', 'Job title', 'Department', 'Teams', 'Line manager', 'People under them', 'Started', 'Email', 'Phone', 'Away until'], ['People under them']);
  }

  async leave(who: Who, _user: AuthUser, format: FileFormatParam, filters: Record<string, unknown>) {
    const { data, total } = await this.lists.list(who, await this.query(ListLeaveQuery, filters));
    this.fits(total);
    const rows = data.map((r: Record<string, any>) => ({ Number: r.number, Name: r.name, Department: r.department ?? '', Kind: r.type, 'First day': r.startsOn, 'Last day': r.endsOn, 'Working days': String(r.days), Status: word(r.status), 'Takes over': r.relief ?? '', 'Decided by': r.decidedByName ?? '', Asked: r.askedAt.toISOString().slice(0, 10) }));
    return this.write(who, 'Leave', 'leave', format, filters, rows, ['Number', 'Name', 'Department', 'Kind', 'First day', 'Last day', 'Working days', 'Status', 'Takes over', 'Decided by', 'Asked'], ['Working days']);
  }

  private async query<T extends object>(type: new () => T, { format: _format, ...filters }: Record<string, unknown>): Promise<T> {
    return Object.assign(await this.pipe.transform(filters, { type: 'query', metatype: type }), { page: 1, limit: MAX_ROWS });
  }
  private fits(total: number) {
    if (total > MAX_ROWS) throw new BadRequestException({ code: 'EXPORT_TOO_BIG', message: `That is ${total.toLocaleString('en-NG')} lines. One file holds ${MAX_ROWS.toLocaleString('en-NG')}: use the filters to take fewer.` });
  }
  private async write(who: Who, title: string, file: string, format: FileFormatParam, { format: _f, ...filters }: Record<string, unknown>, rows: Record<string, string>[], headings: string[], numbers: string[]) {
    await this.audit.record({ tenantId: auditOf(who.ws), actorUserId: who.userId, action: who.ws === ATLAS ? 'platform.staff_exported' : 'export.downloaded', entityType: 'export', details: { name: who.ws === ATLAS ? title.toLowerCase() : title, rows: rows.length, format, ...(Object.keys(filters).length && { filters }) } });
    const name = `${file}-${new Date().toISOString().slice(0, 10)}.${format}`;
    return format === FileFormatParam.CSV
      ? { buffer: writeCsv(headings, rows), type: 'text/csv; charset=utf-8', name }
      : { buffer: await writeXlsx(headings, rows, title, numbers), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name };
  }
}
