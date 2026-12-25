/**
 * Scheduled reports (module reports).
 *
 *   GET    /report-schedules              mine                                reports.schedule
 *   POST   /report-schedules              schedule a download                 reports.schedule
 *   PATCH  /report-schedules/:id          change, pause or start it           reports.schedule
 *   DELETE /report-schedules/:id          remove it                           reports.schedule
 *   POST   /report-schedules/:id/run      send it now                         reports.schedule
 *   GET    /report-schedules/files        files made for me (30 days)         signed in
 *   GET    /report-schedules/files/:id    open one                            signed in, made for me
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Module, OnModuleInit, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TypeOrmModule } from '@nestjs/typeorm';
import { download } from '../../common/bulk/bulk-routes';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { RequirePermission } from '../access/require-permission.decorator';
import { ExportsModule } from '../exports/exports.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { ReportFile, ReportSchedule } from './schedule.entity';
import { ScheduleDto, UpdateScheduleDto } from './schedules.dto';
import { SchedulesService } from './schedules.service';

@ApiTags('Reports')
@ApiBearerAuth()
@Controller('report-schedules')
export class SchedulesController {
  constructor(private readonly schedules: SchedulesService) {}

  @Get('files') @ApiOperation({ summary: 'Files made for me in the last 30 days' })
  received(@CurrentUser() user: AuthUser) { return this.schedules.received(user); }

  @Get('files/:id') @ApiOperation({ summary: 'Open a file made for me' })
  async open(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return download(await this.schedules.open(user, id)); }

  @Get() @RequirePermission('reports.schedule') @ApiOperation({ summary: 'My scheduled reports' })
  mine(@CurrentUser() user: AuthUser) { return this.schedules.mine(user); }

  @Post() @RequirePermission('reports.schedule') @ApiOperation({ summary: 'Schedule a download' })
  create(@CurrentUser() user: AuthUser, @Body() dto: ScheduleDto) { return this.schedules.create(user, dto); }

  @Patch(':id') @RequirePermission('reports.schedule') @ApiOperation({ summary: 'Change, pause or start a scheduled report' })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateScheduleDto) { return this.schedules.update(user, id, dto); }

  @Delete(':id') @HttpCode(HttpStatus.NO_CONTENT) @RequirePermission('reports.schedule') @ApiOperation({ summary: 'Remove a scheduled report' })
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { await this.schedules.remove(user, id); }

  @Post(':id/run') @HttpCode(HttpStatus.OK) @RequirePermission('reports.schedule') @ApiOperation({ summary: 'Send a scheduled report now' })
  run(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.schedules.runNow(user, id); }
}

@Module({
  imports: [TypeOrmModule.forFeature([ReportSchedule, ReportFile]), AccessModule, SettingsModule, ExportsModule, NoticesModule],
  controllers: [SchedulesController],
  providers: [SchedulesService],
})
export class SchedulesModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly schedules: SchedulesService) {}

  onModuleInit() {
    this.jobs.every('reports.scheduled', 5 * 60_000, () => this.schedules.runDue());
  }
}
