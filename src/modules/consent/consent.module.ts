/** ConsentModule: what people agree to with a tick box, and the record of it. The rest of Atlas only calls the functions in consent.ts. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConsentController, PlatformConsentController } from './consent.controller';
import { CONSENT_ENTITIES } from './consent.entity';
import { ConsentService } from './consent.service';

@Module({ imports: [TypeOrmModule.forFeature(CONSENT_ENTITIES)], controllers: [ConsentController, PlatformConsentController], providers: [ConsentService] })
export class ConsentModule {}
