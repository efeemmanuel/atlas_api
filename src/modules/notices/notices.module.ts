/** NoticesModule: personal notices, for any part of Atlas that has something to tell somebody. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { ownersOf } from '../access/holders';
import { IntegrationsModule } from '../integrations/integrations.module';
import { Notice } from './notice.entity';
import { NoticesService } from './notices.service';

@Module({ imports: [TypeOrmModule.forFeature([Notice]), IntegrationsModule], providers: [NoticesService], exports: [NoticesService] })
export class NoticesModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly notices: NoticesService, private readonly db: DataSource) {}

  onModuleInit() {
    // From access/role-upgrade.ts, which runs before there is anybody to tell with.
    this.jobs.handle('roles.to_choose', async ({ tenantId }) => this.notices.tell(tenantId, await ownersOf(this.db, tenantId), {
      title: 'Choose what some roles may do', detail: 'Some permissions were joined into one. Roles that had only a part of one do not have it until you choose.', href: '/employees', email: true,
    }));
  }
}
