/**
 * Processes (under /api/v1). module "plans".
 *   GET    /processes                                 processes.view
 *   GET    /processes/options                         processes.view     ready-made ones, and what can finish a step
 *   GET    /processes/:id                             processes.view     with every version
 *   POST   /processes                                 processes.manage   waits for approval
 *   POST   /processes/:id/versions                    processes.manage   ask for a change
 *   POST   /processes/:id/versions/:v/withdraw        processes.manage   your own change
 *   POST   /processes/:id/versions/:v/approve|refuse  processes.approve  never your own, unless nobody else can
 *   PATCH  /processes/:id                             processes.approve  switch on or off
 * Jobs:
 *   GET    /process-runs, /summary, /records, /:id             processes.view
 *   POST   /process-runs                              processes.start
 *   POST   /process-runs/:id/steps/:stepId            processes.update   (check and send_back: processes.approve)
 *   POST   /process-runs/:id/links, DELETE .../:link  processes.update
 *   POST   /process-runs/:id/share, DELETE            processes.start    the customer's page
 *   POST   /process-runs/:id/cancel                   processes.start
 *   GET    /follow/:token                             no sign-in; the token is the key; rate-limited
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { ActiveDto, CancelRunDto, ChangeRunDto, DecideDto, EstimateDto, LinkDto, ListProcessesQuery, ListRunsQuery, RecordsQuery, RunSummaryQuery, SaveProcessDto, StartRunDto, StepActionDto, PlacesQuery, WaysQuery } from './process.dto';
import { ProcessesService } from './processes.service';
import { RunsService } from './runs.service';

@ApiTags('Processes')
@ApiBearerAuth()
@RequireModule('plans')
@Controller('processes')
export class ProcessesController {
  constructor(private readonly processes: ProcessesService) {}

  @Get()
  @RequirePermission('processes.view')
  list(@CurrentUser() user: AuthUser, @Query() q: ListProcessesQuery) {
    return this.processes.list(user.tenantId, q);
  }

  @Get('options')
  @RequirePermission('processes.view')
  @ApiOperation({ summary: 'Ready-made processes, and what can finish a step by itself' })
  options(@CurrentUser() user: AuthUser) {
    return this.processes.options(user.tenantId);
  }

  @Get(':id')
  @RequirePermission('processes.view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.processes.get(user, id);
  }

  @Post()
  @RequirePermission('processes.manage')
  @ApiOperation({ summary: 'A new process. Somebody else has to approve it' })
  create(@CurrentUser() user: AuthUser, @Body() dto: SaveProcessDto) {
    return this.processes.create(user, dto);
  }

  @Patch(':id')
  @RequirePermission('processes.approve')
  @ApiOperation({ summary: 'Switch it on or off. Running plans carry on' })
  setActive(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ActiveDto) {
    return this.processes.setActive(user, id, dto.isActive);
  }

  @Post(':id/versions')
  @RequirePermission('processes.manage')
  @ApiOperation({ summary: 'Ask for a change. The old version stays in use until it is approved' })
  change(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveProcessDto) {
    return this.processes.change(user, id, dto);
  }

  @Post(':id/versions/:versionId/withdraw')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('processes.manage')
  withdraw(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('versionId', ParseUUIDPipe) versionId: string) {
    return this.processes.withdraw(user, id, versionId);
  }

  @Post(':id/versions/:versionId/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('processes.approve')
  approve(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('versionId', ParseUUIDPipe) versionId: string, @Body() dto: DecideDto) {
    return this.processes.decide(user, id, versionId, true, dto.note ?? null);
  }

  @Post(':id/versions/:versionId/refuse')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('processes.approve')
  refuse(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('versionId', ParseUUIDPipe) versionId: string, @Body() dto: DecideDto) {
    return this.processes.decide(user, id, versionId, false, dto.note ?? null);
  }
}

@ApiTags('Plans')
@ApiBearerAuth()
@RequireModule('plans')
@Controller('process-runs')
export class RunsController {
  constructor(
    private readonly runs: RunsService,
    private readonly processes: ProcessesService,
    private readonly access: AccessService,
  ) {}

  @Get()
  @RequirePermission('processes.view')
  async list(@CurrentUser() user: AuthUser, @Query() q: ListRunsQuery) {
    return this.runs.list(user, q, await this.access.requireScope(user, 'processes.view'));
  }

  @Get('summary')
  @RequirePermission('processes.view')
  async summary(@CurrentUser() user: AuthUser, @Query() q: RunSummaryQuery) {
    return this.runs.summary(user.tenantId, q.branchId, await this.access.requireScope(user, 'processes.view'));
  }

  @Get('records')
  @RequirePermission('processes.view')
  @ApiOperation({ summary: 'Records that can be linked to a plan; only those this person may see' })
  records(@CurrentUser() user: AuthUser, @Query() q: RecordsQuery) {
    return this.runs.records(user, q);
  }

  @Get('ways')
  @RequirePermission('processes.start')
  @ApiOperation({ summary: "How a plan can go: the business's own processes and the ready-made ones" })
  ways(@CurrentUser() user: AuthUser, @Query() q: WaysQuery) {
    return this.processes.ways(user.tenantId, q.q, q.limit);
  }

  @Get('places')
  @RequirePermission('processes.view')
  @ApiOperation({ summary: 'Warehouses goods of a process can come into or go to: names only, also for people who may not open warehouses' })
  async places(@CurrentUser() user: AuthUser, @Query() q: PlacesQuery) {
    return this.runs.places(user.tenantId, q, q.mine ? await this.access.requireScope(user, 'processes.start') : 'all');
  }

  @Post('estimate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('processes.start')
  @ApiOperation({ summary: 'What a plan would need: days, stock, materials, loads and money. Saves nothing' })
  async estimate(@CurrentUser() user: AuthUser, @Body() dto: EstimateDto) {
    return this.runs.estimate(user, dto, await this.access.requireScope(user, 'processes.start'));
  }

  @Get(':id/needs')
  @RequirePermission('processes.view')
  @ApiOperation({ summary: 'What an open plan still needs' })
  async needs(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return { needs: await this.runs.needs(user, id, await this.access.requireScope(user, 'processes.view')) };
  }

  @Put(':id')
  @RequirePermission('processes.start')
  async change(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ChangeRunDto) {
    return this.runs.change(user, id, dto, await this.access.requireScope(user, 'processes.start'));
  }

  @Post(':id/begin')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('processes.view')
  @ApiOperation({ summary: 'Start a planned one before its day, or open a draft with goods (processes.open, by somebody else)' })
  async begin(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.runs.begin(user, id, await this.access.requireScope(user, 'processes.view'));
  }

  @Get(':id')
  @RequirePermission('processes.view')
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.runs.get(user, id, await this.access.requireScope(user, 'processes.view'));
  }

  @Post()
  @RequirePermission('processes.start')
  async start(@CurrentUser() user: AuthUser, @Body() dto: StartRunDto) {
    return this.runs.start(user, dto, await this.access.requireScope(user, 'processes.start'));
  }

  @Post(':id/steps/:stepId')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('processes.view')
  @ApiOperation({ summary: 'Move a step, check it, or write something on it' })
  async act(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('stepId', ParseUUIDPipe) stepId: string, @Body() dto: StepActionDto) {
    const needs = dto.action === 'check' || dto.action === 'send_back' ? 'processes.approve' : 'processes.update';
    return this.runs.act(user, id, stepId, dto, await this.access.requireScope(user, needs));
  }

  @Post(':id/links')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('processes.update')
  async link(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: LinkDto) {
    return this.runs.link(user, id, dto, await this.access.requireScope(user, 'processes.update'));
  }

  @Delete(':id/links/:linkId')
  @RequirePermission('processes.update')
  async unlink(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('linkId', ParseUUIDPipe) linkId: string) {
    return this.runs.unlink(user, id, linkId, await this.access.requireScope(user, 'processes.update'));
  }

  @Post(':id/share')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('processes.start')
  async share(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.runs.share(user, id, true, await this.access.requireScope(user, 'processes.start'));
  }

  @Delete(':id/share')
  @RequirePermission('processes.start')
  async unshare(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.runs.share(user, id, false, await this.access.requireScope(user, 'processes.start'));
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('processes.start')
  async cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelRunDto) {
    return this.runs.cancel(user, id, dto.reason, await this.access.requireScope(user, 'processes.start'));
  }
}

@ApiTags('Follow a plan (no login)')
@Public()
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller('follow')
export class FollowController {
  constructor(private readonly runs: RunsService) {}

  @Get(':token')
  @ApiOperation({ summary: 'What the customer sees of a shared plan' })
  page(@Param('token') token: string) {
    return this.runs.shared(token);
  }
}
