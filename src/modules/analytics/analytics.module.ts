import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { InsightsService } from './insights.service';

@Module({
  imports: [AccessModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsService, InsightsService],
  exports: [AnalyticsService, InsightsService],
})
export class AnalyticsModule {}
