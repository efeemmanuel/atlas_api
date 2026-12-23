/** CustodyModule (Module 19): maker-checker handovers, chain view, tamper-evident fingerprints. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LocationsModule } from '../locations/locations.module';
import { ProductionModule } from '../production/production.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { TransfersModule } from '../transfers/transfers.module';
import { ChainViewService } from './chain-view.service';
import { ChainService } from './chain.service';
import { CustodyController } from './custody.controller';
import { ChainLink, Handover, HandoverCount } from './handover.entity';
import { HandoversService } from './handovers.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Handover, HandoverCount, ChainLink]),
    AccessModule,
    InventoryModule,
    LocationsModule,
    ProductionModule,
    ShipmentsModule,
    TransfersModule,
    SequencesModule,
  ],
  controllers: [CustodyController],
  providers: [HandoversService, ChainService, ChainViewService],
  // Proof of delivery links its custody records into the chain.
  exports: [ChainService],
})
export class CustodyModule {}
