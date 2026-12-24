/** ProtectionModule: reports of damage and losses, surprise counts, and what the owners hear about the rules. Fixed prices live in orders, trusted numbers in partners. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { CountsModule } from '../counts/counts.module';
import { CustodyModule } from '../custody/custody.module';
import { InventoryModule } from '../inventory/inventory.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { LossesService } from './losses.service';
import { ProtectionController } from './protection.controller';
import { PROTECTION_ENTITIES } from './protection.entity';
import { ProtectionService } from './protection.service';
import { SurpriseService } from './surprise.service';

@Module({
  imports: [TypeOrmModule.forFeature(PROTECTION_ENTITIES), AccessModule, CountsModule, CustodyModule, InventoryModule, NoticesModule, SequencesModule, SettingsModule],
  controllers: [ProtectionController],
  providers: [LossesService, SurpriseService, ProtectionService],
})
export class ProtectionModule implements OnModuleInit {
  constructor(
    private readonly jobs: JobsService,
    private readonly losses: LossesService,
    private readonly surprises: SurpriseService,
    private readonly protection: ProtectionService,
  ) {}

  onModuleInit() {
    this.jobs.every('protection.surprises', 5 * 60_000, () => this.surprises.tick());
    this.jobs.every('protection.photos', 3_600_000, () => this.losses.clearUnused());
    // Told twice at worst, which does no harm.
    this.jobs.handle('protection.rules_changed', (p) => this.protection.rulesChanged(p.tenantId, p.by, p.rules));
    this.jobs.handle('protection.prices_changed', (p) => this.protection.pricesChanged(p.tenantId, p.by, p.changed));
    this.jobs.handle('protection.voided', (p) => this.protection.voided(p as Parameters<ProtectionService['voided']>[0]));
  }
}
