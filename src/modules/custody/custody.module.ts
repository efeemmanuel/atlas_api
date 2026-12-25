/** CustodyModule: where goods were at each step, and fingerprints that show whether a delivery record was changed. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { SettingsModule } from '../settings/settings.module';
import { ChainViewService } from './chain-view.service';
import { ChainLink } from './chain.entity';
import { ChainService } from './chain.service';
import { CustodyController } from './custody.controller';

@Module({
  imports: [TypeOrmModule.forFeature([ChainLink]), AccessModule, SettingsModule],
  controllers: [CustodyController],
  providers: [ChainService, ChainViewService],
  // Proof of delivery links its records into the chain.
  exports: [ChainService],
})
export class CustodyModule {}
