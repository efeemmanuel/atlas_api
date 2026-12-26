/** PassengersModule: buses that carry people. Terminals, trips, seats, tickets and boarding. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { DriversModule } from '../drivers/drivers.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { BUS_ENTITIES } from './bus.entity';
import { BusTicketController, PassengersController } from './passengers.controller';
import { PassengersService } from './passengers.service';

@Module({
  imports: [TypeOrmModule.forFeature(BUS_ENTITIES), AccessModule, DriversModule, NoticesModule, SequencesModule, SettingsModule, VehiclesModule],
  controllers: [PassengersController, BusTicketController],
  providers: [PassengersService],
  exports: [PassengersService],
})
export class PassengersModule {}
