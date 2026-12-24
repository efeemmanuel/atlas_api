/** PartnersModule: customers and suppliers, addresses and bulk import (Module 7). */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BulkModule } from '../../common/bulk/bulk.module';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { Branch } from '../branches/entities/branch.entity';
import { SettingsModule } from '../settings/settings.module';
import { BulkPartnersController } from './bulk/bulk-partners.controller';
import { BulkPartnersService } from './bulk/bulk-partners.service';
import { Partner, PartnerAddress } from './entities/partner.entity';
import { JobsService } from '../../common/jobs/jobs.service';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NoticesModule } from '../notices/notices.module';
import { PhoneChange } from './entities/phone-change.entity';
import { PhonesService } from './phones.service';
import { PartnersController } from './partners.controller';
import { PartnersService } from './partners.service';

@Module({
  imports: [TypeOrmModule.forFeature([Partner, PartnerAddress, Branch, PhoneChange]), BulkModule, SequencesModule, SettingsModule, NoticesModule, IntegrationsModule],
  // Bulk first, so /partners/bulk/... isn't read as /partners/:id.
  controllers: [BulkPartnersController, PartnersController],
  providers: [PartnersService, PhonesService, BulkPartnersService],
  // Orders and Purchasing will use assertActiveCustomer() and assertActiveSupplier().
  exports: [PartnersService, PhonesService],
})
export class PartnersModule implements OnModuleInit {
  constructor(
    private readonly jobs: JobsService,
    private readonly phones: PhonesService,
  ) {}

  onModuleInit() {
    this.jobs.handle('partners.phone_changed', (p) => this.phones.tellAbout(p.id));
  }
}
