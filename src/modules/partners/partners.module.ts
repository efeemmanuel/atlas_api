/** PartnersModule: customers and suppliers, addresses and bulk import (Module 7). */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BulkModule } from '../../common/bulk/bulk.module';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { Branch } from '../branches/entities/branch.entity';
import { SettingsModule } from '../settings/settings.module';
import { BulkPartnersController } from './bulk/bulk-partners.controller';
import { BulkPartnersService } from './bulk/bulk-partners.service';
import { Partner, PartnerAddress } from './entities/partner.entity';
import { PartnersController } from './partners.controller';
import { PartnersService } from './partners.service';

@Module({
  imports: [TypeOrmModule.forFeature([Partner, PartnerAddress, Branch]), BulkModule, SequencesModule, SettingsModule],
  // Bulk first, so /partners/bulk/... isn't read as /partners/:id.
  controllers: [BulkPartnersController, PartnersController],
  providers: [PartnersService, BulkPartnersService],
  // Orders and Purchasing will use assertActiveCustomer() and assertActiveSupplier().
  exports: [PartnersService],
})
export class PartnersModule {}
