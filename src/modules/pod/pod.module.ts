/** PodModule (Module 16): delivery links, receiver codes, custody records and proof of delivery. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { AlertsModule } from '../alerts/alerts.module';
import { CustodyModule } from '../custody/custody.module';
import { JobsService } from '../../common/jobs/jobs.service';
import { NoticesModule } from '../notices/notices.module';
import { PartnersModule } from '../partners/partners.module';
import { SettingsModule } from '../settings/settings.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { RoadModule } from '../road/road.module';
import { TrackingModule } from '../tracking/tracking.module';
import { DeliveryLinksController, PodStaffController } from './pod.controller';
import { CustodyRecord, DeliveryLink } from './pod.entity';
import { PodService } from './pod.service';

@Module({
  imports: [TypeOrmModule.forFeature([DeliveryLink, CustodyRecord]), AccessModule, AlertsModule, CustodyModule, SettingsModule, ShipmentsModule, TrackingModule, PartnersModule, NoticesModule, RoadModule],
  controllers: [PodStaffController, DeliveryLinksController],
  providers: [PodService],
  exports: [PodService],
})
export class PodModule implements OnModuleInit {
  constructor(
    private readonly jobs: JobsService,
    private readonly pod: PodService,
  ) {}

  onModuleInit() {
    this.jobs.handle('pod.no_code', (p) => this.pod.deliveredWithoutCode(p.tenantId, p.shipmentId, p.by, p.reason));
  }
}
