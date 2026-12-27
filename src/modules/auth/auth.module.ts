/**
 * AuthModule: registers the auth entities, JWT settings, service, strategy and controller.
 */
import { Module, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { KnownDevice } from './entities/known-device.entity';
import { SignInCode } from './entities/sign-in-code.entity';
import { SecondStepService } from './second-step.service';
import { JobsService } from '../../common/jobs/jobs.service';
import { NoticesModule } from '../notices/notices.module';
import { PasswordResetToken } from './entities/password-reset-token.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import { Tenant } from './entities/tenant.entity';
import { User } from './entities/user.entity';
import { JwtStrategy } from './jwt.strategy';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([Tenant, User, RefreshToken, PasswordResetToken, PlatformAdmin, KnownDevice, SignInCode]),
    NoticesModule,
    PassportModule,
    // Access tokens: secret and lifetime come from .env.
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
        signOptions: { expiresIn: config.get('JWT_ACCESS_EXPIRES_IN') ?? '15m' },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, SecondStepService, JwtStrategy],
  exports: [AuthService], // Employees uses it to sign in invited people and sign out deactivated ones
})
export class AuthModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly step: SecondStepService) {}

  onModuleInit() {
    this.jobs.every('sign-in.tidy', 24 * 3_600_000, () => this.step.tidy());
  }
}
