import { withFeatures } from './rights';
import { findPermission } from '../access/permissions.catalog';
import { SettingsService } from '../settings/settings.service';
/**
 * Analytics (signed in, module "reports", analytics.view). Which figures come back depends on the person's own rights; one they may not see is left out.
 *
 *   GET /analytics            totals, a row per day/week/month/quarter, and what stands out
 *   GET /analytics/rank       the same figures side by side: products, customers, branches, warehouses, reasons
 *   GET /analytics/fleet      drivers and vehicles by their trips
 *   GET /analytics/roads      areas, slow roads, and the speed at every hour of the week
 *   GET /analytics/ahead      a forecast, the seasons, and which stock runs out
 */
import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { AheadQuery, AnalyticsQuery, RankQuery } from './analytics.dto';
import { AnalyticsService } from './analytics.service';
import { InsightsService } from './insights.service';

@ApiTags('Analytics')
@ApiBearerAuth()
@RequireModule('analytics')
@RequirePermission('analytics.view')
@Controller('analytics')
export class AnalyticsController {
  constructor(
    private readonly analytics: AnalyticsService,
    private readonly insights: InsightsService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Totals now and before, a row per period, and what stands out' })
  async overview(@CurrentUser() user: AuthUser, @Query() q: AnalyticsQuery) {
    const { access, c } = await this.asked(user, q);
    const figures = await this.analytics.figures(access, c);
    return { ...figures, lists: this.analytics.dimensions(access), insights: await this.insights.of(access, c, figures.now, figures.before), upTo: await this.analytics.upTo() };
  }

  @Get('rank')
  async rank(@CurrentUser() user: AuthUser, @Query() q: RankQuery) {
    const { access, c } = await this.asked(user, q);
    return this.analytics.rank(access, c, q);
  }

  @Get('fleet')
  async fleet(@CurrentUser() user: AuthUser, @Query() q: AnalyticsQuery) {
    const { access, c } = await this.asked(user, q);
    const [drivers, vehicles] = await Promise.all([this.analytics.trips(access, c, 'drivers'), this.analytics.trips(access, c, 'vehicles')]);
    return { drivers, vehicles };
  }

  @Get('roads')
  async roads(@CurrentUser() user: AuthUser, @Query() q: AnalyticsQuery) {
    const { access, c } = await this.asked(user, q);
    const [areas, roads] = await Promise.all([this.analytics.trips(access, c, 'areas'), this.analytics.roads(access, c)]);
    return { areas, ...roads };
  }

  @Get('ahead')
  @ApiOperation({ summary: 'The coming weeks by the business’s own past, or how much past is still needed' })
  async ahead(@CurrentUser() user: AuthUser, @Query() q: AheadQuery) {
    const { access, c } = await this.asked(user, q);
    const [ahead, seasons, runsOut] = await Promise.all([this.analytics.ahead(access, c, q), this.analytics.seasons(access, c, q.of ?? 'orders', q.productId), q.productId ? null : this.analytics.runsOut(access, c)]);
    return { ...ahead, seasons, runsOut };
  }

  private async asked(user: AuthUser, q: AnalyticsQuery) {
    const [held, scope, on] = await Promise.all([this.access.getAccess(user.tenantId, user.userId), this.access.requireScope(user, 'analytics.view'), this.settings.enabledModules(user.tenantId)]);
    // Only figures of the features the business has on.
    const access = withFeatures(held, new Set(on), (k) => findPermission(k)?.module);
    return { access, c: await this.analytics.context(user.tenantId, scope, q) };
  }
}
