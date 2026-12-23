/** TransfersModule: stock moving between the business's own locations (Module 13). */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SettingsModule } from '../settings/settings.module';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LocationsModule } from '../locations/locations.module';
import { ProductsModule } from '../products/products.module';
import { Transfer, TransferLine } from './transfer.entity';
import { TransfersController } from './transfers.controller';
import { TransfersService } from './transfers.service';

@Module({
  imports: [TypeOrmModule.forFeature([Transfer, TransferLine]), AccessModule, InventoryModule, LocationsModule, ProductsModule, SequencesModule, SettingsModule],
  controllers: [TransfersController],
  providers: [TransfersService],
  // Shipments (Module 15) will dispatch transfers they carry.
  exports: [TransfersService],
})
export class TransfersModule {}
