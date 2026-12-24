/** ShipmentsModule (Module 15): carries orders and transfers with a driver + vehicle or a provider. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { DriversModule } from '../drivers/drivers.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersModule } from '../orders/orders.module';
import { SettingsModule } from '../settings/settings.module';
import { TransfersModule } from '../transfers/transfers.module';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason } from './shipment.entity';
import { ShipmentsController } from './shipments.controller';
import { NoticesModule } from '../notices/notices.module';
import { DeliveriesService } from './deliveries.service';
import { ShipmentsService } from './shipments.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Shipment, ShipmentLine, ShipmentEvent, ShipmentReason]),
    AccessModule,
    NoticesModule,
    DriversModule,
    VehiclesModule,
    InventoryModule,
    LocationsModule,
    OrdersModule,
    TransfersModule,
    SettingsModule,
    SequencesModule,
  ],
  controllers: [ShipmentsController],
  providers: [ShipmentsService, DeliveriesService],
  exports: [ShipmentsService],
})
export class ShipmentsModule {}
