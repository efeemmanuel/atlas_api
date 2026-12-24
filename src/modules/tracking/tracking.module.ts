/** TrackingModule: where the vehicles are, for the command centre. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { SettingsModule } from '../settings/settings.module';
import { VehiclePosition, VehicleTrail } from './position.entity';
import { TrackingController } from './tracking.controller';
import { TrackingService } from './tracking.service';

@Module({
  imports: [TypeOrmModule.forFeature([VehiclePosition, VehicleTrail]), AccessModule, SettingsModule],
  controllers: [TrackingController],
  providers: [TrackingService],
  exports: [TrackingService],
})
export class TrackingModule {}
