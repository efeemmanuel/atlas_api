/** RoadModule: zones, long stops, detours, late arrivals, SOS and what drivers report. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { TrackingModule } from '../tracking/tracking.module';
import { RoadViewsService } from './road-views.service';
import { RoadController, ZonesController } from './road.controller';
import { ROAD_ENTITIES } from './road.entity';
import { RoadService } from './road.service';

@Module({
  imports: [TypeOrmModule.forFeature(ROAD_ENTITIES), AccessModule, NoticesModule, SettingsModule, TrackingModule],
  controllers: [RoadController, ZonesController],
  providers: [RoadService, RoadViewsService],
  exports: [RoadService],
})
export class RoadModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly road: RoadService) {}

  onModuleInit() {
    this.jobs.every('road.watch', 60_000, () => this.road.watch());
  }
}
