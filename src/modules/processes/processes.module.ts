/** ProcessesModule: the ways a business works, changes to them that somebody else approves, and the jobs that follow them. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { ProductionModule } from '../production/production.module';
import { SettingsModule } from '../settings/settings.module';
import { Process, ProcessRun, ProcessRunEvent, ProcessRunLink, ProcessRunStep, ProcessVersion } from './process.entity';
import { FollowController, ProcessesController, RunsController } from './processes.controller';
import { PlansService } from './plans.service';
import { ProcessesService } from './processes.service';
import { RunsService } from './runs.service';

@Module({
  imports: [TypeOrmModule.forFeature([Process, ProcessVersion, ProcessRun, ProcessRunStep, ProcessRunLink, ProcessRunEvent]), AccessModule, ProductionModule, SettingsModule, SequencesModule],
  controllers: [ProcessesController, RunsController, FollowController],
  providers: [PlansService, ProcessesService, RunsService],
  exports: [ProcessesService, RunsService],
})
export class ProcessesModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly runs: RunsService) {}

  onModuleInit() {
    // Moves the steps whose real event happened. Each job is locked while it moves.
    this.jobs.every('processes.steps', 60_000, () => this.runs.syncAll());
  }
}
