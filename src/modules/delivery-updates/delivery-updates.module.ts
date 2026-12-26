/** DeliveryUpdatesModule: the customer's tracking page, and the messages that keep customers told. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { SettingsModule } from '../settings/settings.module';
import { ArrivalsService } from '../tracking/arrivals.service';
import { TrackingModule } from '../tracking/tracking.module';
import { CustomerMessage, TrackingLink } from './delivery-update.entity';
import { DeliveryUpdatesController, ReceiversController, TrackController } from './delivery-updates.controller';
import { DeliveryUpdatesService, RETRY } from './delivery-updates.service';

@Module({
  imports: [TypeOrmModule.forFeature([TrackingLink, CustomerMessage]), AccessModule, SettingsModule, TrackingModule],
  controllers: [DeliveryUpdatesController, ReceiversController, TrackController],
  providers: [DeliveryUpdatesService],
  exports: [DeliveryUpdatesService],
})
export class DeliveryUpdatesModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly arrivals: ArrivalsService, private readonly updates: DeliveryUpdatesService) {}

  async onModuleInit() {
    await this.updates.severalWays();
    // Works out arrival times again, then tells customers what is due. Each message is taken once.
    this.jobs.every('deliveries.updates', 60_000, async () => {
      await this.arrivals.refresh();
      await this.updates.tellAll();
    });
    // A message the service couldn't take just now. News grows old: two more tries, then the shipment shows that it didn't go.
    this.jobs.handle(RETRY, (p, run) => this.updates.sendAgain(p.id, run.interrupted), { waits: [90], gaveUp: (p, reason) => this.updates.notSent(p.id, reason) });
  }
}
