/** BranchesModule: offices and regional units of a business (Module 3). */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '../access/access.module';
import { SettingsModule } from '../settings/settings.module';
import { BranchesController } from './branches.controller';
import { BranchesService } from './branches.service';
import { Branch } from './entities/branch.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Branch]), SettingsModule, AccessModule],
  controllers: [BranchesController],
  providers: [BranchesService],
  // Auth uses it at registration; later modules use assertActiveBranch().
  exports: [BranchesService],
})
export class BranchesModule {}
