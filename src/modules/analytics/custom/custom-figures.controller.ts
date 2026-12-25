/**
 * The business's own figures (module analytics).
 *
 *   GET    /analytics/figures           every figure, and whether you can see it     analytics.view
 *   GET    /analytics/figures/values    yours worked out for a period               analytics.view
 *   POST   /analytics/figures/preview   try a formula before saving it               analytics.figures
 *   POST   /analytics/figures           make one                                     analytics.figures
 *   PATCH  /analytics/figures/:id       change one                                   analytics.figures
 *   DELETE /analytics/figures/:id       remove one                                   analytics.figures
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../../common/decorators/current-user.decorator';
import { AccessService } from '../../access/access.service';
import { findPermission } from '../../access/permissions.catalog';
import { RequirePermission } from '../../access/require-permission.decorator';
import { RequireModule } from '../../settings/require-module.decorator';
import { SettingsService } from '../../settings/settings.service';
import { AnalyticsQuery } from '../analytics.dto';
import { AnalyticsService } from '../analytics.service';
import { withFeatures } from '../rights';
import { CustomFigureDto, UpdateCustomFigureDto } from './custom-figures.dto';
import { CustomFiguresService } from './custom-figures.service';

class PreviewDto extends AnalyticsQuery {}

@ApiTags('Analytics')
@ApiBearerAuth()
@RequireModule('analytics')
@Controller('analytics/figures')
export class CustomFiguresController {
  constructor(
    private readonly figures: CustomFiguresService,
    private readonly analytics: AnalyticsService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
  ) {}

  @Get()
  @RequirePermission('analytics.view')
  @ApiOperation({ summary: "The business's own figures" })
  async list(@CurrentUser() user: AuthUser) {
    return this.figures.list(user.tenantId, await this.held(user));
  }

  @Get('values')
  @RequirePermission('analytics.view')
  @ApiOperation({ summary: 'Your own figures, now, before and over time' })
  async values(@CurrentUser() user: AuthUser, @Query() q: AnalyticsQuery) {
    const scope = await this.access.requireScope(user, 'analytics.view');
    return this.figures.values(await this.held(user), await this.analytics.context(user.tenantId, scope, q));
  }

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('analytics.figures')
  @ApiOperation({ summary: 'Work out a formula over a period, without saving it' })
  async preview(@CurrentUser() user: AuthUser, @Body() body: Pick<CustomFigureDto, 'formula'>, @Query() q: PreviewDto) {
    const scope = await this.access.requireScope(user, 'analytics.view');
    return this.figures.preview(String(body?.formula ?? ''), await this.held(user), await this.analytics.context(user.tenantId, scope, q));
  }

  @Post()
  @RequirePermission('analytics.figures')
  @ApiOperation({ summary: 'Make a figure of your own' })
  async create(@CurrentUser() user: AuthUser, @Body() dto: CustomFigureDto) {
    return this.figures.create(user, dto, await this.held(user));
  }

  @Patch(':id')
  @RequirePermission('analytics.figures')
  @ApiOperation({ summary: 'Change a figure of your own' })
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCustomFigureDto) {
    return this.figures.update(user, id, dto, await this.held(user));
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('analytics.figures')
  @ApiOperation({ summary: 'Remove a figure of your own' })
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.figures.remove(user, id, await this.held(user));
  }

  /** What this person may see, narrowed to the features that are on. */
  private async held(user: AuthUser) {
    const [access, on] = await Promise.all([this.access.getAccess(user.tenantId, user.userId), this.settings.enabledModules(user.tenantId)]);
    return withFeatures(access, new Set(on), (k) => findPermission(k)?.module);
  }
}
