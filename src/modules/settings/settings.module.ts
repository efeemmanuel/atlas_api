/** SettingsModule: business profile, plan and limits. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Tenant } from '../auth/entities/tenant.entity';
import { BusinessLogo } from './entities/business-logo.entity';
import { FormRules } from './entities/form-rules.entity';
import { OrganisationSettings } from './entities/organisation-settings.entity';
import { ScreenLayout } from './entities/screen-layout.entity';
import { LayoutsController } from './layouts.controller';
import { LogoController } from './logo.controller';
import { SettingsController } from './settings.controller';
import { LayoutsService } from './layouts.service';
import { LogoService } from './logo.service';
import { SettingsService } from './settings.service';

@Module({
  imports: [TypeOrmModule.forFeature([OrganisationSettings, Tenant, ScreenLayout, BusinessLogo, FormRules])],
  controllers: [SettingsController, LayoutsController, LogoController],
  providers: [SettingsService, LayoutsService, LogoService],
  exports: [SettingsService],
})
export class SettingsModule {}
