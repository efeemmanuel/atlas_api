/**
 * Staff management routes, the same for a business (/staff, feature "staff") and for the Atlas team (/platform/staff).
 * @StaffCan names the permission, with the same key in both; without one, everybody who works there may use the route and
 * the service shows them only what is theirs or belongs to people under them.
 */
import { applyDecorators, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FileFormatParam } from '../../common/bulk/bulk-routes';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Platform, PlatformCan } from '../../common/decorators/platform.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { AwayService } from './away.service';
import { LeaveService } from './leave.service';
import { AllowancesDto, AskLeaveDto, CalendarQuery, ColleaguesQuery, DecideLeaveDto, DepartmentDto, LeaveRulesDto, LeaveTypeDto, ListLeaveQuery, ListStaffQuery, OutDto, PlaceDto, PreviewQuery, SummaryQuery, TeamDto } from './staff.dto';
import { StaffFilesService } from './staff-files.service';
import { StaffService } from './staff.service';
import { WorkplaceService } from './workplace.service';

const StaffCan = (key?: string) => applyDecorators(...(key ? [RequirePermission(key), PlatformCan(key)] : [PlatformCan()]));
const Id = (name = 'id') => Param(name, ParseUUIDPipe);

export abstract class StaffRoutes {
  protected abstract readonly atlas: boolean;
  constructor(
    protected readonly work: WorkplaceService,
    protected readonly staff: StaffService,
    protected readonly leave: LeaveService,
    protected readonly away: AwayService,
    protected readonly files: StaffFilesService,
  ) {}
  private who(user: AuthUser) {
    return this.work.who(user, this.atlas);
  }

  // ---- mine
  @StaffCan() @Get('now') @ApiOperation({ summary: 'Am I out of office, and for whom do I cover' })
  async now(@CurrentUser() user: AuthUser) { return this.away.now(await this.who(user)); }
  @StaffCan() @Get('me') @ApiOperation({ summary: 'My place, leave, tasks, people under me, and what waits for my decision' })
  async me(@CurrentUser() user: AuthUser) { return this.staff.mine(await this.who(user)); }
  @StaffCan() @Post('out') @ApiOperation({ summary: 'Go out of office, and choose who takes over' })
  async out(@CurrentUser() user: AuthUser, @Body() dto: OutDto) { return this.away.setOut(await this.who(user), dto); }
  @StaffCan() @Post('back') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: "I'm back: ends being out, also leave" })
  async back(@CurrentUser() user: AuthUser) { return this.leave.back(await this.who(user)); }
  @StaffCan() @Delete('out/:id') @ApiOperation({ summary: 'Call off an out of office that has not started' })
  async dropOut(@CurrentUser() user: AuthUser, @Id() id: string) { return this.staff.dropOut(await this.who(user), id); }
  @StaffCan() @Get('colleagues') @ApiOperation({ summary: 'Names to choose from' })
  async colleagues(@CurrentUser() user: AuthUser, @Query() q: ColleaguesQuery) { return this.staff.colleagues(await this.who(user), q.q, q.me, q.limit); }

  // ---- the directory
  @StaffCan('staff.view') @Get('summary')
  async summary(@CurrentUser() user: AuthUser, @Query() q: SummaryQuery) { return this.staff.summary(await this.who(user), q.branchId); }
  @StaffCan('staff.view') @Get('chart') @ApiOperation({ summary: 'Everyone and who they report to' })
  async chart(@CurrentUser() user: AuthUser) { return this.staff.chart(await this.who(user)); }
  @StaffCan('staff.view') @Get('people')
  async people(@CurrentUser() user: AuthUser, @Query() q: ListStaffQuery) { return this.staff.list(await this.who(user), q); }
  @StaffCan() @Get('people/:id') @ApiOperation({ summary: 'One person: yourself, people under you, or anyone with staff.view' })
  async person(@CurrentUser() user: AuthUser, @Id() id: string) { return this.staff.get(await this.who(user), id); }
  @StaffCan('staff.manage') @Patch('people/:id') @ApiOperation({ summary: 'Job, department, teams, line manager' })
  async place(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: PlaceDto) { return this.staff.place(await this.who(user), id, dto); }
  @StaffCan('leave.setup') @Put('people/:id/allowances') @ApiOperation({ summary: 'Days a year for this person that differ from the kind of leave' })
  async allowances(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: AllowancesDto) { return this.staff.allowances(await this.who(user), id, dto.allowances); }

  @StaffCan('staff.view') @Get('departments')
  async departments(@CurrentUser() user: AuthUser) { return this.staff.departments((await this.who(user)).ws); }
  @StaffCan('staff.manage') @Post('departments')
  async addDepartment(@CurrentUser() user: AuthUser, @Body() dto: DepartmentDto) { return this.staff.saveDepartment(await this.who(user), null, dto); }
  @StaffCan('staff.manage') @Put('departments/:id')
  async saveDepartment(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: DepartmentDto) { return this.staff.saveDepartment(await this.who(user), id, dto); }
  @StaffCan('staff.manage') @Delete('departments/:id')
  async removeDepartment(@CurrentUser() user: AuthUser, @Id() id: string) { return this.staff.removeDepartment(await this.who(user), id); }
  @StaffCan('staff.manage') @Post('teams')
  async addTeam(@CurrentUser() user: AuthUser, @Body() dto: TeamDto) { return this.staff.saveTeam(await this.who(user), null, dto); }
  @StaffCan('staff.manage') @Put('teams/:id')
  async saveTeam(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: TeamDto) { return this.staff.saveTeam(await this.who(user), id, dto); }
  @StaffCan('staff.manage') @Delete('teams/:id')
  async removeTeam(@CurrentUser() user: AuthUser, @Id() id: string) { return this.staff.removeTeam(await this.who(user), id); }

  // ---- leave
  @StaffCan() @Get('leave-setup') @ApiOperation({ summary: 'Kinds of leave, working days and public holidays' })
  async leaveSetup(@CurrentUser() user: AuthUser) { return this.leave.setup((await this.who(user)).ws); }
  @StaffCan('leave.setup') @Put('leave-setup')
  async saveRules(@CurrentUser() user: AuthUser, @Body() dto: LeaveRulesDto) { return this.leave.saveRules(await this.who(user), dto); }
  @StaffCan('leave.setup') @Post('leave-types')
  async addType(@CurrentUser() user: AuthUser, @Body() dto: LeaveTypeDto) { return this.leave.saveType(await this.who(user), null, dto); }
  @StaffCan('leave.setup') @Put('leave-types/:id')
  async saveType(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: LeaveTypeDto) { return this.leave.saveType(await this.who(user), id, dto); }

  @StaffCan('leave.view') @Get('leave')
  async listLeave(@CurrentUser() user: AuthUser, @Query() q: ListLeaveQuery) { return this.leave.list(await this.who(user), q); }
  @StaffCan('leave.view') @Get('leave/summary')
  async leaveSummary(@CurrentUser() user: AuthUser, @Query() q: SummaryQuery) { return this.leave.summary(await this.who(user), q.branchId); }
  @StaffCan() @Get('leave/calendar') @ApiOperation({ summary: 'Who is away when: everyone with leave.view, otherwise you and people under you' })
  async calendar(@CurrentUser() user: AuthUser, @Query() q: CalendarQuery) { return this.leave.calendar(await this.who(user), q); }
  @StaffCan() @Get('leave/preview') @ApiOperation({ summary: 'How many days it is, what is left, who else is away' })
  async preview(@CurrentUser() user: AuthUser, @Query() q: PreviewQuery) { return this.leave.preview(await this.who(user), q); }
  @StaffCan() @Post('leave') @ApiOperation({ summary: 'Ask for leave' })
  async ask(@CurrentUser() user: AuthUser, @Body() dto: AskLeaveDto) { return this.leave.ask(await this.who(user), dto); }
  @StaffCan() @Get('leave/:id')
  async getLeave(@CurrentUser() user: AuthUser, @Id() id: string) { return this.leave.get(await this.who(user), id); }
  @StaffCan() @Post('leave/:id/decide') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Approve or decline: anyone above them, or leave.approve. Never your own' })
  async decide(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: DecideLeaveDto) { return this.leave.decide(await this.who(user), id, dto.approve, dto.note ?? null); }
  @StaffCan() @Post('leave/:id/cancel') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Call off your own request, or come back early' })
  async cancel(@CurrentUser() user: AuthUser, @Id() id: string) { return this.leave.cancel(await this.who(user), id); }

  // ---- files
  @StaffCan('staff.export') @Get('files/people')
  async staffFile(@CurrentUser() user: AuthUser, @Query('format', new ParseEnumPipe(FileFormatParam)) format: FileFormatParam, @Query() q: Record<string, unknown>) { return this.send(await this.files.people(await this.who(user), user, format, q)); }
  @StaffCan('leave.export') @Get('files/leave')
  async leaveFile(@CurrentUser() user: AuthUser, @Query('format', new ParseEnumPipe(FileFormatParam)) format: FileFormatParam, @Query() q: Record<string, unknown>) { return this.send(await this.files.leave(await this.who(user), user, format, q)); }
  private send(f: { buffer: Buffer; type: string; name: string }) {
    return new StreamableFile(f.buffer, { type: f.type, disposition: `attachment; filename="${f.name}"` });
  }
}

@ApiTags('Staff')
@ApiBearerAuth()
@RequireModule('staff')
@Controller('staff')
export class StaffController extends StaffRoutes {
  protected readonly atlas = false;
  constructor(work: WorkplaceService, staff: StaffService, leave: LeaveService, away: AwayService, files: StaffFilesService) { super(work, staff, leave, away, files); }
}

@ApiTags('Platform')
@ApiBearerAuth()
@Platform()
@Controller('platform/staff')
export class PlatformStaffController extends StaffRoutes {
  protected readonly atlas = true;
  constructor(work: WorkplaceService, staff: StaffService, leave: LeaveService, away: AwayService, files: StaffFilesService) { super(work, staff, leave, away, files); }
}
