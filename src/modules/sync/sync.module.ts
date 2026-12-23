/** SyncModule (Module 24, F25): the server side of offline mode. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { InventoryModule } from '../inventory/inventory.module';
import { PodModule } from '../pod/pod.module';
import { SettingsModule } from '../settings/settings.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { TransfersModule } from '../transfers/transfers.module';
import { ReferenceService } from './reference.service';
import { SyncAction } from './sync-action.entity';
import { LinkSyncController, SyncController } from './sync.controller';
import { SyncService } from './sync.service';

@Module({
  imports: [TypeOrmModule.forFeature([SyncAction]), AccessModule, SettingsModule, InventoryModule, TransfersModule, ShipmentsModule, PodModule],
  controllers: [SyncController, LinkSyncController],
  providers: [SyncService, ReferenceService],
})
export class SyncModule {}
