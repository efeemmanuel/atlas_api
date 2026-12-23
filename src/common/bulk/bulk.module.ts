/** BulkModule: shared bulk-upload jobs, imported by modules that offer bulk uploads. */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BulkJob, BulkJobRow } from './bulk-job.entity';
import { BulkJobsService } from './bulk-jobs.service';

@Module({
  imports: [TypeOrmModule.forFeature([BulkJob, BulkJobRow])],
  providers: [BulkJobsService],
  exports: [BulkJobsService],
})
export class BulkModule {}
