/** TripsModule: safety check, seal, trip money, fuel, waiting, profit, driver score and loads for the way back. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { CostsModule } from '../costs/costs.module';
import { DriversModule } from '../drivers/drivers.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { TripInsightsService } from './trip-insights.service';
import { TRIP_ENTITIES } from './trip.entity';
import { DriverTripController, TripInsightsController, TripsController } from './trips.controller';
import { TripsService } from './trips.service';

@Module({
  imports: [TypeOrmModule.forFeature(TRIP_ENTITIES), AccessModule, CostsModule, DriversModule, NoticesModule, SettingsModule, ShipmentsModule, VehiclesModule],
  controllers: [TripsController, TripInsightsController, DriverTripController],
  providers: [TripsService, TripInsightsService],
  exports: [TripsService],
})
export class TripsModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly trips: TripsService) {}

  onModuleInit() {
    this.jobs.every('trips.photos', 3_600_000, () => this.trips.clearUnused());
  }
}
