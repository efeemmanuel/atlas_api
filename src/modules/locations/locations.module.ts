/** LocationsModule: warehouses, stores, factory floors and third-party warehouses (Module 8). */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { BranchesModule } from '../branches/branches.module';
import { Partner } from '../partners/entities/partner.entity';
import { SettingsModule } from '../settings/settings.module';
import { Location } from './entities/location.entity';
import { LocationsController } from './locations.controller';
import { LocationsService } from './locations.service';

@Module({
  imports: [TypeOrmModule.forFeature([Location, Partner]), AccessModule, BranchesModule, SettingsModule],
  controllers: [LocationsController],
  providers: [LocationsService],
  // Inventory and Transfers will use assertActiveLocation().
  exports: [LocationsService],
})
export class LocationsModule {}
