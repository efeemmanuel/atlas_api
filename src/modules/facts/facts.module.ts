/** FactsModule: the permanent figures behind every report, forecast and plan. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { DayTotal, FactProgress, RoadSpeed, TripFact } from './facts.entity';
import { FactsService } from './facts.service';

@Module({ imports: [TypeOrmModule.forFeature([DayTotal, TripFact, RoadSpeed, FactProgress])], providers: [FactsService], exports: [FactsService] })
export class FactsModule implements OnModuleInit {
  constructor(
    private readonly jobs: JobsService,
    private readonly facts: FactsService,
  ) {}

  onModuleInit() {
    this.jobs.every('facts.refresh', 10 * 60_000, () => this.facts.refresh());
    this.jobs.every('facts.again', 24 * 3_600_000, () => this.facts.again());
  }
}
