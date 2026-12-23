/**
 * Routes (all signed in, under /api/v1):
 *   GET   /settings/organisation        settings.view    business profile
 *   PATCH /settings/organisation        settings.manage
 *   GET   /settings/modules             settings.view    every module with on/off
 *   PATCH /settings/modules/:key        settings.manage  body { enabled }
 *   POST  /settings/preset              settings.manage  body { preset }
 *   GET   /countries                    supported countries and their defaults
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { COUNTRIES } from './catalog';
import { ApplyPresetDto, ToggleModuleDto, UpdateOrganisationDto } from './dto/settings.dto';
import { SettingsService } from './settings.service';

@ApiTags('Settings')
@ApiBearerAuth()
@Controller()
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get('settings/organisation')
  @RequirePermission('settings.view')
  @ApiOperation({ summary: 'Business profile and regional settings' })
  getOrganisation(@CurrentUser() user: AuthUser) {
    return this.settings.getOrganisation(user.tenantId);
  }

  /** Anyone signed in: the app needs it to paint the screens. */
  @Get('settings/branding')
  @ApiOperation({ summary: 'What the app needs for every user: business name, colour, logo, currency, timezone, modules on and steps that need a checker (null colour/logo = Atlas default)' })
  async branding(@CurrentUser() user: AuthUser) {
    const [o, modules] = await Promise.all([this.settings.getOrganisation(user.tenantId), this.settings.listModules(user.tenantId)]);
    return {
      name: o.tradingName ?? o.legalName,
      brandColor: o.brandColor,
      logoUrl: o.logoUrl,
      currency: o.currency,
      timezone: o.timezone,
      theme: o.theme,
      show3d: o.show3d,
      animations: o.animations,
      /** Keys of the modules switched on, so the app can hide the rest. */
      modules: modules.filter((m) => m.enabled).map((m) => m.key),
      /** Steps that need a maker and a checker, so the app offers a handover instead of the direct step. */
      checks: {
        production: !!o.settings.checkProduction,
        transferDispatch: !!o.settings.checkTransferDispatch,
        transferReceive: !!o.settings.checkTransferReceive,
        shipmentLoading: !!o.settings.checkShipmentLoading,
      },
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

  @Get('settings/modules')
  @RequirePermission('settings.view')
  @ApiOperation({ summary: 'Every module: on/off, what it needs, and what needs it' })
  listModules(@CurrentUser() user: AuthUser) {
    return this.settings.listModules(user.tenantId);
  }

  @Patch('settings/modules/:key')
  @RequirePermission('settings.manage')
  @ApiOperation({ summary: 'Switch a module on or off' })
  @ApiNotFoundResponse({ description: 'MODULE_NOT_FOUND' })
  @ApiForbiddenResponse({ description: 'PERMISSION_DENIED' })
  @ApiUnprocessableEntityResponse({ description: 'MODULE_DEPENDENCY_MISSING or MODULE_HAS_DEPENDENTS' })
  toggleModule(@CurrentUser() user: AuthUser, @Param('key') key: string, @Body() dto: ToggleModuleDto) {
    return this.settings.toggleModule(user, key, dto.enabled);
  }

  @Post('settings/preset')
  @RequirePermission('settings.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Apply a sector preset: switches on exactly that sector's modules" })
  @ApiForbiddenResponse({ description: 'PERMISSION_DENIED' })
  applyPreset(@CurrentUser() user: AuthUser, @Body() dto: ApplyPresetDto) {
    return this.settings.applyPreset(user, dto);
  }

  @Get('countries')
  @ApiTags('Reference')
  @ApiOperation({ summary: 'Supported countries and their default currency, time zone and phone prefix' })
  countries() {
    return COUNTRIES;
  }
}
