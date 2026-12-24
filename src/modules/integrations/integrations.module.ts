/**
 * IntegrationsModule (Module 20). Global, because email, SMS, files and AI are used all over the app
 * (invites, password resets, delivery codes, and later AI order capture and paperwork).
 */
import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { SettingsModule } from '../settings/settings.module';
import { Integration, IntegrationCheck, StoredFile } from './integration.entity';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { AiService, FilesService, MessagingService } from './senders.service';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([Integration, IntegrationCheck, StoredFile]), SettingsModule, AccessModule],
  controllers: [IntegrationsController],
  providers: [IntegrationsService, MessagingService, FilesService, AiService],
  exports: [IntegrationsService, MessagingService, FilesService, AiService],
})
export class IntegrationsModule {}
