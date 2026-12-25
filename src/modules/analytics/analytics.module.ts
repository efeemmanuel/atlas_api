import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CustomFigure } from './custom/custom-figure.entity';
import { CustomFiguresController } from './custom/custom-figures.controller';
import { CustomFiguresService } from './custom/custom-figures.service';
import { AccessModule } from '../access/access.module';
import { SettingsModule } from '../settings/settings.module';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { InsightsService } from './insights.service';

@Module({
  imports: [AccessModule, SettingsModule, TypeOrmModule.forFeature([CustomFigure])],
  controllers: [CustomFiguresController, AnalyticsController],
  providers: [AnalyticsService, InsightsService, CustomFiguresService],
  exports: [AnalyticsService, InsightsService, CustomFiguresService],
})
export class AnalyticsModule {}
