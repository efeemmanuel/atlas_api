/** AiPaperworkModule (Module 23, F29): AI reading of invoices, delivery notes, waybills and expense receipts. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { CostsModule } from '../costs/costs.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LocationsModule } from '../locations/locations.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { AiPaperworkController } from './ai-paperwork.controller';
import { AiPaperworkService } from './ai-paperwork.service';
import { DocumentCapture } from './document-capture.entity';

@Module({
  imports: [TypeOrmModule.forFeature([DocumentCapture]), AccessModule, InventoryModule, LocationsModule, ShipmentsModule, CostsModule],
  controllers: [AiPaperworkController],
  providers: [AiPaperworkService],
})
export class AiPaperworkModule {}
