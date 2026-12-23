/** PlatformModule: the people who run Atlas, sector packs, plans, and every business from the outside. */
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { AuthModule } from '../auth/auth.module';
import { BranchesModule } from '../branches/branches.module';
import { EmployeesModule } from '../employees/employees.module';
import { SettingsModule } from '../settings/settings.module';
import { Plan } from './entities/plan.entity';
import { PlatformAdmin } from './entities/platform-admin.entity';
import { PlatformSession } from './entities/platform-session.entity';
import { SectorPack } from './entities/sector-pack.entity';
import { TenantSetup } from './entities/tenant-setup.entity';
import { PlatformAuthService } from './platform-auth.service';
import { PlatformCatalogService } from './platform-catalog.service';
import { PlatformTenantsService } from './platform-tenants.service';
import { PlatformController } from './platform.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([PlatformAdmin, PlatformSession, SectorPack, Plan, TenantSetup]),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
        signOptions: { expiresIn: config.get('JWT_ACCESS_EXPIRES_IN') ?? '15m' },
      }),
    }),
    AuthModule,
    SettingsModule,
    BranchesModule,
    AccessModule,
    EmployeesModule,
  ],
  controllers: [PlatformController],
  providers: [PlatformAuthService, PlatformCatalogService, PlatformTenantsService],
})
export class PlatformModule {}
