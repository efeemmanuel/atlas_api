/** MessagesModule: writing to customers and colleagues, and the ready messages to choose from. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { DeliveryUpdatesModule } from '../delivery-updates/delivery-updates.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { MESSAGE_ENTITIES } from './message.entity';
import { MessagesController, PlatformReadyController, ReadyController } from './messages.controller';
import { MessagesService } from './messages.service';

@Module({
  imports: [TypeOrmModule.forFeature(MESSAGE_ENTITIES), AccessModule, DeliveryUpdatesModule, IntegrationsModule, NoticesModule, SettingsModule],
  controllers: [MessagesController, ReadyController, PlatformReadyController],
  providers: [MessagesService],
})
export class MessagesModule {}
