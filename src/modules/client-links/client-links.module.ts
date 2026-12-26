/** ClientLinksModule: a client's own page, where they send deliveries and see what they owe; and the office's answer to what they send. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { DeliveryUpdatesModule } from '../delivery-updates/delivery-updates.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { ClientLink, DeliveryRequest } from './client-link.entity';
import { ClientLinksController, ClientPageController } from './client-links.controller';
import { ClientLinksService } from './client-links.service';

@Module({
  imports: [TypeOrmModule.forFeature([ClientLink, DeliveryRequest]), AccessModule, DeliveryUpdatesModule, NoticesModule, SettingsModule, ShipmentsModule],
  controllers: [ClientLinksController, ClientPageController],
  providers: [ClientLinksService],
})
export class ClientLinksModule {}
