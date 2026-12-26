/** SignUpModule: companies that join by themselves, and their free trial. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsService } from '../../common/jobs/jobs.service';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NoticesModule } from '../notices/notices.module';
import { PlatformModule } from '../platform/platform.module';
import { SettingsModule } from '../settings/settings.module';
import { PlatformSignUpController, SignUpController } from './sign-up.controller';
import { SignUp, SignUpSettings } from './sign-up.entity';
import { SignUpService } from './sign-up.service';

@Module({
  imports: [TypeOrmModule.forFeature([SignUp, SignUpSettings]), AuthModule, PlatformModule, SettingsModule, BillingModule, IntegrationsModule, NoticesModule],
  controllers: [SignUpController, PlatformSignUpController],
  providers: [SignUpService],
})
export class SignUpModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly signUps: SignUpService) {}

  onModuleInit() {
    this.jobs.every('sign-up.tidy', 3_600_000, () => this.signUps.tidy());
    this.jobs.every('sign-up.trials', 3_600_000, () => this.signUps.trialsOver());
  }
}
