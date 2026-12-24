/** TemplatesModule: the words of every message, designed in the app. The rest of Atlas only calls mail() and text() in mail.ts. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { MAIL_JOB, SEND_JOB, SendsService } from './sends.service';
import { TEMPLATE_ENTITIES } from './template.entity';
import { PlatformTemplatesController, TemplatesController } from './templates.controller';
import { TemplatesService } from './templates.service';

@Module({
  imports: [TypeOrmModule.forFeature(TEMPLATE_ENTITIES), AccessModule, NoticesModule, SettingsModule],
  controllers: [TemplatesController, PlatformTemplatesController],
  providers: [TemplatesService, SendsService],
})
export class TemplatesModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly sends: SendsService) {}

  onModuleInit() {
    this.jobs.handle(SEND_JOB, (p) => this.sends.start(p));
    this.jobs.handle(MAIL_JOB, (p, run) => this.sends.one(p, run), { gaveUp: (p, why) => this.sends.failed(p, why) });
  }
}
