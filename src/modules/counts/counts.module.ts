/** CountsModule: stock counts with a maker and a checker. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LocationsModule } from '../locations/locations.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { StaffModule } from '../staff/staff.module';
import { COUNT_ENTITIES } from './count.entity';
import { CountFilesService } from './count-files.service';
import { CountsController } from './counts.controller';
import { CountsService } from './counts.service';

@Module({
  imports: [TypeOrmModule.forFeature(COUNT_ENTITIES), AccessModule, SettingsModule, SequencesModule, LocationsModule, InventoryModule, StaffModule, NoticesModule],
  controllers: [CountsController],
  providers: [CountsService, CountFilesService],
  exports: [CountsService], // surprise counts
})
export class CountsModule {}
