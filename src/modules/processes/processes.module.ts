/** ProcessesModule: the ways a business works, changes to them that somebody else approves, and the jobs that follow them. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { AnalyticsModule } from '../analytics/analytics.module';
import { InventoryModule } from '../inventory/inventory.module';
import { NoticesModule } from '../notices/notices.module';
import { ProductionModule } from '../production/production.module';
import { SettingsModule } from '../settings/settings.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { TransfersModule } from '../transfers/transfers.module';
import { GoodsController } from './goods.controller';
import { ProcessCount, ProcessGoods } from './goods.entity';
import { GoodsService } from './goods.service';
import { Process, ProcessRun, ProcessRunEvent, ProcessRunLink, ProcessRunStep, ProcessVersion } from './process.entity';
import { FollowController, ProcessesController, RunsController } from './processes.controller';
import { PlansService } from './plans.service';
import { ProcessesService } from './processes.service';
import { RunsService } from './runs.service';
import { ProcessFiguresController, WatchController } from './watch.controller';
import { WatchService } from './watch.service';

@Module({
  imports: [TypeOrmModule.forFeature([Process, ProcessVersion, ProcessRun, ProcessRunStep, ProcessRunLink, ProcessRunEvent, ProcessCount, ProcessGoods]), AccessModule, AnalyticsModule, InventoryModule, NoticesModule, ProductionModule, ShipmentsModule, TransfersModule, SettingsModule, SequencesModule],
  controllers: [ProcessesController, RunsController, GoodsController, WatchController, ProcessFiguresController, FollowController],
  providers: [PlansService, ProcessesService, RunsService, GoodsService, WatchService],
  exports: [ProcessesService, RunsService, WatchService],
})
export class ProcessesModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly runs: RunsService) {}

  onModuleInit() {
    // Moves the steps whose real event happened. Each job is locked while it moves.
    this.jobs.every('processes.steps', 60_000, () => this.runs.syncAll());
  }
}
