/** SettingsModule: business profile, plan and limits. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Tenant } from '../auth/entities/tenant.entity';
import { OrganisationSettings } from './entities/organisation-settings.entity';
import { ScreenLayout } from './entities/screen-layout.entity';
import { LayoutsController } from './layouts.controller';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

@Module({
  imports: [TypeOrmModule.forFeature([OrganisationSettings, Tenant, ScreenLayout])],
  controllers: [SettingsController, LayoutsController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
