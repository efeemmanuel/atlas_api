/** TrackingModule: where the vehicles are, for the command centre. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { SettingsModule } from '../settings/settings.module';
import { ArrivalsService } from './arrivals.service';
import { ShipmentArrival, VehiclePosition, VehicleTrail } from './position.entity';
import { TrackingController } from './tracking.controller';
import { TrafficService } from './traffic.service';
import { TrackingService } from './tracking.service';

@Module({
  imports: [TypeOrmModule.forFeature([VehiclePosition, VehicleTrail, ShipmentArrival]), AccessModule, SettingsModule],
  controllers: [TrackingController],
  providers: [TrackingService, TrafficService, ArrivalsService],
  exports: [TrackingService, TrafficService, ArrivalsService],
})
export class TrackingModule {}
