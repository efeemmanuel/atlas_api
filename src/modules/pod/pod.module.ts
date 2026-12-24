/** PodModule (Module 16): delivery links, receiver codes, custody records and proof of delivery. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { AlertsModule } from '../alerts/alerts.module';
import { CustodyModule } from '../custody/custody.module';
import { SettingsModule } from '../settings/settings.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { TrackingModule } from '../tracking/tracking.module';
import { DeliveryLinksController, PodStaffController } from './pod.controller';
import { CustodyRecord, DeliveryLink } from './pod.entity';
import { PodService } from './pod.service';

@Module({
  imports: [TypeOrmModule.forFeature([DeliveryLink, CustodyRecord]), AccessModule, AlertsModule, CustodyModule, SettingsModule, ShipmentsModule, TrackingModule],
  controllers: [PodStaffController, DeliveryLinksController],
  providers: [PodService],
  exports: [PodService],
})
export class PodModule {}
