/** AiOrdersModule (Module 22, F28): AI order capture from customer messages. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { OrdersModule } from '../orders/orders.module';
import { AiOrdersController } from './ai-orders.controller';
import { AiOrdersService } from './ai-orders.service';
import { OrderCapture } from './order-capture.entity';

@Module({
  imports: [TypeOrmModule.forFeature([OrderCapture]), AccessModule, OrdersModule],
  controllers: [AiOrdersController],
  providers: [AiOrdersService],
})
export class AiOrdersModule {}
