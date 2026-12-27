/** DriversModule: drivers and bulk import (Module 9). */
import { Module } from '@nestjs/common';
import { AssignmentsService } from '../vehicles/assignments.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BulkModule } from '../../common/bulk/bulk.module';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { BranchesModule } from '../branches/branches.module';
import { Branch } from '../branches/entities/branch.entity';
import { SettingsModule } from '../settings/settings.module';
import { BulkDriversController } from './bulk/bulk-drivers.controller';
import { BulkDriversService } from './bulk/bulk-drivers.service';
import { DriversController } from './drivers.controller';
import { DriversService } from './drivers.service';
import { Driver } from './entities/driver.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Driver, Branch]), AccessModule, BranchesModule, SettingsModule, SequencesModule, BulkModule],
  // Bulk first, so /drivers/bulk/... isn't read as /drivers/:id.
  controllers: [BulkDriversController, DriversController],
  providers: [AssignmentsService, DriversService, BulkDriversService],
  // Shipments will use assertAssignable().
  exports: [DriversService],
})
export class DriversModule {}
