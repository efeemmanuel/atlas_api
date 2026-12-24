/** StaffModule: departments, teams, line managers, leave and out of office, for businesses and for the Atlas team. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { NoticesModule } from '../notices/notices.module';
import { SettingsModule } from '../settings/settings.module';
import { AwayService } from './away.service';
import { LeaveService } from './leave.service';
import { PlatformStaffController, StaffController } from './staff.controller';
import { STAFF_ENTITIES } from './staff.entity';
import { StaffFilesService } from './staff-files.service';
import { StaffService } from './staff.service';
import { WorkplaceService } from './workplace.service';

@Module({
  imports: [TypeOrmModule.forFeature(STAFF_ENTITIES), AccessModule, SettingsModule, SequencesModule, NoticesModule],
  controllers: [StaffController, PlatformStaffController],
  providers: [WorkplaceService, AwayService, LeaveService, StaffService, StaffFilesService],
  exports: [WorkplaceService], // who is above whom, for stock counts
})
export class StaffModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly away: AwayService) {}

  onModuleInit() {
    // Passes on the work of people who went out, and gives it back to those who returned.
    this.jobs.every('staff.away', 60_000, () => this.away.tick());
  }
}
