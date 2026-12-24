/** GET /process-runs/:id/watch: what the past says about one process. GET /analytics/processes: closed processes over a period. */
import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { AnalyticsQuery } from '../analytics/analytics.dto';
import { RequireModule } from '../settings/require-module.decorator';
import { WatchService } from './watch.service';

@ApiTags('Processes')
@ApiBearerAuth()
@RequireModule('plans')
@Controller('process-runs')
export class WatchController {
  constructor(private readonly watch: WatchService, private readonly access: AccessService) {}

  @Get(':id/watch') @RequirePermission('processes.view')
  @ApiOperation({ summary: 'When it should finish, what stands out, and when the next batch should start' })
  async one(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.watch.of(user, id, await this.access.requireScope(user, 'processes.view')); }
}

@ApiTags('Analytics')
@ApiBearerAuth()
@RequireModule('analytics')
@Controller('analytics')
export class ProcessFiguresController {
  constructor(private readonly watch: WatchService) {}

  @Get('processes') @RequirePermission('analytics.view', 'processes.view')
  @ApiOperation({ summary: 'Closed processes: how long they took, what went missing, and where the time goes' })
  figures(@CurrentUser() user: AuthUser, @Query() q: AnalyticsQuery) { return this.watch.figures(user, q); }
}
