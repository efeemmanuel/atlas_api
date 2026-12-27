/** DayModule: closing the day, and the morning message and evening summary for the owners. */
import { Module, OnModuleInit } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NoticesModule } from '../notices/notices.module';
import { CloseDayService } from './close-day.service';
import { DayController } from './day.controller';
import { EveningSummary, MorningMessage } from './day.entity';
import { EveningService } from './evening.service';
import { MorningService } from './morning.service';

@Module({ imports: [TypeOrmModule.forFeature([EveningSummary, MorningMessage]), AccessModule, NoticesModule, IntegrationsModule], controllers: [DayController], providers: [EveningService, MorningService, CloseDayService], exports: [MorningService] })
export class DayModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly evening: EveningService, private readonly morning: MorningService) {}

  onModuleInit() {
    this.jobs.every('day.evening', 5 * 60_000, () => this.evening.tellAll());
    this.jobs.every('day.morning', 5 * 60_000, () => this.morning.tellAll());
  }
}
