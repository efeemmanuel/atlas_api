/** BillingModule: what businesses owe Atlas. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { BillingController, PlatformBillingController } from './billing.controller';
import { BillingAccount, BillingInvoice, BillingPayment, BillingSettings } from './billing.entity';
import { BillingRunner } from './billing.runner';
import { BillingService } from './billing.service';

@Module({
  imports: [TypeOrmModule.forFeature([BillingSettings, BillingAccount, BillingInvoice, BillingPayment]), SequencesModule, AccessModule, IntegrationsModule],
  controllers: [PlatformBillingController, BillingController],
  providers: [BillingService, BillingRunner],
  exports: [BillingService],
})
export class BillingModule {}
