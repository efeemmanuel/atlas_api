/** InvoicesModule: what customers owe the business, and what they paid. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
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
export class InvoicesModule implements OnModuleInit {
  constructor(private readonly db: DataSource) {}

  /** The feature is newer than the businesses: once, everybody with customers gets it, and so do their packs. After that the Atlas team decides. */
  async onModuleInit() {
    const [{ n }] = await this.db.query(`SELECT count(*)::int AS n FROM tenant_modules WHERE module_key = 'invoices'`);
    if (n) return;
    await this.db.transaction(async (m) => {
      await m.query(`UPDATE sector_packs SET features = array_append(features, 'invoices') WHERE key IS NULL AND 'customers' = ANY(features) AND NOT 'invoices' = ANY(features)`);
      await m.query(`INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT tenant_id, 'invoices', true FROM tenant_modules WHERE module_key = 'customers' AND enabled ON CONFLICT DO NOTHING`);
    });
  }
}
