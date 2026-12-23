/** ProductionModule: production receipts (Module 12). Stock goes through Inventory's StockService. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SettingsModule } from '../settings/settings.module';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LocationsModule } from '../locations/locations.module';
import { ProductionReceipt } from './production-receipt.entity';
import { ProductionController } from './production.controller';
import { ProductionService } from './production.service';

@Module({
  imports: [TypeOrmModule.forFeature([ProductionReceipt]), AccessModule, InventoryModule, LocationsModule, SequencesModule, SettingsModule],
  controllers: [ProductionController],
  providers: [ProductionService],
  // Chain of custody posts confirmed production handovers.
  exports: [ProductionService],
})
export class ProductionModule {}
