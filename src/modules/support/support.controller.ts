/**
 * Support routes (under /api/v1), and what the bell shows.
 *
 *   GET  /support                     support.use    yours, or everyone's with support.all
 *   POST /support                     support.use
 *   GET  /support/:id                 support.use    opening it marks it read
 *   POST /support/:id/messages, /solve
 *
 *   GET  /platform/support?status=&kind=&tenantId=&q=     every business, those waiting for Atlas first
 *   GET  /platform/support/summary
 *   GET  /platform/support/:id        POST /:id/messages, /:id/solve
 *
 *   GET  /notifications               any user       newest for the bell, and how many
 *   POST /notifications/read          any user       their personal notices, seen
 *   GET  /platform/notices, POST /platform/notices/read      the same for the Atlas team
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Platform, PlatformCan } from '../../common/decorators/platform.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { ListAlertsQuery } from '../alerts/dto/alert.dto';
import { AlertStatus } from '../alerts/alert.entity';
import { AlertsService } from '../alerts/alerts.service';
import { BillingService, cash } from '../billing/billing.service';
import { ATLAS } from '../notices/notice.entity';
import { ReadNoticesDto } from '../notices/notices.dto';
import { NoticesService } from '../notices/notices.service';
import { ProcessesService } from '../processes/processes.service';
import { RunsService } from '../processes/runs.service';
import { SettingsService } from '../settings/settings.service';
import { CreateSupportRequestDto, ListSupportQuery, PlatformSupportQuery, SupportMessageDto } from './dto/support.dto';
import { SupportService } from './support.service';

@ApiTags('Support')
@ApiBearerAuth()
@RequirePermission('support.use')
@Controller('support')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() q: ListSupportQuery) {
    return this.support.list(user, q);
  }
  @Post()
  @ApiOperation({ summary: 'Ask Atlas for help' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateSupportRequestDto) {
    return this.support.create(user, dto);
  }
  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.get(user, id);
  }
  @Post(':id/messages')
  @ApiOperation({ summary: 'Reply. A solved request opens again.' })
  reply(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SupportMessageDto) {
    return this.support.reply(user, id, dto.message);
  }
  @Post(':id/solve') @HttpCode(HttpStatus.OK)
  solve(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.solve(user, id);
  }
}

@ApiTags('Platform')
@ApiBearerAuth()
@Platform()
@Controller('platform/support')
export class PlatformSupportController {
  constructor(private readonly support: SupportService) {}

  @PlatformCan('support.view') @Get()
  list(@Query() q: PlatformSupportQuery) {
    return this.support.listAll(q);
  }
  @PlatformCan('support.view') @Get('summary')
  summary() {
    return this.support.summary();
  }
  @PlatformCan('support.view') @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.support.getForAtlas(id);
  }
  @PlatformCan('support.reply') @Post(':id/messages')
  reply(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SupportMessageDto) {
    return this.support.replyAsAtlas(user, id, dto.message);
  }
  @PlatformCan('support.reply') @Post(':id/solve') @HttpCode(HttpStatus.OK)
  solve(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.solveAsAtlas(user, id);
  }
}

const NEWEST = 8;

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly alerts: AlertsService,
    private readonly support: SupportService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly billing: BillingService,
    private readonly processes: ProcessesService,
    private readonly runs: RunsService,
    private readonly notices: NoticesService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'For the bell: the newest things this person may see, and how many wait for them' })
  async feed(@CurrentUser() user: AuthUser) {
    const may = await this.access.getAccess(user.tenantId, user.userId);
    const scope = may.get('alerts.view');
    const alerts = scope && (await this.settings.isModuleEnabled(user.tenantId, 'alerts')) ? await this.alerts.list(user.tenantId, Object.assign(new ListAlertsQuery(), { status: AlertStatus.OPEN, page: 1, limit: NEWEST }), scope) : null;
    // A platform admin inside a business has their own bell for support.
    const replies = may.has('support.use') && !user.platform ? await this.support.unread(user, NEWEST) : null;
    const bills = may.has('billing.view') && !user.platform ? await this.billing.waiting(user.tenantId) : [];
    const plans = await this.settings.isModuleEnabled(user.tenantId, 'plans');
    const changes = plans && may.has('processes.approve') && may.has('processes.view') ? await this.processes.waitingFor(user) : [];
    const jobScope = may.get('processes.view');
    const jobs = plans && jobScope && (may.has('processes.update') || may.has('processes.approve')) ? await this.runs.needing(user.tenantId, jobScope, may.get('processes.approve') ?? null, user.userId) : [];
    const counts = plans && jobScope ? await this.runs.counting(user, may.get('processes.count') ?? null, may.get('processes.approve') ?? null) : [];
    const own = user.platform ? { total: 0, rows: [] } : await this.notices.unread(user.tenantId, user.userId, NEWEST);
    const items = [
      ...own.rows.map((x) => ({ id: x.id, kind: 'notice' as const, title: x.title, detail: x.detail, severity: 'info', at: x.createdAt, href: x.href })),
      ...(alerts?.data ?? []).map((a) => ({ id: a.id, kind: 'alert' as const, title: a.title, detail: a.message, severity: a.severity as string, at: a.openedAt })),
      ...(replies?.rows ?? []).map((r) => ({ id: r.id, kind: 'support' as const, title: `Atlas replied to ${r.number}`, detail: r.subject, severity: 'info', at: r.lastMessageAt })),
      ...bills.map((b) => ({ id: b.id, kind: 'bill' as const, title: b.overdue ? `Atlas bill ${b.number} is late` : `Atlas bill ${b.number} is due soon`, detail: `${cash(b.left, b.currency)} to pay`, severity: b.overdue ? 'critical' : 'info', at: b.overdue ? new Date(`${b.dueOn}T23:59:59Z`) : b.createdAt })),
      ...changes.map((c) => ({ id: c.processId, kind: 'process' as const, title: c.version === 1 ? 'A new template needs approval' : 'A change to a template needs approval', detail: c.name, severity: 'info', at: c.at })),
      ...jobs.map((j) => ({ id: j.id, kind: 'job' as const, title: j.problem ? `Problem: ${j.title}` : `Step to check: ${j.title}`, detail: j.problem ? `${j.step}: ${j.problem}` : j.step, severity: j.problem ? 'critical' : 'info', at: j.at })),
      ...counts.map((c) => ({ id: c.id, kind: 'job' as const, title: `${c.status === 'open' ? 'Goods to count' : 'Count to approve'}: ${c.title}`, detail: c.step, severity: 'info', at: c.at })),
    ].sort((a, b) => +new Date(b.at) - +new Date(a.at));
    return { count: own.total + (alerts?.total ?? 0) + (replies?.total ?? 0) + bills.length + changes.length + jobs.length + counts.length, items: items.slice(0, NEWEST) };
  }

  @Post('read') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Personal notices seen: the ones named, or all of them' })
  async read(@CurrentUser() user: AuthUser, @Body() dto: ReadNoticesDto) {
    await this.notices.read(user.tenantId, user.userId, dto.ids);
    return { ok: true };
  }
}

/** The same personal notices for the people who run Atlas. */
@ApiTags('Platform')
@ApiBearerAuth()
@Platform()
@Controller('platform/notices')
export class PlatformNoticesController {
  constructor(private readonly notices: NoticesService) {}

  @PlatformCan() @Get()
  async list(@CurrentUser() user: AuthUser) {
    const { total, rows } = await this.notices.unread(ATLAS, user.userId, NEWEST);
    return { count: total, items: rows.map((x) => ({ id: x.id, title: x.title, detail: x.detail, at: x.createdAt, href: x.href })) };
  }
  @PlatformCan() @Post('read') @HttpCode(HttpStatus.OK)
  async read(@CurrentUser() user: AuthUser, @Body() dto: ReadNoticesDto) {
    await this.notices.read(ATLAS, user.userId, dto.ids);
    return { ok: true };
  }
}
