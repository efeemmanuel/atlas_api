/** PlatformModule: the people who run Atlas, sector packs, plans, and every business from the outside. */
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { AuthModule } from '../auth/auth.module';
import { BranchesModule } from '../branches/branches.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { EmployeesModule } from '../employees/employees.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { PackRequest } from './entities/pack-request.entity';
import { Plan } from './entities/plan.entity';
import { PlatformAdmin } from './entities/platform-admin.entity';
import { PlatformRole } from './entities/platform-role.entity';
import { PlatformSession } from './entities/platform-session.entity';
import { SectorPack } from './entities/sector-pack.entity';
import { TenantSetup } from './entities/tenant-setup.entity';
import { PlatformAuthService } from './platform-auth.service';
import { PlatformCatalogService } from './platform-catalog.service';
import { PlatformTenantsService } from './platform-tenants.service';
import { PlatformController } from './platform.controller';
import { PackRequestsController, PlatformPackRequestsController } from './pack-requests.controller';
import { PackRequestsService } from './pack-requests.service';
import { PlatformTeamController } from './platform-team.controller';
import { PlatformTeamService } from './platform-team.service';
import { PlatformActivityService } from './platform-activity.service';
import { TenantInsightsService } from './tenant-insights.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([PlatformAdmin, PlatformRole, PlatformSession, SectorPack, Plan, TenantSetup, PackRequest]),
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
    DashboardModule,
    NoticesModule,
  ],
  controllers: [PlatformController, PlatformTeamController, PackRequestsController, PlatformPackRequestsController],
  providers: [PlatformAuthService, PlatformCatalogService, PlatformTenantsService, PlatformTeamService, TenantInsightsService, PlatformActivityService, PackRequestsService],
})
export class PlatformModule {}
