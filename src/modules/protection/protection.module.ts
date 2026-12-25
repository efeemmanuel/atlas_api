/** ProtectionModule: what the owners hear about the rules. Fixed prices live in orders, trusted numbers in partners. */
import { Module, OnModuleInit } from '@nestjs/common';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { ProtectionController } from './protection.controller';
import { ProtectionService } from './protection.service';

@Module({
  imports: [AccessModule, NoticesModule, SettingsModule],
  controllers: [ProtectionController],
  providers: [ProtectionService],
})
export class ProtectionModule implements OnModuleInit {
  constructor(
    private readonly jobs: JobsService,
    private readonly protection: ProtectionService,
  ) {}

  onModuleInit() {
    // Told twice at worst, which does no harm.
    this.jobs.handle('protection.rules_changed', (p) => this.protection.rulesChanged(p.tenantId, p.by, p.rules));
    this.jobs.handle('protection.prices_changed', (p) => this.protection.pricesChanged(p.tenantId, p.by, p.changed));
  }
}
