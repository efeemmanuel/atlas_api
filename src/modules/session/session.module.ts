/** SessionModule: one answer for a page that opens (session.controller.ts). */
import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { AuthModule } from '../auth/auth.module';
import { SettingsModule } from '../settings/settings.module';
import { SessionController } from './session.controller';

@Module({ imports: [AuthModule, AccessModule, SettingsModule], controllers: [SessionController] })
export class SessionModule {}
