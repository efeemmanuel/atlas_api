/** BillingModule: what businesses owe Atlas. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { BillingController, PlatformBillingController } from './billing.controller';
import { BillingAccount, BillingInvoice, BillingPayment, BillingSettings } from './billing.entity';
import { BillingRunner } from './billing.runner';
import { BillingService, MAIL_AGAIN } from './billing.service';

@Module({
  imports: [TypeOrmModule.forFeature([BillingSettings, BillingAccount, BillingInvoice, BillingPayment]), SequencesModule, AccessModule, IntegrationsModule],
  controllers: [PlatformBillingController, BillingController],
  providers: [BillingService, BillingRunner],
  exports: [BillingService],
})
export class BillingModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly runner: BillingRunner, private readonly billing: BillingService) {}

  onModuleInit() {
    this.jobs.every('billing.run', 3_600_000, () => this.runner.run());
    this.jobs.handle(MAIL_AGAIN, (p) => this.billing.emailAgain(p.id, p.kind));
  }
}
