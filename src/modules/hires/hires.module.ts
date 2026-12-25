/** HiresModule: vehicles given to a paying driver or a client, and what they owe. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { NoticesModule } from '../notices/notices.module';
import { PartnersModule } from '../partners/partners.module';
import { SettingsModule } from '../settings/settings.module';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { HIRE_ENTITIES } from './hire.entity';
import { HiresController } from './hires.controller';
import { HiresService } from './hires.service';

@Module({
  imports: [TypeOrmModule.forFeature(HIRE_ENTITIES), AccessModule, NoticesModule, PartnersModule, SequencesModule, SettingsModule, VehiclesModule],
  controllers: [HiresController],
  providers: [HiresService],
  exports: [HiresService],
})
export class HiresModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly hires: HiresService) {}

  onModuleInit() {
    this.jobs.every('hires.payment-days', 5 * 60_000, () => this.hires.tick());
  }
}
