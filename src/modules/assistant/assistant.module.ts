import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { DayModule } from '../day/day.module';
import { SettingsModule } from '../settings/settings.module';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { AiGate } from './gate.service';
import { LookupsService } from './lookups.service';
import { ReadingService } from './reading.service';
import { AssistantQuestion, AssistantUse } from './question.entity';

@Module({
  imports: [TypeOrmModule.forFeature([AssistantQuestion, AssistantUse]), AccessModule, DayModule, SettingsModule],
  controllers: [AssistantController],
  providers: [AssistantService, LookupsService, AiGate, ReadingService],
})
export class AssistantModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly assistant: AssistantService) {}

  onModuleInit() {
    this.jobs.every('assistant.tidy', 24 * 3_600_000, () => this.assistant.tidy());
  }
}
