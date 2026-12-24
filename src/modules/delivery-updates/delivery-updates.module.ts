/** DeliveryUpdatesModule: the customer's tracking page, and the messages that keep customers told. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { SettingsModule } from '../settings/settings.module';
import { TrackingModule } from '../tracking/tracking.module';
import { CustomerMessage, TrackingLink } from './delivery-update.entity';
import { DeliveryUpdatesController, TrackController } from './delivery-updates.controller';
import { DeliveryUpdatesRunner } from './delivery-updates.runner';
import { DeliveryUpdatesService } from './delivery-updates.service';

@Module({
  imports: [TypeOrmModule.forFeature([TrackingLink, CustomerMessage]), AccessModule, SettingsModule, TrackingModule],
  controllers: [DeliveryUpdatesController, TrackController],
  providers: [DeliveryUpdatesService, DeliveryUpdatesRunner],
})
export class DeliveryUpdatesModule {}
