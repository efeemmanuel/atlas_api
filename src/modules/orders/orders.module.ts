/** OrdersModule: customer orders (Module 14). Stock is reserved through Inventory's StockService. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { BranchesModule } from '../branches/branches.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LocationsModule } from '../locations/locations.module';
import { PartnerAddress } from '../partners/entities/partner.entity';
import { PartnersModule } from '../partners/partners.module';
import { ProductsModule } from '../products/products.module';
import { SettingsModule } from '../settings/settings.module';
import { Order, OrderLine, OrderStatusHistory } from './order.entity';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Order, OrderLine, OrderStatusHistory, PartnerAddress]),
    AccessModule,
    BranchesModule,
    InventoryModule,
    LocationsModule,
    PartnersModule,
    ProductsModule,
    SettingsModule,
    SequencesModule,
  ],
  controllers: [OrdersController],
  providers: [OrdersService],
  // Shipments (Module 15) call recordShipped() / recordDelivered().
  exports: [OrdersService],
})
export class OrdersModule {}
