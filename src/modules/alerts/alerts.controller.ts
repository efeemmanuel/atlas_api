/**
 * Alert routes (signed in, under /api/v1). Every route needs the "Alerts" module on.
 * You see alerts for branches in your scope.
 *
 *   GET  /alerts?status=&rule=        alerts.view        (default: open + acknowledged)
 *   GET  /alerts/count                alerts.view        open count for the bell
 *   GET  /alerts/:id                  alerts.view        with history
 *   POST /alerts/:id/acknowledge      alerts.acknowledge
 *   POST /alerts/:id/close            alerts.acknowledge { note }
 *   POST /alerts/run-checks           alerts.configure   run all checks now (they also run hourly)
 *   GET  /alert-rules                 alerts.view
 *   PATCH /alert-rules                alerts.configure   thresholds and on/off per rule
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { CloseAlertDto, ListAlertsQuery, UpdateAlertRulesDto } from './dto/alert.dto';
import { AlertsService } from './alerts.service';

@ApiTags('Alerts')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@RequireModule('alerts')
@Controller()
export class AlertsController {
  constructor(
    private readonly alerts: AlertsService,
    private readonly access: AccessService,
  ) {}

  @Get('alert-rules')
  @RequirePermission('alerts.view')
  @ApiOperation({ summary: 'Alert rules and thresholds' })
  rules(@CurrentUser() user: AuthUser) {
    return this.alerts.getRules(user.tenantId);
  }

  @Patch('alert-rules')
  @RequirePermission('alerts.configure')
  @ApiOperation({ summary: 'Change thresholds or switch rules on/off (only the parts sent change)' })
  updateRules(@CurrentUser() user: AuthUser, @Body() dto: UpdateAlertRulesDto) {
    return this.alerts.updateRules(user, dto);
  }

  @Get('alerts')
  @RequirePermission('alerts.view')
  @ApiOperation({ summary: 'Alerts in your branches, newest first' })
  async list(@CurrentUser() user: AuthUser, @Query() q: ListAlertsQuery) {
    return this.alerts.list(user.tenantId, q, await this.access.requireScope(user, 'alerts.view'));
  }

  @Get('alerts/count')
  @RequirePermission('alerts.view')
  @ApiOperation({ summary: 'Open alerts count (for the bell)' })
  async count(@CurrentUser() user: AuthUser) {
    return this.alerts.count(user.tenantId, await this.access.requireScope(user, 'alerts.view'));
  }

  @Post('alerts/run-checks')
  @RequirePermission('alerts.configure')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Run all alert checks now' })
  runChecks(@CurrentUser() user: AuthUser) {
    return this.alerts.runChecks(user.tenantId);
  }

  @Get('alerts/:id')
  @RequirePermission('alerts.view')
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.alerts.get(user.tenantId, id, await this.access.requireScope(user, 'alerts.view'));
  }

  @Post('alerts/:id/acknowledge')
  @RequirePermission('alerts.acknowledge')
  @HttpCode(HttpStatus.OK)
  async acknowledge(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.alerts.acknowledge(user, id, await this.access.requireScope(user, 'alerts.acknowledge'));
  }

  @Post('alerts/:id/close')
  @RequirePermission('alerts.acknowledge')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close with a note (history is kept)' })
  async close(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseAlertDto) {
    return this.alerts.close(user, id, dto.note, await this.access.requireScope(user, 'alerts.acknowledge'));
  }
}
