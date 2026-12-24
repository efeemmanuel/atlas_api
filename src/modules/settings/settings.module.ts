/** SettingsModule: business profile, module switches and presets (Module 2). */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Tenant } from '../auth/entities/tenant.entity';
import { OrganisationSettings } from './entities/organisation-settings.entity';
import { ScreenLayout } from './entities/screen-layout.entity';
import { TenantModule } from './entities/tenant-module.entity';
import { LayoutsController } from './layouts.controller';
import { ModuleGuard } from './module.guard';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

@Module({
  imports: [TypeOrmModule.forFeature([OrganisationSettings, TenantModule, Tenant, ScreenLayout])],
  controllers: [SettingsController, LayoutsController],
  providers: [SettingsService, ModuleGuard],
  // Auth uses SettingsService at registration; AppModule registers ModuleGuard globally.
  exports: [SettingsService, ModuleGuard],
})
export class SettingsModule {}
