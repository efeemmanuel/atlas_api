/** WaybillsModule: the waybill of a load, its checkpoints, border papers, and two people counting. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { SettingsModule } from '../settings/settings.module';
import { TripsModule } from '../trips/trips.module';
import { WAYBILL_ENTITIES } from './waybill.entity';
import { DriverLoadController, WaybillsController } from './waybills.controller';
import { WaybillsService } from './waybills.service';

@Module({
  imports: [TypeOrmModule.forFeature(WAYBILL_ENTITIES), AccessModule, SequencesModule, SettingsModule, TripsModule],
  controllers: [WaybillsController, DriverLoadController],
  providers: [WaybillsService],
})
export class WaybillsModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly waybills: WaybillsService) {}

  onModuleInit() {
    this.jobs.every('waybills.checkpoints', 60_000, () => this.waybills.watch());
  }
}
