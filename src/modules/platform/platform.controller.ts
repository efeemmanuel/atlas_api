/**
 * Routes for the people who run Atlas (all under /api/v1/platform). Signing in is public; the rest needs a platform session.
 *
 *   POST /login, /set-up, /refresh, /logout   GET /me
 *   GET  /overview, /activity, /countries, /features      POST /preview
 *   GET, POST /packs   PATCH, DELETE /packs/:id   PUT /packs/order     (plans the same)
 *   GET, POST /tenants   GET /tenants/:id   PUT /tenants/:id/setup
 *   POST /tenants/:id/enter, /suspend, /reactivate, /admins
 *   GET  /tenants/:id/people   POST /tenants/:id/people/:personId/reset-password, /unlock
 *   POST, DELETE /tenants/:id/invitations/:invitationId(/resend)
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Ip, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Platform } from '../../common/decorators/platform.decorator';
import { Public } from '../../common/decorators/public.decorator';
import {
  ActivityQuery, CreatePackDto, CreatePlanDto, CreateTenantDto, FirstAdminDto, ListTenantsQuery, OrderDto, PeopleQuery, PlatformLoginDto, PlatformSetUpDto, PlatformTokenDto, SetupDto, SuspendDto,
  UpdatePackDto, UpdatePlanDto,
} from './dto/platform.dto';
import { PlatformAuthService } from './platform-auth.service';
import { PlatformCatalogService } from './platform-catalog.service';
import { COUNTRIES } from '../settings/catalog';
import { PlatformTenantsService } from './platform-tenants.service';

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
  @Post('logout') @HttpCode(HttpStatus.OK)
  logout(@CurrentUser() user: AuthUser, @Body() dto: PlatformTokenDto, @Ip() ip: string) {
    return this.auth.logout(user.userId, dto.refreshToken, ip);
  }
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.userId);
  }

  // ----------------------------------------------------------------- overview

  @Get('overview')
  overview() {
    return this.tenants.overview();
  }
  @Get('activity')
  @ApiOperation({ summary: 'Everything platform admins did, on these screens and inside businesses' })
  activity(@Query() q: ActivityQuery) {
    return this.tenants.activity(q);
  }

  // ---------------------------------------------------------- packs and plans

  @Get('countries')
  countries() {
    return COUNTRIES;
  }
  @Get('features')
  features() {
    return this.catalog.features();
  }
  @Post('preview') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'The features a choice of packs, plan and changes would give, before saving' })
  preview(@Body() dto: SetupDto) {
    return this.catalog.preview(dto);
  }

  @Get('packs')
  packs() {
    return this.catalog.listPacks();
  }
  @Post('packs')
  createPack(@CurrentUser() user: AuthUser, @Body() dto: CreatePackDto) {
    return this.catalog.createPack(user, dto);
  }
  @Put('packs/order')
  orderPacks(@CurrentUser() user: AuthUser, @Body() dto: OrderDto) {
    return this.catalog.reorder(user, 'packs', dto.ids);
  }
  @Patch('packs/:id')
  updatePack(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: UpdatePackDto) {
    return this.catalog.updatePack(user, id, dto);
  }
  @Delete('packs/:id')
  deletePack(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.catalog.deletePack(user, id);
  }

  @Get('plans')
  plans() {
    return this.catalog.listPlans();
  }
  @Post('plans')
  createPlan(@CurrentUser() user: AuthUser, @Body() dto: CreatePlanDto) {
    return this.catalog.createPlan(user, dto);
  }
  @Put('plans/order')
  orderPlans(@CurrentUser() user: AuthUser, @Body() dto: OrderDto) {
    return this.catalog.reorder(user, 'plans', dto.ids);
  }
  @Patch('plans/:id')
  updatePlan(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: UpdatePlanDto) {
    return this.catalog.updatePlan(user, id, dto);
  }
  @Delete('plans/:id')
  deletePlan(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.catalog.deletePlan(user, id);
  }

  // --------------------------------------------------------------- businesses

  @Get('tenants')
  list(@Query() q: ListTenantsQuery) {
    return this.tenants.list(q);
  }
  @Post('tenants')
  @ApiOperation({ summary: 'Bring in a business and invite its first administrator' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTenantDto) {
    return this.tenants.create(user, dto);
  }
  @Get('tenants/:id')
  get(@Id() id: string) {
    return this.tenants.get(id);
  }
  @Put('tenants/:id/setup')
  @ApiOperation({ summary: 'Its packs, plan, own features and own limits (the whole set)' })
  changeSetup(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: SetupDto) {
    return this.tenants.changeSetup(user, id, dto);
  }
  @Post('tenants/:id/enter') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Records the visit. Calls to business routes then carry the x-atlas-tenant header.' })
  enter(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.tenants.enter(user, id);
  }
  @Post('tenants/:id/suspend') @HttpCode(HttpStatus.OK)
  suspend(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: SuspendDto) {
    return this.tenants.suspend(user, id, dto.reason);
  }
  @Post('tenants/:id/reactivate') @HttpCode(HttpStatus.OK)
  reactivate(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.tenants.reactivate(user, id);
  }

  @Post('tenants/:id/admins')
  @ApiOperation({ summary: 'Invite an administrator for this business' })
  inviteAdmin(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: FirstAdminDto) {
    return this.tenants.inviteAdmin(user, id, dto);
  }
  @Get('tenants/:id/people')
  people(@Id() id: string, @Query() q: PeopleQuery) {
    return this.tenants.people(id, q);
  }
  @Post('tenants/:id/people/:personId/reset-password') @HttpCode(HttpStatus.OK)
  resetPassword(@CurrentUser() user: AuthUser, @Id() id: string, @Id('personId') personId: string) {
    return this.tenants.sendPasswordReset(user, id, personId);
  }
  @Post('tenants/:id/people/:personId/unlock') @HttpCode(HttpStatus.OK)
  unlock(@CurrentUser() user: AuthUser, @Id() id: string, @Id('personId') personId: string) {
    return this.tenants.unlock(user, id, personId);
  }
  @Post('tenants/:id/invitations/:invitationId/resend') @HttpCode(HttpStatus.OK)
  resend(@CurrentUser() user: AuthUser, @Id() id: string, @Id('invitationId') invitationId: string) {
    return this.tenants.resendInvitation(user, id, invitationId);
  }
  @Delete('tenants/:id/invitations/:invitationId')
  revoke(@CurrentUser() user: AuthUser, @Id() id: string, @Id('invitationId') invitationId: string) {
    return this.tenants.revokeInvitation(user, id, invitationId);
  }
}
