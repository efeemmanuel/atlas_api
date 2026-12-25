/**
 * Routes (all signed in, under /api/v1):
 *   GET   /settings/organisation        settings.view    business profile
 *   PATCH /settings/organisation        settings.manage
 *   GET   /settings/modules             settings.view    every feature, on or off
 *   GET   /settings/plan                settings.view    packs, plan and limits (set by the platform admin)
 *   GET   /settings/appearance/offers  appearance.manage  what looks outside the plan cost
 *   GET   /countries                    supported countries and their defaults
 */
import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/decorators/public.decorator';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { JobsService } from '../../common/jobs/jobs.service';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { COUNTRIES } from './catalog';
import { UpdateAppearanceDto, UpdateOrganisationDto } from './dto/settings.dto';
import { DEFAULT_OPERATIONAL_SETTINGS } from './entities/organisation-settings.entity';
import { changedRules, SettingsService } from './settings.service';

@ApiTags('Settings')
@ApiBearerAuth()
@Controller()
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly jobs: JobsService,
  ) {}

  @Get('settings/organisation')
  @RequirePermission('settings.view')
  @ApiOperation({ summary: 'Business profile and regional settings' })
  async getOrganisation(@CurrentUser() user: AuthUser) {
    const o = await this.settings.getOrganisation(user.tenantId);
    // A business older than a rule sees what counts for it today: the standard.
    return { ...o, settings: { ...DEFAULT_OPERATIONAL_SETTINGS, ...o.settings } };
  }

  /** Anyone signed in: the app needs it to paint the screens. */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('sign-in-look/:slug')
  @ApiOperation({ summary: "Public: a business's look for its sign-in pages, if it switched that on (name, theme, colour; nothing private)" })
  signInLook(@Param('slug') slug: string) {
    return this.settings.signInLook({ slug: slug.slice(0, 80).toLowerCase() });
  }

  @Get('settings/branding')
  @ApiOperation({ summary: 'What the app needs for every user: business name, colour, logo, currency, timezone, modules on and steps that need a checker (null colour/logo = Atlas default)' })
  async branding(@CurrentUser() user: AuthUser) {
    const [o, rules, modules, themes, scenePacks] = await Promise.all([this.settings.getOrganisation(user.tenantId), this.settings.getOperational(user.tenantId), this.settings.listModules(user.tenantId), this.settings.themesFor(user.tenantId), this.settings.scenePacksFor(user.tenantId)]);
    return {
      name: o.tradingName ?? o.legalName,
      brandColor: o.brandColor,
      logoUrl: o.logoUrl,
      country: o.country,
      currency: o.currency,
      timezone: o.timezone,
      theme: this.settings.shown(o.theme, themes),
      /** Themes its plan allows. */
      themes,
      scenePack: this.settings.shown(o.scenePack, scenePacks),
      /** 3D packs its plan allows. */
      scenePacks,
      show3d: o.show3d,
      animations: o.animations,
      themedSignIn: o.themedSignIn,
      /** For the business's own sign-in link. */
      slug: await this.settings.slugOf(user.tenantId),
      /** Keys of the modules switched on, so the app can hide the rest. */
      modules: modules.filter((m) => m.enabled).map((m) => m.key),
      /** Steps that need a maker and a checker, so the app offers a handover instead of the direct step. */
      checks: {
        production: !!rules.checkProduction,
        transferDispatch: !!rules.checkTransferDispatch,
        transferReceive: !!rules.checkTransferReceive,
        shipmentLoading: !!rules.checkShipmentLoading,
      },
      /** Who usually pays for a delivery, for the form. */
      feeFrom: rules.feeFrom,
      /** How those counts are done. */
      counting: { apart: !!rules.countStagesApart, pick: !!rules.pickChecker, supervisor: rules.supervisorAfter > 0 },
      /** Theft protection, so the app offers a report, a discount request or a code instead of the direct step. */
      protection: { losses: !!rules.lossReports, photo: !!rules.lossPhoto, witness: !!rules.lossWitness, outside: !!rules.lossOutside, prices: !!rules.fixedPrices, code: !!rules.codeToCustomer },
    };
  }

  @Patch('settings/organisation')
  @RequirePermission('settings.manage')
  @ApiOperation({ summary: 'Update the business profile. Send only the fields to change.' })
  @ApiBadRequestResponse({ description: 'INVALID_PHONE, INVALID_CURRENCY, INVALID_TIMEZONE or validation errors' })
  @ApiForbiddenResponse({ description: 'PERMISSION_DENIED' })
  async updateOrganisation(@CurrentUser() user: AuthUser, @Body() dto: UpdateOrganisationDto) {
    const before = await this.settings.getOperational(user.tenantId);
    const saved = await this.settings.updateOrganisation(user, dto);
    // Chain of custody and theft protection tell the owners when a rule is made less strict.
    const rules = changedRules(before, await this.settings.getOperational(user.tenantId));
    if (Object.keys(rules).length) for (const kind of ['custody.rules_changed', 'protection.rules_changed']) await this.jobs.add(kind, { tenantId: user.tenantId, by: user.userId, rules }, { tenantId: user.tenantId });
    return saved;
  }

  @Patch('settings/appearance')
  @RequirePermission('appearance.manage')
  @ApiOperation({ summary: 'Theme, brand colour, logo, 3D pack, 3D and animations' })
  updateAppearance(@CurrentUser() user: AuthUser, @Body() dto: UpdateAppearanceDto) {
    return this.settings.updateOrganisation(user, dto);
  }

  @Get('settings/appearance/offers')
  @RequirePermission('appearance.manage')
  @ApiOperation({ summary: 'What themes and 3D packs outside the plan cost, if Atlas offers them' })
  offers(@CurrentUser() user: AuthUser) {
    return this.settings.offers(user.tenantId);
  }

  @Get('settings/modules')
  @RequirePermission('settings.view')
  @ApiOperation({ summary: 'Every module: on/off, what it needs, and what needs it' })
  listModules(@CurrentUser() user: AuthUser) {
    return this.settings.listModules(user.tenantId);
  }

  @Get('settings/plan')
  @RequirePermission('settings.view')
  @ApiOperation({ summary: 'The packs, plan and limits this business has, and how much is used. Only the platform admin changes them.' })
  plan(@CurrentUser() user: AuthUser) {
    return this.settings.getPlan(user.tenantId);
  }

  @Get('countries')
  @ApiTags('Reference')
  @ApiOperation({ summary: 'Supported countries and their default currency, time zone and phone prefix' })
  countries() {
    return COUNTRIES;
  }
}
