/**
 * Scheduled reports: any download, made again every day, week or month and sent to the people chosen.
 *
 * Each person gets a file built with their own rights, exactly as if they had pressed the download button themselves:
 * somebody who may not download that list gets nothing, and the owner hears why. Files are kept 30 days, and only the
 * person they were made for can open them. Notices go out in the app and by email, with a link; no file is attached.
 */
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, LessThan, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { FileFormatParam } from '../../common/bulk/bulk-routes';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { SECRETS } from '../access/private-details';
import { ExportName, KINDS } from '../exports/export-kinds';
import { ExportsService } from '../exports/exports.service';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import { ReportFile, ReportSchedule } from './schedule.entity';
import { ScheduleDto, UpdateScheduleDto } from './schedules.dto';
import { nextRun } from './when';

const KEEP_DAYS = 30;
const MAX_PER_PERSON = 20;

@Injectable()
export class SchedulesService {
  private readonly logger = new Logger(SchedulesService.name);

  constructor(
    @InjectRepository(ReportSchedule) private readonly repo: Repository<ReportSchedule>,
    @InjectRepository(ReportFile) private readonly files: Repository<ReportFile>,
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly exports: ExportsService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
  ) {}

  mine(user: AuthUser) {
    return this.repo.find({ where: { tenantId: user.tenantId, ownerId: user.userId }, order: { createdAt: 'DESC' } });
  }

  /** Files made for me in the last 30 days. */
  received(user: AuthUser) {
    return this.files.find({ where: { tenantId: user.tenantId, userId: user.userId }, order: { createdAt: 'DESC' }, take: 100 });
  }

  async open(user: AuthUser, id: string) {
    const f = await this.files.createQueryBuilder('f').addSelect('f.file').where('f.id = :id AND f.tenant_id = :t AND f.user_id = :u AND f.expires_at > now()', { id, t: user.tenantId, u: user.userId }).getOne();
    if (!f) throw new NotFoundException({ code: 'REPORT_FILE_NOT_FOUND', message: 'That file was not found, or it is more than 30 days old.' });
    if (!f.openedAt) await this.files.update(f.id, { openedAt: new Date() });
    return { buffer: f.file, type: f.contentType, name: f.fileName };
  }

  async create(user: AuthUser, dto: ScheduleDto) {
    if ((await this.repo.count({ where: { tenantId: user.tenantId, ownerId: user.userId } })) >= MAX_PER_PERSON) throw new BadRequestException({ code: 'TOO_MANY_SCHEDULES', message: `One person can schedule at most ${MAX_PER_PERSON} reports.` });
    const s = this.repo.create({ ...dto, filters: dto.filters ?? {}, format: dto.format ?? 'xlsx', day: dto.day ?? 1, hour: dto.hour ?? 8, tenantId: user.tenantId, ownerId: user.userId });
    await this.check(user, s);
    s.nextRunAt = await this.next(s);
    await this.repo.save(s);
    await this.record(user, 'report_schedule.created', s);
    return s;
  }

  async update(user: AuthUser, id: string, dto: UpdateScheduleDto) {
    const s = await this.get(user, id);
    Object.assign(s, Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)));
    await this.check(user, s);
    s.nextRunAt = await this.next(s);
    await this.repo.save(s);
    await this.record(user, 'report_schedule.updated', s);
    return s;
  }

  async remove(user: AuthUser, id: string) {
    const s = await this.get(user, id);
    await this.repo.delete(s.id);
    await this.record(user, 'report_schedule.removed', s);
  }

  /** Send it now, as well as on its days. */
  async runNow(user: AuthUser, id: string) {
    return this.run(await this.get(user, id), false);
  }

  // ================================================================ on time

  async runDue() {
    const due: ReportSchedule[] = await this.repo
      .createQueryBuilder('s')
      .innerJoin('tenants', 't', "t.id = s.tenant_id AND t.status = 'active'")
      .innerJoin('tenant_modules', 'm', "m.tenant_id = s.tenant_id AND m.module_key = 'reports' AND m.enabled")
      .where('s.active AND s.next_run_at <= now()')
      .getMany();
    for (const s of due) await this.run(s, true).catch((e) => this.logger.error(`Scheduled report ${s.id} failed: ${e}`));
    await this.files.delete({ expiresAt: LessThan(new Date()) });
  }

  private async run(s: ReportSchedule, onTime: boolean) {
    // Claim this run first, so two at once send it only once.
    if (onTime) {
      const claimed = await this.repo.createQueryBuilder().update().set({ nextRunAt: await this.next(s) }).where('id = :id AND next_run_at = :at', { id: s.id, at: s.nextRunAt }).execute();
      if (!claimed.affected) return { sent: 0, problems: [] as string[] };
    }
    const people: { id: string; name: string; email: string }[] = await this.db.query(`SELECT id, full_name AS name, email FROM users WHERE tenant_id = $1 AND status = 'active' AND id = ANY($2::uuid[])`, [s.tenantId, s.recipients]);
    const problems: string[] = [];
    let sent = 0;
    for (const p of people) {
      try {
        const as: AuthUser = { userId: p.id, tenantId: s.tenantId, email: p.email };
        const sees = await this.access.sees(as);
        as.hidden = SECRETS.filter((k) => sees.get(k) !== 'all');
        const file = await this.exports.file(as, s.export as ExportName, s.format === 'csv' ? FileFormatParam.CSV : FileFormatParam.XLSX, s.filters);
        const saved = await this.files.save(this.files.create({ tenantId: s.tenantId, scheduleId: s.id, userId: p.id, name: s.name, fileName: file.name, contentType: file.type, file: file.buffer, size: file.buffer.length, expiresAt: new Date(Date.now() + KEEP_DAYS * 86_400_000) }));
        await this.notices.tell(s.tenantId, [p.id], { title: `Your report "${s.name}" is ready`, detail: `${KINDS[s.export as ExportName].title}, as ${s.format === 'csv' ? 'a CSV' : 'an Excel'} file. It can be opened for ${KEEP_DAYS} days.`, href: `/reports/files/${saved.id}`, email: true });
        sent++;
      } catch (e) {
        problems.push(`${p.name}: ${(e as { response?: { message?: string } }).response?.message ?? (e as Error).message}`);
      }
    }
    const gone = s.recipients.length - people.length;
    if (gone > 0) problems.push(`${gone} ${gone === 1 ? 'person' : 'people'} can no longer sign in.`);
    await this.repo.update(s.id, { lastRunAt: new Date(), lastProblem: problems.length ? problems.join(' ').slice(0, 500) : null });
    if (problems.length && onTime) await this.notices.tell(s.tenantId, [s.ownerId], { title: `"${s.name}" could not go to everybody`, detail: problems.join(' ').slice(0, 300), href: '/reports?tab=scheduled' });
    return { sent, problems };
  }

  /** The owner must be allowed to download it, and everybody it goes to must be a person of the business. */
  private async check(user: AuthUser, s: ReportSchedule) {
    const kind = KINDS[s.export as ExportName];
    const access = await this.access.getAccess(user.tenantId, user.userId);
    if (!access.has(`${kind.area}.export`) || (kind.module && !(await this.settings.isModuleEnabled(user.tenantId, kind.module)))) {
      throw new BadRequestException({ code: 'SCHEDULE_INVALID', message: `You can't download ${kind.title.toLowerCase()} yourself, so you can't schedule it.` });
    }
    if (s.every === 'week' && s.day > 7) throw new BadRequestException({ code: 'SCHEDULE_INVALID', message: 'For a weekly report, choose a day from Monday to Sunday.' });
    s.recipients = [...new Set(s.recipients)];
    const [{ n }] = await this.db.query(`SELECT count(*)::int AS n FROM users WHERE tenant_id = $1 AND status = 'active' AND id = ANY($2::uuid[])`, [user.tenantId, s.recipients]);
    if (n !== s.recipients.length) throw new BadRequestException({ code: 'SCHEDULE_INVALID', message: 'Everybody it goes to must be somebody who can sign in to the business.' });
  }

  /** The next run, in the business's own time. */
  private async next(s: Pick<ReportSchedule, 'tenantId' | 'every' | 'day' | 'hour'>): Promise<Date> {
    const [t] = await this.db.query(`SELECT timezone, (now() AT TIME ZONE timezone)::date::text AS today, extract(hour FROM now() AT TIME ZONE timezone)::int AS hour FROM organisation_settings WHERE tenant_id = $1`, [s.tenantId]);
    const date = nextRun(s.every, s.hour, s.day, t.today, t.hour);
    const [{ at }] = await this.db.query(`SELECT (($1::date + make_interval(hours => $2)) AT TIME ZONE $3) AS at`, [date, s.hour, t.timezone]);
    return at;
  }

  private async get(user: AuthUser, id: string) {
    const s = await this.repo.findOne({ where: { id, tenantId: user.tenantId, ownerId: user.userId } });
    if (!s) throw new NotFoundException({ code: 'SCHEDULE_NOT_FOUND', message: 'That scheduled report was not found.' });
    return s;
  }

  private record(user: AuthUser, action: string, s: ReportSchedule) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'report_schedule', entityId: s.id, details: { name: s.name, export: s.export, every: s.every, recipients: s.recipients.length } });
  }
}
