/** EmployeesModule: employees, invitations and (Part B) bulk actions (Module 4). */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { AuthModule } from '../auth/auth.module';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { SettingsModule } from '../settings/settings.module';
import { EmployeesController, InvitationsController } from './employees.controller';
import { EmployeesService } from './employees.service';
import { Invitation } from './entities/invitation.entity';
import { Branch } from '../branches/entities/branch.entity';
import { BulkEmployeesController } from './bulk/bulk-employees.controller';
import { BulkEmployeesService } from './bulk/bulk-employees.service';
import { BulkModule } from '../../common/bulk/bulk.module';

@Module({
  imports: [TypeOrmModule.forFeature([User, Invitation, Tenant, Branch]), AuthModule, SettingsModule, AccessModule, BulkModule],
  controllers: [EmployeesController, InvitationsController, BulkEmployeesController],
  providers: [EmployeesService, BulkEmployeesService],
  exports: [EmployeesService],
})
export class EmployeesModule {}
