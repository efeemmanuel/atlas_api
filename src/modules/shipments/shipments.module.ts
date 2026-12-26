/** ShipmentsModule (Module 15): deliveries, with our own rider and vehicle or somebody from outside. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { DriversModule } from '../drivers/drivers.module';
import { SettingsModule } from '../settings/settings.module';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason, FailedVisit } from './shipment.entity';
import { ShipmentsController } from './shipments.controller';
import { NoticesModule } from '../notices/notices.module';
import { DeliveriesService } from './deliveries.service';
import { KnownPlace } from './known-place.entity';
import { RidersService } from './riders.service';
import { ShipmentsService } from './shipments.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Shipment, ShipmentLine, ShipmentEvent, ShipmentReason, FailedVisit, KnownPlace]),
    AccessModule,
    NoticesModule,
    DriversModule,
    VehiclesModule,
    SettingsModule,
    SequencesModule,
  ],
  controllers: [ShipmentsController],
  providers: [ShipmentsService, DeliveriesService, RidersService],
  exports: [ShipmentsService],
})
export class ShipmentsModule {}
