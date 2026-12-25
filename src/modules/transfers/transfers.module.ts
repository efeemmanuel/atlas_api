/** TransfersModule: goods moving between the business's own warehouses, as a step of a process. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LocationsModule } from '../locations/locations.module';
import { ProductsModule } from '../products/products.module';
import { Transfer, TransferLine } from './transfer.entity';
import { TransfersService } from './transfers.service';

@Module({
  imports: [TypeOrmModule.forFeature([Transfer, TransferLine]), InventoryModule, LocationsModule, ProductsModule, SequencesModule],
  providers: [TransfersService],
  exports: [TransfersService],
})
export class TransfersModule {}
