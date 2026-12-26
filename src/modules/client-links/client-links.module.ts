/** ClientLinksModule: a client's own page, where they send deliveries and see what they owe; and the office's answer to what they send. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { DeliveryUpdatesModule } from '../delivery-updates/delivery-updates.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { JobsService } from '../../common/jobs/jobs.service';
import { ClientAccessService } from './client-access';
import { CLIENT_LINK_ENTITIES, DeliveryRequest } from './client-link.entity';
import { ClientLinksController, ClientPageController } from './client-links.controller';
import { ClientLinksService } from './client-links.service';

@Module({
  imports: [TypeOrmModule.forFeature([...CLIENT_LINK_ENTITIES, DeliveryRequest]), AccessModule, DeliveryUpdatesModule, NoticesModule, SettingsModule, ShipmentsModule],
  controllers: [ClientLinksController, ClientPageController],
  providers: [ClientLinksService, ClientAccessService],
})
export class ClientLinksModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly access: ClientAccessService) {}

  onModuleInit() {
    this.jobs.every('clients.tidy', 24 * 3_600_000, () => this.access.tidy());
  }
}
