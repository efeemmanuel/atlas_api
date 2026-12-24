/** SupportModule: businesses asking Atlas for help, and the feed behind the bell. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { AlertsModule } from '../alerts/alerts.module';
import { BillingModule } from '../billing/billing.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NoticesModule } from '../notices/notices.module';
import { ProcessesModule } from '../processes/processes.module';
import { SettingsModule } from '../settings/settings.module';
import { SupportMessage, SupportRead, SupportRequest } from './support.entity';
import { NotificationsController, PlatformNoticesController, PlatformSupportController, SupportController } from './support.controller';
import { SupportService } from './support.service';

@Module({
  imports: [TypeOrmModule.forFeature([SupportRequest, SupportMessage, SupportRead]), AccessModule, AlertsModule, BillingModule, IntegrationsModule, NoticesModule, ProcessesModule, SequencesModule, SettingsModule],
  controllers: [SupportController, PlatformSupportController, NotificationsController, PlatformNoticesController],
  providers: [SupportService],
})
export class SupportModule {}
