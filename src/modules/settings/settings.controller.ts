/**
 * Routes (all signed in, under /api/v1):
 *   GET   /settings/organisation        settings.view    business profile
 *   PATCH /settings/organisation        settings.manage
 *   GET   /settings/plan                settings.view    plan and limits (set by the platform admin)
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
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { COUNTRIES } from './catalog';
import { UpdateAppearanceDto, UpdateOrganisationDto } from './dto/settings.dto';
import { DEFAULT_OPERATIONAL_SETTINGS, SWITCHES } from './entities/organisation-settings.entity';
import { SettingsService } from './settings.service';

@ApiTags('Settings')
@ApiBearerAuth()
@Controller()
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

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
  @ApiOperation({ summary: "Public: a business's look for its sign-in pages, if it switched that on (name, logo, colour; nothing private)" })
  signInLook(@Param('slug') slug: string) {
    return this.settings.signInLook({ slug: slug.slice(0, 80).toLowerCase() });
  }

  @Get('settings/branding')
  @ApiOperation({ summary: 'What the app needs for every user: business name, colour, logo, currency, timezone and steps that need a checker (null colour/logo = Atlas default)' })
  async branding(@CurrentUser() user: AuthUser) {
    const [o, rules] = await Promise.all([this.settings.getOrganisation(user.tenantId), this.settings.getOperational(user.tenantId)]);
    return {
      name: o.tradingName ?? o.legalName,
      brandColor: o.brandColor,
      logoUrl: o.logoUrl,
      country: o.country,
      currency: o.currency,
      timezone: o.timezone,
      themedSignIn: o.themedSignIn,
      /** For the business's own sign-in link. */
      slug: await this.settings.slugOf(user.tenantId),
      /** Who usually pays for a delivery, for the form. */
      feeFrom: rules.feeFrom,
      /** A delivery is only closed with the receiver's code. */
      deliveryCode: rules.deliveryCode,
      /** Messages about deliveries go to the receiver; otherwise to the client. */
      tellReceivers: rules.tellReceivers,
      /** Parts of Atlas this business has on; the others stay out of the screens. */
      switches: Object.fromEntries(SWITCHES.map((k) => [k, rules[k]])),
      /** When a second person has to agree: none, important or all. */
      approvals: await this.settings.approvals(user.tenantId),
    };
  }

  @Patch('settings/organisation')
  @RequirePermission('settings.manage')
  @ApiOperation({ summary: 'Update the business profile. Send only the fields to change.' })
  @ApiBadRequestResponse({ description: 'INVALID_PHONE, INVALID_CURRENCY, INVALID_TIMEZONE or validation errors' })
  @ApiForbiddenResponse({ description: 'PERMISSION_DENIED' })
  updateOrganisation(@CurrentUser() user: AuthUser, @Body() dto: UpdateOrganisationDto) {
    return this.settings.updateOrganisation(user, dto);
  }

  @Patch('settings/appearance')
  @RequirePermission('appearance.manage')
  @ApiOperation({ summary: 'Brand colour, logo and the sign-in page' })
  updateAppearance(@CurrentUser() user: AuthUser, @Body() dto: UpdateAppearanceDto) {
    return this.settings.updateOrganisation(user, dto);
  }

  @Get('settings/plan')
  @RequirePermission('settings.view')
  @ApiOperation({ summary: 'The plan and limits this business has, and how much is used. Only the platform admin changes them.' })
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
