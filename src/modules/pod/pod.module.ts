/** PodModule (Module 16): delivery links, receiver codes, custody records and proof of delivery. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { AlertsModule } from '../alerts/alerts.module';
import { CustodyModule } from '../custody/custody.module';
import { JobsService } from '../../common/jobs/jobs.service';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { RoadModule } from '../road/road.module';
import { TrackingModule } from '../tracking/tracking.module';
import { DeliveryLinksController, PodStaffController, RiderPageController, RiderPagesController } from './pod.controller';
import { CustodyRecord, DeliveryLink, RiderPage } from './pod.entity';
import { PodService } from './pod.service';
import { RiderPageService } from './rider-page.service';

@Module({
  imports: [TypeOrmModule.forFeature([DeliveryLink, CustodyRecord, RiderPage]), AccessModule, AlertsModule, CustodyModule, SettingsModule, ShipmentsModule, TrackingModule, NoticesModule, RoadModule],
  controllers: [PodStaffController, DeliveryLinksController, RiderPagesController, RiderPageController],
  providers: [PodService, RiderPageService],
  exports: [PodService],
})
export class PodModule implements OnModuleInit {
  constructor(
    private readonly jobs: JobsService,
    private readonly pod: PodService,
  ) {}

  onModuleInit() {
    this.jobs.handle('pod.no_code', (p) => this.pod.deliveredWithoutCode(p.tenantId, p.shipmentId, p.by, p.reason));
    this.jobs.handle('pod.code_locked', (p) => this.pod.codeLocked(p.tenantId, p.shipmentId));
  }
}
