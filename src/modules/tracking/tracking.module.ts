/** TrackingModule: where the vehicles are, for the command centre. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { ArrivalsService } from './arrivals.service';
import { FollowersController } from './followers.controller';
import { FollowersService } from './followers.service';
import { ShipmentArrival, ShipmentWatch, VehiclePosition, VehicleTrail } from './position.entity';
import { TrackingController } from './tracking.controller';
import { TrafficService } from './traffic.service';
import { TrackingService } from './tracking.service';

@Module({
  imports: [TypeOrmModule.forFeature([VehiclePosition, VehicleTrail, ShipmentArrival, ShipmentWatch]), AccessModule, NoticesModule, SettingsModule],
  controllers: [TrackingController, FollowersController],
  providers: [FollowersService, TrackingService, TrafficService, ArrivalsService],
  exports: [TrackingService, TrafficService, ArrivalsService],
})
export class TrackingModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly followers: FollowersService) {}

  onModuleInit() {
    this.jobs.every('tracking.watch', 60_000, () => this.followers.watch());
  }
}
