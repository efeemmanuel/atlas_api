/** AlertsModule (Module 18): rule-based alerts with branch scope, acknowledgement and history. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { SettingsModule } from '../settings/settings.module';
import { Alert, AlertEvent, AlertRuleSettings } from './alert.entity';
import { AlertsController } from './alerts.controller';
import { AlertsService } from './alerts.service';

@Module({
  imports: [TypeOrmModule.forFeature([Alert, AlertEvent, AlertRuleSettings]), AccessModule, SettingsModule],
  controllers: [AlertsController],
  providers: [AlertsService],
  // Proof of delivery raises shortage alerts.
  exports: [AlertsService],
})
export class AlertsModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly alerts: AlertsService) {}

  onModuleInit() {
    this.jobs.every('alerts.checks', 3_600_000, () => this.alerts.runAll());
  }
}
