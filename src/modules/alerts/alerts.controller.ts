/**
 * Alert routes (signed in, under /api/v1). Every route needs the "Alerts" module on.
 * You see alerts for branches in your scope.
 *
 *   GET  /alerts?status=&rule=        shipments.view        (default: open + acknowledged)
 *   GET  /alerts/count                shipments.view        open count for the bell
 *   GET  /alerts/:id                  shipments.view        with history
 *   POST /alerts/:id/acknowledge      shipments.dispatch
 *   POST /alerts/:id/close            shipments.dispatch { note }
 *   POST /alerts/run-checks           settings.manage   run all checks now (they also run hourly)
 *   GET  /alert-rules                 shipments.view
 *   PATCH /alert-rules                settings.manage   thresholds and on/off per rule
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { CloseAlertDto, ListAlertsQuery, UpdateAlertRulesDto } from './dto/alert.dto';
import { AlertsService } from './alerts.service';

@ApiTags('Alerts')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@Controller()
export class AlertsController {
  constructor(
    private readonly alerts: AlertsService,
    private readonly access: AccessService,
  ) {}

  @Get('alert-rules')
  @RequirePermission('shipments.view')
  @ApiOperation({ summary: 'Alert rules and thresholds' })
  rules(@CurrentUser() user: AuthUser) {
    return this.alerts.getRules(user.tenantId);
  }

  @Patch('alert-rules')
  @RequirePermission('settings.manage')
  @ApiOperation({ summary: 'Change thresholds or switch rules on/off (only the parts sent change)' })
  updateRules(@CurrentUser() user: AuthUser, @Body() dto: UpdateAlertRulesDto) {
    return this.alerts.updateRules(user, dto);
  }

  @Get('alerts')
  @RequirePermission('shipments.view')
  @ApiOperation({ summary: 'Alerts in your branches, newest first' })
  async list(@CurrentUser() user: AuthUser, @Query() q: ListAlertsQuery) {
    return this.alerts.list(user.tenantId, q, await this.access.requireScope(user, 'shipments.view'));
  }

  @Get('alerts/count')
  @RequirePermission('shipments.view')
  @ApiOperation({ summary: 'Open alerts count (for the bell)' })
  async count(@CurrentUser() user: AuthUser) {
    return this.alerts.count(user.tenantId, await this.access.requireScope(user, 'shipments.view'));
  }

  @Post('alerts/run-checks')
  @RequirePermission('settings.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Run all alert checks now' })
  runChecks(@CurrentUser() user: AuthUser) {
    return this.alerts.runChecks(user.tenantId);
  }

  @Get('alerts/:id')
  @RequirePermission('shipments.view')
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.alerts.get(user.tenantId, id, await this.access.requireScope(user, 'shipments.view'));
  }

  @Post('alerts/:id/acknowledge')
  @RequirePermission('shipments.dispatch')
  @HttpCode(HttpStatus.OK)
  async acknowledge(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.alerts.acknowledge(user, id, await this.access.requireScope(user, 'shipments.dispatch'));
  }

  @Post('alerts/:id/close')
  @RequirePermission('shipments.dispatch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close with a note (history is kept)' })
  async close(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseAlertDto) {
    return this.alerts.close(user, id, dto.note, await this.access.requireScope(user, 'shipments.dispatch'));
  }
}
