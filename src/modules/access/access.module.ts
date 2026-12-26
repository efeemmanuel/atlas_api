/** AccessModule: roles, permissions and branch scope (Module 5). */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { Branch } from '../branches/entities/branch.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { SettingsModule } from '../settings/settings.module';
import { AccessController } from './access.controller';
import { AccessService } from './access.service';
import { RoleAssignment } from './entities/role-assignment.entity';
import { Role } from './entities/role.entity';
import { PrivateDetailsInterceptor } from './private-details.interceptor';
import { RoleUpgrade } from './role-upgrade';
import { PermissionGuard } from './permission.guard';

@Module({
  imports: [TypeOrmModule.forFeature([Role, RoleAssignment, User, Branch, Tenant, PlatformAdmin]), SettingsModule],
  controllers: [AccessController],
  providers: [AccessService, RoleUpgrade, PermissionGuard, PrivateDetailsInterceptor],
  // Registration, branches and employees use AccessService; AppModule registers PermissionGuard globally.
  exports: [AccessService, PermissionGuard, PrivateDetailsInterceptor],
})
export class AccessModule {}
