/** DashboardModule (Module 21): the dashboard (F30) and report downloads. */
import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { ReportsService } from './reports.service';

@Module({
  imports: [AccessModule],
  controllers: [DashboardController],
  providers: [DashboardService, ReportsService],
  exports: [DashboardService],
})
export class DashboardModule {}
