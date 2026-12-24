import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { AnalyticsModule } from '../analytics/analytics.module';
import { InvoicesModule } from '../invoices/invoices.module';
import { MatchingModule } from '../matching/matching.module';
import { SettingsModule } from '../settings/settings.module';
import { WarningsModule } from '../warnings/warnings.module';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { LookupsService } from './lookups.service';
import { AssistantQuestion } from './question.entity';

@Module({
  imports: [TypeOrmModule.forFeature([AssistantQuestion]), AccessModule, AnalyticsModule, InvoicesModule, MatchingModule, SettingsModule, WarningsModule],
  controllers: [AssistantController],
  providers: [AssistantService, LookupsService],
})
export class AssistantModule implements OnModuleInit {
  constructor(private readonly db: DataSource, private readonly jobs: JobsService, private readonly assistant: AssistantService) {}

  /** The feature is newer than the businesses: once, everybody with reports gets it, and so do their packs. After that the Atlas team decides. */
  async onModuleInit() {
    this.jobs.every('assistant.tidy', 24 * 3_600_000, () => this.assistant.tidy());
    const [{ n }] = await this.db.query(`SELECT count(*)::int AS n FROM tenant_modules WHERE module_key = 'assistant'`);
    if (n) return;
    await this.db.transaction(async (m) => {
      await m.query(`UPDATE sector_packs SET features = array_append(features, 'assistant') WHERE 'reports' = ANY(features) AND NOT 'assistant' = ANY(features)`);
      await m.query(`INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT tenant_id, 'assistant', true FROM tenant_modules WHERE module_key = 'reports' AND enabled ON CONFLICT DO NOTHING`);
    });
  }
}
