/** Closing the day (signed in): GET /day/close, what every rider still has and what waits for the office. */
import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { DataSource } from 'typeorm';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { NeedsSwitch } from '../access/needs-switch.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { openOf, ridersOf, unpricedOf } from './close';

export class CloseDayQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
}

@ApiTags('Day')
@ApiBearerAuth()
@Controller('day')
export class DayController {
  constructor(private readonly db: DataSource, private readonly access: AccessService) {}

  @Get('close') @NeedsSwitch('closeDay') @RequirePermission('cash.view', 'private.prices') @ApiOperation({ summary: 'What each rider still has, and what waits for the office. Pay and bills only for whoever may see them.' })
  async close(@CurrentUser() user: AuthUser, @Query() q: CloseDayQuery) {
    const rights = await this.access.getAccess(user.tenantId, user.userId), scope = await this.access.requireScope(user, 'cash.view'), where = { ...q, scope };
    // Sums over branches somebody may not see the pay or the bills of stay out altogether.
    const sees = (key: string) => {
      const s = rights.get(key), asked = q.branchId ? [q.branchId] : scope;
      return !!s && (s === 'all' || (asked !== 'all' && asked.every((b) => s.includes(b))));
    };
    const [[o], riders, open, unpriced] = await Promise.all([this.db.query('SELECT currency FROM organisation_settings WHERE tenant_id = $1', [user.tenantId]), ridersOf(this.db, user.tenantId, where), openOf(this.db, user.tenantId, where), unpricedOf(this.db, user.tenantId, where)]);
    const pay = sees('cash.riders'), bills = sees('invoices.view');
    return {
      unpriced: bills ? unpriced : [],
      currency: o.currency, riders: riders.map((r) => (pay ? r : { ...r, earned: null, owed: null })),
      open: { ...open, ...(!pay && { riders: null, riderSum: null }), ...(!bills && { bills: null, billSum: null, unpriced: null }) },
    };
  }
}
