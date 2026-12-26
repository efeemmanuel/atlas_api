import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { AnalyticsModule } from '../analytics/analytics.module';
import { CashModule } from '../cash/cash.module';
import { HiresModule } from '../hires/hires.module';
import { PassengersModule } from '../passengers/passengers.module';
import { InvoicesModule } from '../invoices/invoices.module';
import { MatchingModule } from '../matching/matching.module';
import { ProcessesModule } from '../processes/processes.module';
import { SettingsModule } from '../settings/settings.module';
import { WarningsModule } from '../warnings/warnings.module';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { LookupsService } from './lookups.service';
import { AssistantQuestion } from './question.entity';

@Module({
  imports: [TypeOrmModule.forFeature([AssistantQuestion]), AccessModule, AnalyticsModule, CashModule, HiresModule, PassengersModule, InvoicesModule, MatchingModule, ProcessesModule, SettingsModule, WarningsModule],
  controllers: [AssistantController],
  providers: [AssistantService, LookupsService],
})
export class AssistantModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly assistant: AssistantService) {}

  onModuleInit() {
    this.jobs.every('assistant.tidy', 24 * 3_600_000, () => this.assistant.tidy());
  }
}
