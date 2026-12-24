/** StaffModule: departments, teams, line managers, leave and out of office, for businesses and for the Atlas team. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { AwayService } from './away.service';
import { LeaveService } from './leave.service';
import { PlatformStaffController, StaffController } from './staff.controller';
import { STAFF_ENTITIES } from './staff.entity';
import { StaffFilesService } from './staff-files.service';
import { StaffRunner } from './staff.runner';
import { StaffService } from './staff.service';
import { WorkplaceService } from './workplace.service';

@Module({
  imports: [TypeOrmModule.forFeature(STAFF_ENTITIES), AccessModule, SettingsModule, SequencesModule, NoticesModule],
  controllers: [StaffController, PlatformStaffController],
  providers: [WorkplaceService, AwayService, LeaveService, StaffService, StaffFilesService, StaffRunner],
  exports: [WorkplaceService], // who is above whom, for stock counts
})
export class StaffModule {}
