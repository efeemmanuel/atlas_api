/** ProcessesModule: the ways a business works, changes to them that somebody else approves, and the jobs that follow them. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { SettingsModule } from '../settings/settings.module';
import { Process, ProcessRun, ProcessRunEvent, ProcessRunLink, ProcessRunStep, ProcessVersion } from './process.entity';
import { FollowController, ProcessesController, RunsController } from './processes.controller';
import { ProcessesRunner } from './processes.runner';
import { ProcessesService } from './processes.service';
import { RunsService } from './runs.service';

@Module({
  imports: [TypeOrmModule.forFeature([Process, ProcessVersion, ProcessRun, ProcessRunStep, ProcessRunLink, ProcessRunEvent]), AccessModule, SettingsModule, SequencesModule],
  controllers: [ProcessesController, RunsController, FollowController],
  providers: [ProcessesService, RunsService, ProcessesRunner],
  exports: [ProcessesService, RunsService],
})
export class ProcessesModule {}
