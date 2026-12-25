/**
 * Alerts people set themselves (module analytics, analytics.alerts). Each person sees and changes only their own.
 *
 *   GET    /analytics/alerts             mine
 *   POST   /analytics/alerts             set one
 *   PATCH  /analytics/alerts/:id         change, pause or start it
 *   DELETE /analytics/alerts/:id         remove it
 *   GET    /analytics/alerts/:id/now     what it sees now, without telling anybody
 *   POST   /analytics/alerts/:id/check   check now, and tell me if it fires
 *   GET    /analytics/alerts/:id/hits    each time it told me
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Module, OnModuleInit, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { RequirePermission } from '../access/require-permission.decorator';
import { AnalyticsModule } from '../analytics/analytics.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NoticesModule } from '../notices/notices.module';
import { RequireModule } from '../settings/require-module.decorator';
import { SettingsModule } from '../settings/settings.module';
import { FigureAlert, FigureAlertHit } from './figure-alert.entity';
import { FigureAlertDto, UpdateFigureAlertDto } from './figure-alerts.dto';
import { FigureAlertsService } from './figure-alerts.service';

@ApiTags('Analytics')
@ApiBearerAuth()
@RequireModule('analytics')
@RequirePermission('analytics.alerts')
@Controller('analytics/alerts')
export class FigureAlertsController {
  constructor(private readonly alerts: FigureAlertsService) {}

  @Get() @ApiOperation({ summary: 'My alerts' })
  mine(@CurrentUser() user: AuthUser) { return this.alerts.mine(user); }

  @Post() @ApiOperation({ summary: 'Set an alert on a figure' })
  create(@CurrentUser() user: AuthUser, @Body() dto: FigureAlertDto) { return this.alerts.create(user, dto); }

  @Patch(':id') @ApiOperation({ summary: 'Change, pause or start an alert' })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateFigureAlertDto) { return this.alerts.update(user, id, dto); }

  @Delete(':id') @HttpCode(HttpStatus.NO_CONTENT) @ApiOperation({ summary: 'Remove an alert' })
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { await this.alerts.remove(user, id); }

  @Get(':id/now') @ApiOperation({ summary: 'What an alert sees now, without telling anybody' })
  async now(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.alerts.peek(user, id);
    return r && { now: r.now, before: r.before, fires: r.fires, from: r.period.from, to: r.period.to, said: r.now === null ? null : r.say(r.now) };
  }

  @Post(':id/check') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Check now; tells me if it fires and has not told me this period' })
  async checkNow(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return { told: await this.alerts.checkMine(user, id) };
  }

  @Get(':id/hits') @ApiOperation({ summary: 'Each time an alert told me' })
  hits(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.alerts.history(user, id); }
}

@Module({
  imports: [TypeOrmModule.forFeature([FigureAlert, FigureAlertHit]), AccessModule, AnalyticsModule, SettingsModule, NoticesModule, IntegrationsModule],
  controllers: [FigureAlertsController],
  providers: [FigureAlertsService],
})
export class FigureAlertsModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly alerts: FigureAlertsService) {}

  onModuleInit() {
    this.jobs.every('figure-alerts.check', 15 * 60_000, () => this.alerts.runAll());
  }
}
