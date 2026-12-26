/** InvoicesModule: what customers owe the business, and what they paid. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { BranchesModule } from '../branches/branches.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NoticesModule } from '../notices/notices.module';
import { PartnersModule } from '../partners/partners.module';
import { SettingsModule } from '../settings/settings.module';
import { InvoiceSettings, SalesInvoice, SalesInvoiceLine, SalesPayment } from './invoice.entity';
import { InvoicePageController, InvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';
import { InvoiceSendingService } from './sending.service';

@Module({
  imports: [TypeOrmModule.forFeature([SalesInvoice, SalesInvoiceLine, SalesPayment, InvoiceSettings]), AccessModule, BranchesModule, IntegrationsModule, NoticesModule, PartnersModule, SequencesModule, SettingsModule],
  controllers: [InvoicesController, InvoicePageController],
  providers: [InvoicesService, InvoiceSendingService],
  exports: [InvoicesService],
})
export class InvoicesModule {}
