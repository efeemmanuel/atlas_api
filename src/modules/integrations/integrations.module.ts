/**
 * IntegrationsModule (Module 20). Global, because email, SMS and files are used all over the app
 * (invites, password resets, delivery codes).
 */
import { Global, Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { SettingsModule } from '../settings/settings.module';
import { Integration, IntegrationCheck, StoredFile } from './integration.entity';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { EMAIL_JOB, FilesService, MessagingService } from './senders.service';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([Integration, IntegrationCheck, StoredFile]), SettingsModule, AccessModule],
  controllers: [IntegrationsController],
  providers: [IntegrationsService, MessagingService, FilesService],
  exports: [IntegrationsService, MessagingService, FilesService],
})
export class IntegrationsModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly integrations: IntegrationsService, private readonly messaging: MessagingService) {}

  onModuleInit() {
    this.jobs.every('integrations.check', 30 * 60_000, () => this.integrations.checkAll());
    this.jobs.handle(EMAIL_JOB, (p) => this.messaging.emailJob(p));
  }
}
