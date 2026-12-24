/** NoticesModule: personal notices, for any part of Atlas that has something to tell somebody. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { IntegrationsModule } from '../integrations/integrations.module';
import { Notice } from './notice.entity';
import { NoticesService } from './notices.service';

@Module({ imports: [TypeOrmModule.forFeature([Notice]), IntegrationsModule], providers: [NoticesService], exports: [NoticesService] })
export class NoticesModule {}
