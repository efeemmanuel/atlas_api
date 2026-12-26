/** DayModule: the evening summary for the owners. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NoticesModule } from '../notices/notices.module';
import { EveningService, EveningSummary } from './evening.service';

@Module({ imports: [TypeOrmModule.forFeature([EveningSummary]), NoticesModule, IntegrationsModule], providers: [EveningService] })
export class DayModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly evening: EveningService) {}

  onModuleInit() {
    this.jobs.every('day.evening', 5 * 60_000, () => this.evening.tellAll());
  }
}
