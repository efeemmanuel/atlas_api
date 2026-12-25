/** CashModule: money collected at the door, given in by drivers and paid to clients. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { NoticesModule } from '../notices/notices.module';
import { CASH_ENTITIES } from './cash.entity';
import { CashController } from './cash.controller';
import { CashService } from './cash.service';

@Module({
  imports: [TypeOrmModule.forFeature(CASH_ENTITIES), AccessModule, NoticesModule, SequencesModule],
  controllers: [CashController],
  providers: [CashService],
  exports: [CashService],
})
export class CashModule {}
