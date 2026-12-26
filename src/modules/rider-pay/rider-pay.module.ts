/** RiderPayModule: what riders earn for their deliveries, and paying them. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { NoticesModule } from '../notices/notices.module';
import { RiderPayController } from './rider-pay.controller';
import { RIDER_PAY_ENTITIES } from './rider-pay.entity';
import { RiderPayService } from './rider-pay.service';

@Module({ imports: [TypeOrmModule.forFeature(RIDER_PAY_ENTITIES), AccessModule, NoticesModule, SequencesModule], controllers: [RiderPayController], providers: [RiderPayService] })
export class RiderPayModule {}
