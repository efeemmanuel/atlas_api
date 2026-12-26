/** PassengersModule: buses that carry people. Terminals, trips, seats, tickets and boarding. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { DriversModule } from '../drivers/drivers.module';
import { NoticesModule } from '../notices/notices.module';
import { RoadModule } from '../road/road.module';
import { SettingsModule } from '../settings/settings.module';
import { ArrivalsService } from '../tracking/arrivals.service';
import { TrackingModule } from '../tracking/tracking.module';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { BUS_ENTITIES } from './bus.entity';
import { DriverLinkService } from './driver-link.service';
import { BusDriverController, BusTicketController, PassengersController } from './passengers.controller';
import { PassengersService } from './passengers.service';

@Module({
  imports: [TypeOrmModule.forFeature(BUS_ENTITIES), AccessModule, DriversModule, NoticesModule, RoadModule, SequencesModule, SettingsModule, TrackingModule, VehiclesModule],
  controllers: [PassengersController, BusTicketController, BusDriverController],
  providers: [PassengersService, DriverLinkService],
  exports: [PassengersService],
})
export class PassengersModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly arrivals: ArrivalsService) {}

  onModuleInit() {
    // When each bus on the way should be there.
    this.jobs.every('passengers.arrivals', 60_000, () => this.arrivals.refreshBuses());
  }
}
