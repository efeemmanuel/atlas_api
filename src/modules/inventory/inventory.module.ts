/** InventoryModule: stock ledger, balances, batches, goods receipts and adjustments (Module 11). */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { LocationsModule } from '../locations/locations.module';
import { PartnersModule } from '../partners/partners.module';
import { ProductsModule } from '../products/products.module';
import { SettingsModule } from '../settings/settings.module';
import { AdjustmentsService } from './adjustments.service';
import { AdjustmentReason, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine } from './entities/documents.entity';
import { Batch, StockBalance, StockMovement } from './entities/stock.entity';
import { InventoryController } from './inventory.controller';
import { ReceiptsService } from './receipts.service';
import { StockQueriesService } from './stock-queries.service';
import { StockService } from './stock.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Batch, StockMovement, StockBalance, GoodsReceipt, GoodsReceiptLine, StockAdjustment, StockAdjustmentLine, AdjustmentReason]),
    AccessModule,
    ProductsModule,
    LocationsModule,
    PartnersModule,
    SequencesModule,
    SettingsModule,
  ],
  controllers: [InventoryController],
  providers: [StockService, StockQueriesService, ReceiptsService, AdjustmentsService],
  // Orders, Transfers, Production and Shipments change stock only through StockService.
  exports: [StockService, StockQueriesService, ReceiptsService, AdjustmentsService],
})
export class InventoryModule {}
