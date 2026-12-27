/** VehiclesModule: vehicles, documents, maintenance and bulk import (Module 10). */
import { Module } from '@nestjs/common';
import { AssignmentsService } from './assignments.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BulkModule } from '../../common/bulk/bulk.module';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { BranchesModule } from '../branches/branches.module';
import { Branch } from '../branches/entities/branch.entity';
import { SettingsModule } from '../settings/settings.module';
import { BulkVehiclesController } from './bulk/bulk-vehicles.controller';
import { BulkVehiclesService } from './bulk/bulk-vehicles.service';
import { ServiceRecord, ServiceSchedule, Vehicle, VehicleDocument, VehicleDocumentType } from './entities/vehicle.entity';
import { MaintenanceService } from './maintenance.service';
import { VehiclesController } from './vehicles.controller';
import { VehiclesService } from './vehicles.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Vehicle, VehicleDocumentType, VehicleDocument, ServiceSchedule, ServiceRecord, Branch]),
    AccessModule,
    BranchesModule,
    SettingsModule,
    SequencesModule,
    BulkModule,
  ],
  // Bulk first, so /vehicles/bulk/... isn't read as /vehicles/:id.
  controllers: [BulkVehiclesController, VehiclesController],
  providers: [AssignmentsService, VehiclesService, MaintenanceService, BulkVehiclesService],
  // Shipments will use assertAssignable().
  exports: [VehiclesService],
})
export class VehiclesModule {}
