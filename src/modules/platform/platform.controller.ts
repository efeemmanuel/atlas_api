/**
 * Routes for the people who run Atlas (all under /api/v1/platform). Signing in is public; the rest needs a platform session.
 *
 *   POST /login, /set-up, /refresh, /logout   GET /me
 *   GET  /overview, /activity, /activity/summary, /activity/export, /countries, /features      POST /preview
 *   GET /packs   PATCH /packs/:id   GET /models   PATCH /models/:key     GET, POST /plans   PATCH, DELETE /plans/:id   PUT /plans/order
 *   GET, POST /tenants   GET /tenants/:id, /tenants/:id/insights   PUT /tenants/:id/setup
 *   POST /tenants/:id/enter, /suspend, /reactivate, /admins
 *   GET  /tenants/:id/people   POST /tenants/:id/people/:personId/reset-password, /unlock
 *   POST, DELETE /tenants/:id/invitations/:invitationId(/resend)
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Ip, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Platform, PlatformCan } from '../../common/decorators/platform.decorator';
import { Public } from '../../common/decorators/public.decorator';
import {
  ActivityFilters, ActivityQuery, ExportActivityQuery, CreatePlanDto, CreateTenantDto, FirstAdminDto, InsightsQuery, ListTenantsQuery, OrderDto, PeopleQuery, PlatformLoginDto, PlatformSetUpDto, PlatformTokenDto, SetupDto, SuspendDto,
  UpdateKindDto, UpdatePackDto, UpdatePlanDto,
} from './dto/platform.dto';
import { PlatformAuthService } from './platform-auth.service';
import { PlatformCatalogService } from './platform-catalog.service';
import { COUNTRIES } from '../settings/catalog';
import { PlatformTenantsService } from './platform-tenants.service';
import { download } from '../../common/bulk/bulk-routes';
import { PlatformActivityService } from './platform-activity.service';
import { TenantInsightsService } from './tenant-insights.service';

const STRICT = { default: { limit: 10, ttl: 60_000 } };
const Id = (name = 'id') => Param(name, ParseUUIDPipe);

@ApiTags('Platform')
@ApiBearerAuth()
@Platform()
@Controller('platform')
export class PlatformController {
  constructor(
    private readonly auth: PlatformAuthService,
    private readonly catalog: PlatformCatalogService,
    private readonly tenants: PlatformTenantsService,
    private readonly insights: TenantInsightsService,
    private readonly activityLog: PlatformActivityService,
  ) {}

  // ------------------------------------------------------------------ sign-in

  @Public() @Throttle(STRICT) @Post('login') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in with a password and an authenticator code. The first time it answers { setUp } instead.' })
  login(@Body() dto: PlatformLoginDto, @Ip() ip: string) {
    return this.auth.login(dto, ip);
  }
  @Public() @Throttle(STRICT) @Post('set-up') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'First sign-in: own password and the first authenticator code' })
  setUp(@Body() dto: PlatformSetUpDto, @Ip() ip: string) {
    return this.auth.setUp(dto, ip);
  }
  @Public() @Post('refresh') @HttpCode(HttpStatus.OK)
  refresh(@Body() dto: PlatformTokenDto, @Ip() ip: string) {
    return this.auth.refresh(dto.refreshToken, ip);
  }
  @PlatformCan() @Post('logout') @HttpCode(HttpStatus.OK)
  logout(@CurrentUser() user: AuthUser, @Body() dto: PlatformTokenDto, @Ip() ip: string) {
    return this.auth.logout(user.userId, dto.refreshToken, ip);
  }
  @PlatformCan() @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.userId);
  }

  // ----------------------------------------------------------------- overview

  @PlatformCan('businesses.view') @Get('overview')
  overview() {
    return this.tenants.overview();
  }
  @PlatformCan('activity.view') @Get('activity')
  @ApiOperation({ summary: 'Everything platform admins did, on these screens and inside businesses' })
  activity(@Query() q: ActivityQuery) {
    return this.activityLog.list(q);
  }
  @PlatformCan('activity.view') @Get('activity/summary')
  @ApiOperation({ summary: 'How many of each kind, by whom and in how many businesses' })
  activitySummary(@Query() q: ActivityFilters) {
    return this.activityLog.summary(q);
  }
  @PlatformCan('activity.export') @Get('activity/export')
  @ApiOperation({ summary: 'The same list as an Excel or CSV file, all pages of it. Recorded.' })
  async activityExport(@CurrentUser() user: AuthUser, @Query() q: ExportActivityQuery) {
    return download(await this.activityLog.export(user, q));
  }

  // ---------------------------------------------------------- packs and plans

  @PlatformCan() @Get('countries')
  countries() {
    return COUNTRIES;
  }
  @PlatformCan('businesses.view', 'packs.view', 'plans.view') @Get('features')
  features() {
    return this.catalog.features();
  }
  @PlatformCan('businesses.view', 'packs.view') @Get('models')
  @ApiOperation({ summary: 'The kinds of business inside a pack, and the features each can tick' })
  models() {
    return this.catalog.models();
  }
  @PlatformCan('packs.manage') @Patch('models/:key')
  @ApiOperation({ summary: 'The name and words of a kind of business, and what is ticked when a business is one' })
  updateKind(@CurrentUser() user: AuthUser, @Param('key') key: string, @Body() dto: UpdateKindDto) {
    return this.catalog.updateKind(user, key, dto);
  }
  @PlatformCan('businesses.setup', 'businesses.create') @Post('preview') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'The features a choice of packs, plan and changes would give, before saving' })
  preview(@Body() dto: SetupDto) {
    return this.catalog.preview(dto);
  }

  @PlatformCan('packs.view', 'businesses.view') @Get('packs')
  packs() {
    return this.catalog.listPacks();
  }
  @PlatformCan('packs.manage') @Patch('packs/:id')
  updatePack(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: UpdatePackDto) {
    return this.catalog.updatePack(user, id, dto);
  }
  @PlatformCan('plans.view', 'businesses.view') @Get('plans')
  plans() {
    return this.catalog.listPlans();
  }
  @PlatformCan('plans.manage') @Post('plans')
  createPlan(@CurrentUser() user: AuthUser, @Body() dto: CreatePlanDto) {
    return this.catalog.createPlan(user, dto);
  }
  @PlatformCan('plans.manage') @Put('plans/order')
  orderPlans(@CurrentUser() user: AuthUser, @Body() dto: OrderDto) {
    return this.catalog.reorder(user, dto.ids);
  }
  @PlatformCan('plans.manage') @Patch('plans/:id')
  updatePlan(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: UpdatePlanDto) {
    return this.catalog.updatePlan(user, id, dto);
  }
  @PlatformCan('plans.manage') @Delete('plans/:id')
  deletePlan(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.catalog.deletePlan(user, id);
  }

  // --------------------------------------------------------------- businesses

  @PlatformCan('businesses.view') @Get('tenants')
  list(@Query() q: ListTenantsQuery) {
    return this.tenants.list(q);
  }
  @PlatformCan('businesses.create') @Post('tenants')
  @ApiOperation({ summary: 'Bring in a business and invite its first administrator' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTenantDto) {
    return this.tenants.create(user, dto);
  }
  @PlatformCan('businesses.view') @Get('tenants/:id')
  get(@Id() id: string) {
    return this.tenants.get(id);
  }
  @PlatformCan('businesses.analytics') @Get('tenants/:id/insights')
  @ApiOperation({ summary: 'How it is doing: figures over time against the period before, health, features in use, branches and people' })
  insightsOf(@Id() id: string, @Query() q: InsightsQuery) {
    return this.insights.get(id, q);
  }
  @PlatformCan('businesses.setup') @Put('tenants/:id/setup')
  @ApiOperation({ summary: 'Its packs, plan, own features and own limits (the whole set)' })
  changeSetup(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: SetupDto) {
    return this.tenants.changeSetup(user, id, dto);
  }
  @PlatformCan('businesses.enter') @Post('tenants/:id/enter') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Records the visit. Calls to business routes then carry the x-atlas-tenant header.' })
  enter(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.tenants.enter(user, id);
  }
  @PlatformCan('businesses.suspend') @Post('tenants/:id/suspend') @HttpCode(HttpStatus.OK)
  suspend(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: SuspendDto) {
    return this.tenants.suspend(user, id, dto.reason);
  }
  @PlatformCan('businesses.suspend') @Post('tenants/:id/reactivate') @HttpCode(HttpStatus.OK)
  reactivate(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.tenants.reactivate(user, id);
  }

  @PlatformCan('businesses.people') @Post('tenants/:id/admins')
  @ApiOperation({ summary: 'Invite an administrator for this business' })
  inviteAdmin(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: FirstAdminDto) {
    return this.tenants.inviteAdmin(user, id, dto);
  }
  @PlatformCan('businesses.view') @Get('tenants/:id/people')
  people(@Id() id: string, @Query() q: PeopleQuery) {
    return this.tenants.people(id, q);
  }
  @PlatformCan('businesses.people') @Post('tenants/:id/people/:personId/reset-password') @HttpCode(HttpStatus.OK)
  resetPassword(@CurrentUser() user: AuthUser, @Id() id: string, @Id('personId') personId: string) {
    return this.tenants.sendPasswordReset(user, id, personId);
  }
  @PlatformCan('businesses.people') @Post('tenants/:id/people/:personId/unlock') @HttpCode(HttpStatus.OK)
  unlock(@CurrentUser() user: AuthUser, @Id() id: string, @Id('personId') personId: string) {
    return this.tenants.unlock(user, id, personId);
  }
  @PlatformCan('businesses.people') @Post('tenants/:id/invitations/:invitationId/resend') @HttpCode(HttpStatus.OK)
  resend(@CurrentUser() user: AuthUser, @Id() id: string, @Id('invitationId') invitationId: string) {
    return this.tenants.resendInvitation(user, id, invitationId);
  }
  @PlatformCan('businesses.people') @Delete('tenants/:id/invitations/:invitationId')
  revoke(@CurrentUser() user: AuthUser, @Id() id: string, @Id('invitationId') invitationId: string) {
    return this.tenants.revokeInvitation(user, id, invitationId);
  }
}
