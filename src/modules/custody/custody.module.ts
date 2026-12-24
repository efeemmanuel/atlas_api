/** CustodyModule (Module 19): maker-checker handovers, chain view, tamper-evident fingerprints. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LocationsModule } from '../locations/locations.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { ProductionModule } from '../production/production.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { TransfersModule } from '../transfers/transfers.module';
import { ChainViewService } from './chain-view.service';
import { CountersService } from './counters.service';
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
    SettingsModule,
    NoticesModule,
  ],
  controllers: [CustodyController],
  providers: [HandoversService, CountersService, ChainService, ChainViewService],
  // Proof of delivery links its custody records into the chain; surprise counts pick who counts.
  exports: [ChainService, CountersService],
})
export class CustodyModule implements OnModuleInit {
  constructor(
    private readonly jobs: JobsService,
    private readonly handovers: HandoversService,
  ) {}

  onModuleInit() {
    this.jobs.every('custody.checkers', 60_000, () => this.handovers.tick());
    // Told twice at worst, which does no harm.
    this.jobs.handle('custody.rules_changed', (p) => this.handovers.rulesChanged(p.tenantId, p.by, p.rules));
  }
}
