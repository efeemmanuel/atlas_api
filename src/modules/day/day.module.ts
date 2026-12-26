/** DayModule: closing the day, and the evening summary for the owners. */
import { Module, OnModuleInit } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NoticesModule } from '../notices/notices.module';
import { DayController } from './day.controller';
import { EveningService, EveningSummary } from './evening.service';

@Module({ imports: [TypeOrmModule.forFeature([EveningSummary]), AccessModule, NoticesModule, IntegrationsModule], controllers: [DayController], providers: [EveningService] })
export class DayModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly evening: EveningService) {}

  onModuleInit() {
    this.jobs.every('day.evening', 5 * 60_000, () => this.evening.tellAll());
  }
}
